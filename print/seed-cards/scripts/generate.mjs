// Generates the seed-mailing thank-you card print files (#490) and checks them.
//
//   npm run print:seed-cards            (from the repo root)
//
// Writes to print/seed-cards/out/ (git-ignored): portable SVGs, 300 DPI PNGs
// at trim and with bleed, the two-page print PDF, a standalone QR code, a
// review preview, a trim/safe-zone proof and report.json. Exits non-zero when
// any check fails. See README.md.
//
//   npm run print:seed-cards -- --gotprint
//
// Also writes out/gotprint/: the GotPrint (Amazon listing) files, separate
// front and back CMYK PDFs with 0.1 in bleed and 350 DPI PNG fallbacks, with
// their own checks. The default outputs and checks are unchanged.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import jsQR from 'jsqr';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { chromium } from 'playwright';
import sharp from 'sharp';
import {
  BACK_MIN_BOTTOM_MARGIN,
  BLEED,
  CMYK,
  CMYK_PROFILE,
  COLORS,
  CONTRAST_PAIRS,
  COPY,
  DONATION_URL,
  DPI,
  GOTPRINT_BLEED,
  GOTPRINT_CROP,
  GOTPRINT_DPI,
  GOTPRINT_MEDIA,
  GOTPRINT_SAFE_BOX,
  GOTPRINT_SAFE_BOX_TEMPLATE,
  GOTPRINT_TRIM_BOX,
  MAX_TOTAL_INK,
  MEDIA,
  POINTS_PER_INCH,
  PRINT_COLORS,
  QR_MIN_MODULE_MM,
  QR_QUIET_ZONE_MODULES,
  SAFE_BOX,
  TRIM,
  TRIM_BOX,
} from '../card.config.mjs';
import {
  contrastRatio,
  expandBox,
  insideBox,
  maxAlphaInBox,
  normalizeCopy,
  overlappingPairs,
} from './lib/checks.mjs';
import { auditPdfColour, cmykTable, convertPdfToCmyk, totalInk } from './lib/cmyk.mjs';
import { moduleSizeMm, qrMatrix, qrSvgDocument } from './lib/qr.mjs';
import { buildCardSvg, trimView } from './lib/svg.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'out');
const GOTPRINT_OUT = join(OUT, 'gotprint');
/**
 * `--gotprint` on the command line. The root `print:seed-cards` script ends in `--`, so
 * `npm run print:seed-cards -- --gotprint` passes it straight through; npm_config_gotprint
 * covers `npm run generate --workspace … --gotprint` without the `--` (which npm is retiring).
 */
const WANT_GOTPRINT = process.argv.includes('--gotprint')
  || ['true', '1'].includes(process.env.npm_config_gotprint ?? '')
  || process.env.SEED_CARDS_GOTPRINT === '1';
const SIDES = ['front', 'back'];
const CSS_PX_PER_INCH = 96;
const SCALE = DPI / CSS_PX_PER_INCH;
/** Fixed document dates keep the PDF byte-stable between runs. */
const PDF_DATE = new Date(process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.UTC(2026, 0, 1));
/** Text keeps at least this much clear space (points) from the illustration's visible pixels. */
const ILLUSTRATION_CLEARANCE = 1.5;
/** Alpha at or below this counts as clear background (anti-aliasing haze). */
const ILLUSTRATION_ALPHA_LIMIT = 24;

const inches = (points) => points / POINTS_PER_INCH;
const out = (name) => join(OUT, name);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '  ok ' : 'FAIL '} ${name}${detail ? ` — ${detail}` : ''}`);
}

function page(svg) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}svg{display:block}</style></head><body>${svg.replace(/<\?xml[^>]*\?>/, '')}</body></html>`;
}

async function launchChromium() {
  const executablePath = process.env.SEED_CARDS_CHROMIUM || undefined;
  if (!executablePath && !existsSync(chromium.executablePath())) {
    throw new Error('Chromium for Playwright is not installed. Run `npx playwright install chromium` '
      + 'or set SEED_CARDS_CHROMIUM to a Chromium binary.');
  }
  return chromium.launch({ executablePath });
}

/** Loads a card, waits for its fonts and returns layout measurements. */
async function measure(browserPage) {
  await browserPage.evaluate(() => document.fonts.ready);
  return browserPage.evaluate(() => {
    const box = (el) => {
      // A nested <svg> (the inlined logo) reports its content box in its own units: use its viewport.
      if (el.tagName.toLowerCase() === 'svg') {
        return { x: el.x.baseVal.value, y: el.y.baseVal.value, width: el.width.baseVal.value, height: el.height.baseVal.value };
      }
      const b = el.getBBox();
      return { x: b.x, y: b.y, width: b.width, height: b.height };
    };
    // Parts: each line of text and each drawn child, for the finer illustration-clearance check.
    const lines = (el) => {
      const spans = [...el.querySelectorAll('tspan')];
      return spans.length ? spans : [el];
    };
    const parts = (el) => (el.tagName.toLowerCase() === 'text'
      ? lines(el)
      : [...el.children].flatMap((child) => (child.tagName.toLowerCase() === 'g' ? parts(child)
        : child.tagName.toLowerCase() === 'text' ? lines(child) : [child])));
    const essentials = [...document.querySelectorAll('[data-essential]')].map((el) => ({
      name: el.getAttribute('data-essential'),
      box: box(el),
      parts: parts(el).map(box),
    }));
    const copy = [...document.querySelectorAll('[data-copy]')].map((el) => {
      const texts = el.tagName.toLowerCase() === 'text' ? [el] : [...el.querySelectorAll('text')];
      return {
        key: el.getAttribute('data-copy'),
        anyCase: el.getAttribute('data-copy-case') === 'any',
        text: texts.map((t) => t.textContent).join(' '),
      };
    });
    const illustration = document.querySelector('[data-illustration]');
    const fonts = [...document.fonts].map((f) => ({ family: f.family, weight: f.weight, style: f.style, status: f.status }));
    return {
      essentials,
      copy,
      illustration: illustration && {
        x: Number(illustration.getAttribute('x')),
        y: Number(illustration.getAttribute('y')),
        width: Number(illustration.getAttribute('width')),
        height: Number(illustration.getAttribute('height')),
      },
      fonts,
    };
  });
}

async function renderPng(context, svg, widthIn, heightIn, path) {
  const p = await context.newPage();
  await p.setViewportSize({ width: Math.round(widthIn * CSS_PX_PER_INCH), height: Math.round(heightIn * CSS_PX_PER_INCH) });
  await p.setContent(page(svg), { waitUntil: 'load' });
  const layout = await measure(p);
  await p.screenshot({ path, type: 'png', omitBackground: false });
  await p.close();
  return layout;
}

async function decodeQr(path) {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height)?.data ?? null;
}

async function pngSize(path) {
  const { width, height } = await sharp(path).metadata();
  return { width, height };
}

function checkLayout(side, layout, alpha, { safeBox = SAFE_BOX, safeName = 'the 0.125 in safe area' } = {}) {
  for (const { name, box } of layout.essentials) {
    check(`${side}: ${name} inside ${safeName}`, insideBox(box, safeBox),
      `box ${box.x.toFixed(1)},${box.y.toFixed(1)} ${box.width.toFixed(1)}x${box.height.toFixed(1)} pt`);
  }
  const pairs = overlappingPairs(layout.essentials);
  check(`${side}: no essential elements overlap`, pairs.length === 0, pairs.map((p) => p.join(' / ')).join(', '));

  if (layout.illustration && alpha) {
    for (const { name, parts } of layout.essentials) {
      const hits = parts
        .map((part) => ({ part, max: maxAlphaInBox(alpha, layout.illustration, expandBox(part, ILLUSTRATION_CLEARANCE)) }))
        .filter(({ max }) => max > ILLUSTRATION_ALPHA_LIMIT);
      check(`${side}: ${name} keeps ${ILLUSTRATION_CLEARANCE} pt clear of the illustration`, hits.length === 0,
        hits.map(({ part, max }) => `alpha ${max} near ${part.x.toFixed(1)},${part.y.toFixed(1)} ${part.width.toFixed(1)}x${part.height.toFixed(1)}`).join('; '));
    }
    const { x, y, width, height } = layout.illustration;
    check(`${side}: illustration on the right half only`, x >= MEDIA.width * 0.38, `starts at x ${x} pt`);
    check(`${side}: illustration bleeds off top, right and bottom`,
      y <= 0 && y + height >= MEDIA.height && x + width >= TRIM_BOX.x + TRIM_BOX.width + 4,
      `covers x ${x}–${(x + width).toFixed(1)}, y ${y}–${(y + height).toFixed(1)} pt`);
  }

  for (const { key, anyCase, text } of layout.copy) {
    const expected = COPY[key];
    const actual = normalizeCopy(text);
    const ok = expected !== undefined && (anyCase ? actual.toLowerCase() === expected.toLowerCase() : actual === expected);
    check(`${side}: copy "${key}" matches the approved text`, ok, ok ? '' : `got "${actual}"`);
  }
  const keys = new Set(layout.copy.map((c) => c.key));
  const missing = Object.keys(COPY).filter((k) => k.startsWith(`${side}.`) && !keys.has(k));
  check(`${side}: all approved copy present`, missing.length === 0, missing.join(', '));

  const failedFonts = layout.fonts.filter((f) => f.status !== 'loaded');
  check(`${side}: embedded fonts loaded`, layout.fonts.length > 0 && failedFonts.length === 0,
    failedFonts.map((f) => `${f.family} ${f.weight} ${f.style}: ${f.status}`).join(', '));
}

async function checkQuietZone(pngPath, qrBox, modules) {
  const { data, info } = await sharp(pngPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (pt) => (pt - BLEED) * (DPI / POINTS_PER_INCH);
  const module = qrBox.size / modules;
  const outer = { x0: px(qrBox.x), y0: px(qrBox.y), x1: px(qrBox.x + qrBox.size), y1: px(qrBox.y + qrBox.size) };
  const zone = QR_QUIET_ZONE_MODULES * module * (DPI / POINTS_PER_INCH);
  const corner = (qrBox.radius ?? 0) * (DPI / POINTS_PER_INCH) + 2;
  let darkest = 255;
  for (let y = Math.ceil(outer.y0) + 1; y < Math.floor(outer.y1) - 1; y += 1) {
    for (let x = Math.ceil(outer.x0) + 1; x < Math.floor(outer.x1) - 1; x += 1) {
      const inQuiet = x < outer.x0 + zone - 1 || x > outer.x1 - zone + 1 || y < outer.y0 + zone - 1 || y > outer.y1 - zone + 1;
      const inCorner = (x < outer.x0 + corner || x > outer.x1 - corner) && (y < outer.y0 + corner || y > outer.y1 - corner);
      if (!inQuiet || inCorner) continue;
      const i = (y * info.width + x) * info.channels;
      darkest = Math.min(darkest, Math.min(data[i], data[i + 1], data[i + 2]));
    }
  }
  return darkest;
}

/** Fonts in the PDF that are not embedded (Type 3 glyphs are drawn inline and count as embedded). */
function unembeddedFonts(pdf) {
  const missing = [];
  let fonts = 0;
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (object.get(PDFName.of('Type')) !== PDFName.of('FontDescriptor')) continue;
    fonts += 1;
    const embedded = ['FontFile', 'FontFile2', 'FontFile3'].some((key) => object.has(PDFName.of(key)));
    if (!embedded) missing.push(String(object.get(PDFName.of('FontName'))));
  }
  return { fonts, missing };
}

function hasCommand(command) {
  try {
    execFileSync(command, ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function meanDifference(a, b) {
  const [x, y] = await Promise.all([a, b].map((p) => sharp(p).removeAlpha().resize(375, 225).raw().toBuffer()));
  let sum = 0;
  for (let i = 0; i < x.length; i += 1) sum += Math.abs(x[i] - y[i]);
  return sum / x.length;
}

async function buildPreview(frontPng, backPng, path, {
  dpi = DPI,
  frontLabel = 'Front · 3.5 × 2 in trim, actual proportions',
  backLabel = 'Back · QR opens oliviasgarden.org/donate (seed_card / print / free_seeds)',
} = {}) {
  const pad = 90;
  const gap = 90;
  const label = 60;
  const width = Math.round(TRIM.width * (dpi / POINTS_PER_INCH));
  const height = Math.round(TRIM.height * (dpi / POINTS_PER_INCH));
  const canvasW = pad * 2 + width * 2 + gap;
  const canvasH = pad * 2 + height + label;
  const labels = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
    <g font-family="DejaVu Sans, Arial, sans-serif" font-size="30" fill="#4f3825">
      <text x="${pad}" y="${pad + height + 48}">${frontLabel}</text>
      <text x="${pad + width + gap}" y="${pad + height + 48}">${backLabel}</text>
    </g>
    <rect x="${pad - 1}" y="${pad - 1}" width="${width + 2}" height="${height + 2}" fill="none" stroke="#c9c0ad" stroke-width="2"/>
    <rect x="${pad + width + gap - 1}" y="${pad - 1}" width="${width + 2}" height="${height + 2}" fill="none" stroke="#c9c0ad" stroke-width="2"/>
  </svg>`);
  await sharp({ create: { width: canvasW, height: canvasH, channels: 3, background: '#ebe7de' } })
    .composite([
      { input: labels, left: 0, top: 0 },
      { input: frontPng, left: pad, top: pad },
      { input: backPng, left: pad + width + gap, top: pad },
    ])
    .png()
    .toFile(path);
}

async function buildProof(frontBleed, backBleed, path, {
  dpi = DPI,
  media = MEDIA,
  trimBox = TRIM_BOX,
  safeBox = SAFE_BOX,
  safeLegend = '- - safe area (0.125 in inside trim)',
  bleedLegend = 'outside red = 0.125 in bleed',
} = {}) {
  const scale = dpi / POINTS_PER_INCH;
  const w = Math.round(media.width * scale);
  const h = Math.round(media.height * scale);
  const pad = 60;
  const legend = 70;
  const canvasW = w + pad * 2;
  const canvasH = h * 2 + pad * 3 + legend;
  const boxes = (top) => `
    <rect x="${pad + trimBox.x * scale}" y="${top + trimBox.y * scale}" width="${trimBox.width * scale}" height="${trimBox.height * scale}" fill="none" stroke="#d62828" stroke-width="3" stroke-dasharray="14 8"/>
    <rect x="${pad + safeBox.x * scale}" y="${top + safeBox.y * scale}" width="${safeBox.width * scale}" height="${safeBox.height * scale}" fill="none" stroke="#1d70d6" stroke-width="3" stroke-dasharray="6 6"/>`;
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
    ${boxes(pad)}${boxes(pad * 2 + h)}
    <g font-family="DejaVu Sans, Arial, sans-serif" font-size="22">
      <text x="${pad}" y="${pad * 3 + h * 2 + 36}" fill="#d62828">— — trim 3.5 × 2 in</text>
      <text x="${pad + 260}" y="${pad * 3 + h * 2 + 36}" fill="#1d70d6">${safeLegend}</text>
      <text x="${pad + 680}" y="${pad * 3 + h * 2 + 36}" fill="#4f3825">${bleedLegend}</text>
    </g>
  </svg>`);
  await sharp({ create: { width: canvasW, height: canvasH, channels: 3, background: '#ffffff' } })
    .composite([
      { input: frontBleed, left: pad, top: pad },
      { input: backBleed, left: pad, top: pad * 2 + h },
      { input: overlay, left: 0, top: 0 },
    ])
    .png()
    .toFile(path);
}

// ---------------------------------------------------------------------------
// GotPrint (Amazon listing) export: `npm run print:seed-cards -- --gotprint`.

const GOTPRINT_PX = {
  width: Math.round((GOTPRINT_MEDIA.width / POINTS_PER_INCH) * GOTPRINT_DPI),
  height: Math.round((GOTPRINT_MEDIA.height / POINTS_PER_INCH) * GOTPRINT_DPI),
};
const gp = (name) => join(GOTPRINT_OUT, name);
/**
 * The browser page the GotPrint layout is measured on: 100 CSS px per inch
 * (370 x 220) at a 3.5x device scale factor, 1295 x 770 px. Its screenshot is
 * the PNG only when poppler is missing: Chromium's headless shell can set text
 * slightly wider on screen than in its PDF, so the PNG is normally rasterised
 * from the print PDF itself.
 */
const GOTPRINT_CSS_PX_PER_INCH = 100;
const GOTPRINT_VIEWPORT = {
  width: Math.round((GOTPRINT_MEDIA.width / POINTS_PER_INCH) * GOTPRINT_CSS_PX_PER_INCH),
  height: Math.round((GOTPRINT_MEDIA.height / POINTS_PER_INCH) * GOTPRINT_CSS_PX_PER_INCH),
};
/** Amazon's Customize step: separate front and back files (PDF, PNG or JPG), each at most this size. */
const AMAZON_MAX_UPLOAD_MB = 15;

/** The card SVG cropped from 0.125 in to GotPrint's 0.1 in bleed, at the given width and height. */
function gotprintView(svg, width, height) {
  const { x, y, width: w, height: h } = GOTPRINT_CROP;
  return svg
    .replace(/viewBox="0 0 [\d.]+ [\d.]+"/, `viewBox="${x} ${y} ${w} ${h}"`)
    .replace(/width="[\d.]+in"/, `width="${width}"`)
    .replace(/height="[\d.]+in"/, `height="${height}"`);
}

/** The flat colour of a side's background rect, by brand token name. */
function backgroundToken(svg) {
  const fill = svg.match(/<rect id="background"[^>]*fill="(#[0-9a-f]{6})"/i)?.[1]?.toLowerCase();
  const token = Object.entries(COLORS).find(([, hex]) => hex === fill)?.[0];
  if (!token) throw new Error(`background ${fill} is not a brand colour`);
  return token;
}

/**
 * Pixels on the outermost rows and columns that are pure white: unprinted paper
 * (or Chromium's page background), i.e. where the artwork stops short of the
 * edge. Light okra pixels at the bleed are artwork and are not pure white.
 */
async function whiteEdgePixels(path) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  const edge = (x, y) => {
    const i = (y * info.width + x) * info.channels;
    if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) count += 1;
  };
  for (let x = 0; x < info.width; x += 1) { edge(x, 0); edge(x, info.height - 1); }
  for (let y = 1; y < info.height - 1; y += 1) { edge(0, y); edge(info.width - 1, y); }
  return count;
}

/** The libvips CMYK profile as a file, so poppler can soft-proof the PDFs through the same profile. */
async function writeCmykProfile(path) {
  const tiff = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } })
    .withIccProfile(CMYK_PROFILE).toColourspace('cmyk').tiff().toBuffer();
  const { icc } = await sharp(tiff).metadata();
  writeFileSync(path, icc);
}

/** An sRGB image as it would print through the CMYK profile, back in sRGB. */
async function softProof(path) {
  const cmyk = await sharp(path).removeAlpha().withIccProfile(CMYK_PROFILE).toColourspace('cmyk').tiff().toBuffer();
  return sharp(cmyk).toColourspace('srgb').png().toBuffer();
}

async function gotprint(svgs) {
  mkdirSync(GOTPRINT_OUT, { recursive: true });
  const label = (side) => `GotPrint ${side}`;
  const table = cmykTable();
  const conversions = {};
  const layouts = {};
  const pngFrom = {};
  const poppler = hasCommand('pdftoppm');

  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ deviceScaleFactor: GOTPRINT_DPI / GOTPRINT_CSS_PX_PER_INCH });
    for (const side of SIDES) {
      // Layout, measured in the browser.
      const p = await context.newPage();
      await p.setViewportSize(GOTPRINT_VIEWPORT);
      await p.setContent(page(gotprintView(svgs[side], `${GOTPRINT_VIEWPORT.width}px`, `${GOTPRINT_VIEWPORT.height}px`)), { waitUntil: 'load' });
      layouts[side] = await measure(p);
      const shot = await p.screenshot({ type: 'png', omitBackground: false });
      await p.close();

      // Vector PDF, one page, then rewritten as DeviceCMYK. Chromium snaps a
      // page to whole device pixels, which 3.7 x 2.2 in is not, so the page is
      // drawn at the template's exact 3.75 x 2.25 in and the content shifted
      // onto the 3.7 x 2.2 in page; the extra 0.025 in falls outside it.
      const pdfPage = await browser.newPage();
      await pdfPage.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
        @page { size: ${inches(MEDIA.width)}in ${inches(MEDIA.height)}in; margin: 0 }
        html, body { margin: 0; padding: 0 }
        .card { width: ${inches(MEDIA.width)}in; height: ${inches(MEDIA.height)}in; overflow: hidden }
        svg { display: block }
      </style></head><body><div class="card">${svgs[side].replace(/<\?xml[^>]*\?>/, '')}</div></body></html>`, { waitUntil: 'load' });
      await pdfPage.evaluate(() => document.fonts.ready);
      const rawPdf = await pdfPage.pdf({ preferCSSPageSize: true, printBackground: true });
      await pdfPage.close();

      const pdf = await PDFDocument.load(rawPdf);
      for (const pg of pdf.getPages()) {
        // The crop is symmetric, so the PDF's bottom-up y offset equals the template's x/y offset.
        pg.translateContent(-GOTPRINT_CROP.x, -GOTPRINT_CROP.y);
        pg.setMediaBox(0, 0, GOTPRINT_MEDIA.width, GOTPRINT_MEDIA.height);
        pg.setBleedBox(0, 0, GOTPRINT_MEDIA.width, GOTPRINT_MEDIA.height);
        pg.setCropBox(0, 0, GOTPRINT_MEDIA.width, GOTPRINT_MEDIA.height);
        pg.setTrimBox(GOTPRINT_TRIM_BOX.x, GOTPRINT_TRIM_BOX.y, GOTPRINT_TRIM_BOX.width, GOTPRINT_TRIM_BOX.height);
      }

      // 350 DPI PNG fallback at bleed size (1295 x 770 px), rasterised from this
      // PDF before its CMYK conversion, so its type sets exactly like the PDF's.
      let png = shot;
      pngFrom[side] = 'browser screenshot (install poppler-utils to rasterise the PDF instead)';
      if (poppler) {
        const tmp = join(tmpdir(), `seed-cards-${process.pid}-${side}`);
        try {
          writeFileSync(`${tmp}.pdf`, await pdf.save());
          execFileSync('pdftoppm', ['-r', String(GOTPRINT_DPI), '-png', '-singlefile', `${tmp}.pdf`, tmp]);
          png = readFileSync(`${tmp}.png`);
          pngFrom[side] = 'the print PDF, rasterised by poppler';
        } finally {
          rmSync(`${tmp}.pdf`, { force: true });
          rmSync(`${tmp}.png`, { force: true });
        }
      }
      await sharp(png).withIccProfile('srgb').withMetadata({ density: GOTPRINT_DPI }).png()
        .toFile(gp(`seed-card-${side}-gotprint-350dpi.png`));

      conversions[side] = await convertPdfToCmyk(pdf, {
        table, background: CMYK[backgroundToken(svgs[side])], profile: CMYK_PROFILE,
      });
      pdf.setTitle(`Olivia’s Garden Foundation seed mailing thank-you card, ${side} (GotPrint)`);
      pdf.setAuthor('Olivia’s Garden Foundation');
      pdf.setSubject(`3.5 x 2 in business card, ${side}. 3.7 x 2.2 in artwork with 0.1 in bleed, CMYK.`);
      pdf.setCreator('print/seed-cards (npm run print:seed-cards -- --gotprint)');
      pdf.setProducer('Chromium via Playwright, converted to DeviceCMYK with pdf-lib and sharp');
      pdf.setCreationDate(PDF_DATE);
      pdf.setModificationDate(PDF_DATE);
      writeFileSync(gp(`seed-card-${side}-gotprint.pdf`), await pdf.save());
    }
  } finally {
    await browser.close();
  }

  // Amazon's Customize uploader takes one PDF, PNG or JPG a side, at most 15 MB each.
  for (const side of SIDES) {
    for (const name of [`seed-card-${side}-gotprint.pdf`, `seed-card-${side}-gotprint-350dpi.png`]) {
      const bytes = statSync(gp(name)).size;
      check(`${label(side)}: ${name} is under Amazon's ${AMAZON_MAX_UPLOAD_MB} MB upload limit`, bytes <= AMAZON_MAX_UPLOAD_MB * 1024 * 1024,
        `${(bytes / 1024 / 1024).toFixed(2)} MB`);
    }
  }

  // CMYK builds.
  const heavy = Object.entries(CMYK).filter(([, cmyk]) => totalInk(cmyk) > MAX_TOTAL_INK);
  check(`GotPrint: every CMYK build stays under ${MAX_TOTAL_INK}% total ink`, heavy.length === 0,
    heavy.length ? heavy.map(([n, c]) => `${n} ${totalInk(c)}%`).join(', ')
      : `heaviest ${Math.max(...Object.values(CMYK).map(totalInk))}%`);
  check('GotPrint: QR modules print as 100% K only', CMYK.black.join('/') === '0/0/0/100', CMYK.black.join('/'));

  const okra = await sharp(join(ROOT, 'assets/okra-plant.png')).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  const alpha = { data: okra.data, width: okra.info.width, height: okra.info.height };
  for (const side of SIDES) {
    const png = gp(`seed-card-${side}-gotprint-350dpi.png`);
    const meta = await sharp(png).metadata();
    check(`${label(side)}: PNG is ${GOTPRINT_PX.width} x ${GOTPRINT_PX.height} (3.7 x 2.2 in at ${GOTPRINT_DPI} DPI) and tagged ${GOTPRINT_DPI} DPI`,
      meta.width === GOTPRINT_PX.width && meta.height === GOTPRINT_PX.height && meta.density === GOTPRINT_DPI,
      `${meta.width}x${meta.height}, ${meta.density} DPI, from ${pngFrom[side]}`);
    const white = await whiteEdgePixels(png);
    check(`${label(side)}: background and artwork reach the bleed edge on every side`, white === 0, `${white} unprinted edge pixel(s)`);
    checkLayout(label(side), layouts[side], alpha, {
      safeBox: GOTPRINT_SAFE_BOX_TEMPLATE, safeName: 'GotPrint’s safe area (0.1 in inside trim, 0.2 in from the artwork edge)',
    });
  }
  const backPngQr = await decodeQr(gp('seed-card-back-gotprint-350dpi.png'));
  check(`QR (GotPrint back PNG, ${GOTPRINT_DPI} DPI) decodes to the donation URL`, backPngQr === DONATION_URL, backPngQr ?? 'not decoded');

  // The PDFs.
  for (const side of SIDES) {
    const file = gp(`seed-card-${side}-gotprint.pdf`);
    const pdf = await PDFDocument.load(readFileSync(file));
    const pages = pdf.getPages();
    const [first] = pages;
    const media = first.getMediaBox();
    const trim = first.getTrimBox();
    const bleed = first.getBleedBox();
    const near = (a, b) => Math.abs(a - b) < 0.01;
    check(`${label(side)} PDF: one page, 3.7 x 2.2 in media and bleed box, 3.5 x 2 in trim box 0.1 in in`,
      pages.length === 1
        && near(media.width, GOTPRINT_MEDIA.width) && near(media.height, GOTPRINT_MEDIA.height)
        && near(bleed.width, GOTPRINT_MEDIA.width) && near(bleed.height, GOTPRINT_MEDIA.height)
        && near(trim.x, GOTPRINT_BLEED) && near(trim.y, GOTPRINT_BLEED) && near(trim.width, TRIM.width) && near(trim.height, TRIM.height),
      `${pages.length} page(s), media ${media.width}x${media.height}, trim ${trim.x},${trim.y} ${trim.width}x${trim.height} pt`);
    const { used, unknown, images } = conversions[side];
    check(`${label(side)} PDF: every colour has a CMYK build`, unknown.length === 0,
      unknown.length ? `no build for ${unknown.join(', ')}` : `converted ${used.join(', ')}`);
    const problems = auditPdfColour(pdf);
    check(`${label(side)} PDF: CMYK only, no RGB colour, ICC RGB profile or transparency left`, problems.length === 0, problems.join('; '));
    const { fonts, missing } = unembeddedFonts(pdf);
    check(`${label(side)} PDF: all fonts embedded`, fonts > 0 && missing.length === 0, missing.length ? missing.join(', ') : `${fonts} embedded font(s)`);
    if (layouts[side].illustration) {
      const ppi = Math.min(...images.map((img) => img.width / inches(layouts[side].illustration.width)));
      check(`${label(side)} PDF: okra artwork at least ${GOTPRINT_DPI} ppi as placed`, images.length > 0 && ppi >= GOTPRINT_DPI,
        `${images.length} image(s), ${ppi.toFixed(0)} ppi`);
    }
    if (hasCommand('pdftotext')) {
      const text = normalizeCopy(execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }));
      const keys = Object.keys(COPY).filter((k) => k.startsWith(`${side}.`));
      // The wordmark's letter-spaced FOUNDATION can extract as "FO UNDAT IO N", so it is compared
      // without spaces (and in any case, for the small caps); every other string must match exactly.
      const squash = (t) => t.replace(/\s+/g, '').toLowerCase();
      const absent = keys.filter((k) => (k === 'front.brand' ? !squash(text).includes(squash(COPY[k])) : !text.includes(COPY[k])));
      check(`${label(side)} PDF: approved copy present verbatim in the PDF text`, absent.length === 0,
        absent.length ? `missing ${absent.join(', ')}` : `${keys.length} strings`);
    }
  }

  // Soft proof: poppler renders each CMYK PDF through the same CMYK profile.
  const proofs = {};
  if (poppler) {
    const icc = join(tmpdir(), `seed-cards-cmyk-${process.pid}.icc`);
    await writeCmykProfile(icc);
    try {
      for (const side of SIDES) {
        execFileSync('pdftoppm', ['-r', String(GOTPRINT_DPI), '-png', '-singlefile', '-defaultcmykprofile', icc,
          gp(`seed-card-${side}-gotprint.pdf`), gp(`pdf-render-${side}`)]);
        proofs[side] = gp(`pdf-render-${side}.png`);
        const size = await pngSize(proofs[side]);
        check(`${label(side)} PDF renders at ${GOTPRINT_PX.width} x ${GOTPRINT_PX.height} (${GOTPRINT_DPI} DPI with bleed)`,
          size.width === GOTPRINT_PX.width && size.height === GOTPRINT_PX.height, `${size.width}x${size.height}`);
        const white = await whiteEdgePixels(proofs[side]);
        check(`${label(side)} PDF: artwork reaches the page edge on every side`, white === 0, `${white} unprinted edge pixel(s)`);
        // Compare like with like: the PNG soft-proofed through the same profile.
        const pngProof = await softProof(gp(`seed-card-${side}-gotprint-350dpi.png`));
        const diff = await meanDifference(proofs[side], pngProof);
        check(`${label(side)} PDF (CMYK soft proof) matches the ${side} PNG (soft-proofed)`, diff < 6, `mean channel difference ${diff.toFixed(2)}`);
      }
    } finally {
      rmSync(icc, { force: true });
    }
    const fromPdf = await decodeQr(proofs.back);
    check('QR (rendered from the GotPrint back PDF) decodes to the donation URL', fromPdf === DONATION_URL, fromPdf ?? 'not decoded');
  } else {
    check('GotPrint PDFs rendered for inspection (pdftoppm)', true, 'skipped: install poppler-utils to rasterise the PDFs');
  }

  // Review images: the CMYK soft proof when poppler is available, else the PNGs.
  const sources = Object.keys(proofs).length ? proofs : Object.fromEntries(SIDES.map((s) => [s, gp(`seed-card-${s}-gotprint-350dpi.png`)]));
  const bleedPx = Math.round((GOTPRINT_BLEED / POINTS_PER_INCH) * GOTPRINT_DPI);
  const trimPx = { width: GOTPRINT_PX.width - 2 * bleedPx, height: GOTPRINT_PX.height - 2 * bleedPx };
  const trimmed = await Promise.all(SIDES.map((s) => sharp(sources[s]).extract({ left: bleedPx, top: bleedPx, ...trimPx }).png().toBuffer()));
  // Say which file the preview shows and what was checked: without poppler it is the sRGB PNG, and the PDF went unrendered.
  const labels = Object.keys(proofs).length
    ? { frontLabel: 'Front · 3.5 × 2 in trim · CMYK soft proof of the GotPrint PDF', backLabel: 'Back · CMYK soft proof of the GotPrint PDF · QR checked on the PDF' }
    : { frontLabel: 'Front · 3.5 × 2 in trim · sRGB PNG preview · PDF unverified', backLabel: 'Back · sRGB PNG preview · PDF unverified · QR checked on the PNG only' };
  await buildPreview(trimmed[0], trimmed[1], gp('gotprint-preview.png'), { dpi: GOTPRINT_DPI, ...labels });
  await buildProof(sources.front, sources.back, gp('gotprint-proof.png'), {
    dpi: GOTPRINT_DPI,
    media: GOTPRINT_MEDIA,
    trimBox: GOTPRINT_TRIM_BOX,
    safeBox: GOTPRINT_SAFE_BOX,
    safeLegend: '- - safe area (0.1 in inside trim)',
    bleedLegend: 'outside red = 0.1 in bleed',
  });

  return {
    dpi: GOTPRINT_DPI,
    artwork: '3.7 x 2.2 in (0.1 in bleed), trim 3.5 x 2 in, safe area 3.3 x 1.8 in',
    cmykProfile: 'libvips built-in coated CMYK ("Chemical proof"), relative colorimetric; QR black overridden to 100% K',
    cmyk: Object.fromEntries(Object.entries(CMYK).map(([n, [c, m, y, k]]) => [n, { hex: { ...COLORS, ...PRINT_COLORS }[n], c, m, y, k }])),
    files: [...SIDES.flatMap((s) => [`gotprint/seed-card-${s}-gotprint.pdf`, `gotprint/seed-card-${s}-gotprint-350dpi.png`]),
      'gotprint/gotprint-preview.png', 'gotprint/gotprint-proof.png'],
  };
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  const matrix = qrMatrix(DONATION_URL);
  const svgs = {
    front: buildCardSvg(join(ROOT, 'templates/front.svg')),
    back: buildCardSvg(join(ROOT, 'templates/back.svg'), { qr: { matrix } }),
  };
  for (const side of SIDES) writeFileSync(out(`seed-card-${side}.svg`), svgs[side]);

  // Standalone QR, decoded on its own before it is judged on the card.
  writeFileSync(out('seed-card-qr.svg'), qrSvgDocument(matrix));
  await sharp(Buffer.from(qrSvgDocument(matrix)), { density: DPI }).flatten({ background: '#ffffff' }).png().toFile(out('seed-card-qr.png'));
  const standalone = await decodeQr(out('seed-card-qr.png'));
  check('QR (standalone) decodes to the donation URL', standalone === DONATION_URL, standalone ?? 'not decoded');

  const browser = await launchChromium();
  const layouts = {};
  try {
    const context = await browser.newContext({ deviceScaleFactor: SCALE });
    for (const side of SIDES) {
      layouts[side] = await renderPng(context, trimView(svgs[side], TRIM_BOX, inches(TRIM.width), inches(TRIM.height)),
        inches(TRIM.width), inches(TRIM.height), out(`seed-card-${side}-300dpi.png`));
      await renderPng(context, svgs[side], inches(MEDIA.width), inches(MEDIA.height), out(`seed-card-${side}-bleed-300dpi.png`));
    }

    const pdfPage = await browser.newPage();
    const pages = SIDES.map((side, i) => `<div class="card"${i < SIDES.length - 1 ? ' style="break-after:page"' : ''}>${svgs[side].replace(/<\?xml[^>]*\?>/, '')}</div>`).join('');
    await pdfPage.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: ${inches(MEDIA.width)}in ${inches(MEDIA.height)}in; margin: 0 }
      html, body { margin: 0; padding: 0 }
      .card { width: ${inches(MEDIA.width)}in; height: ${inches(MEDIA.height)}in; overflow: hidden }
      svg { display: block }
    </style></head><body>${pages}</body></html>`, { waitUntil: 'load' });
    await pdfPage.evaluate(() => document.fonts.ready);
    const rawPdf = await pdfPage.pdf({ preferCSSPageSize: true, printBackground: true });
    await pdfPage.close();

    const pdf = await PDFDocument.load(rawPdf);
    for (const p of pdf.getPages()) {
      p.setMediaBox(0, 0, MEDIA.width, MEDIA.height);
      p.setBleedBox(0, 0, MEDIA.width, MEDIA.height);
      p.setCropBox(0, 0, MEDIA.width, MEDIA.height);
      p.setTrimBox(TRIM_BOX.x, TRIM_BOX.y, TRIM_BOX.width, TRIM_BOX.height);
    }
    pdf.setTitle('Olivia’s Garden Foundation seed mailing thank-you card');
    pdf.setAuthor('Olivia’s Garden Foundation');
    pdf.setSubject('3.5 x 2 in business card, 0.125 in bleed. Page 1 front, page 2 back.');
    pdf.setCreator('print/seed-cards (npm run print:seed-cards)');
    pdf.setProducer('Chromium via Playwright, boxes set with pdf-lib');
    pdf.setCreationDate(PDF_DATE);
    pdf.setModificationDate(PDF_DATE);
    writeFileSync(out('seed-cards-print.pdf'), await pdf.save());
  } finally {
    await browser.close();
  }

  // Raster exports.
  for (const side of SIDES) {
    const trim = await pngSize(out(`seed-card-${side}-300dpi.png`));
    check(`${side}: trim PNG is 1050 x 600 (3.5 x 2 in at ${DPI} DPI)`, trim.width === 1050 && trim.height === 600, `${trim.width}x${trim.height}`);
    const bleed = await pngSize(out(`seed-card-${side}-bleed-300dpi.png`));
    check(`${side}: bleed PNG is 1125 x 675 (3.75 x 2.25 in at ${DPI} DPI)`, bleed.width === 1125 && bleed.height === 675, `${bleed.width}x${bleed.height}`);
  }

  // Layout, copy and fonts.
  const okra = await sharp(join(ROOT, 'assets/okra-plant.png')).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  const alpha = { data: okra.data, width: okra.info.width, height: okra.info.height };
  for (const side of SIDES) checkLayout(side, layouts[side], alpha);

  const backBottom = Math.max(...layouts.back.essentials.map((e) => e.box.y + e.box.height));
  const margin = TRIM_BOX.y + TRIM_BOX.height - backBottom;
  check(`back: footer leaves at least ${inches(BACK_MIN_BOTTOM_MARGIN)} in above the trim`, margin >= BACK_MIN_BOTTOM_MARGIN,
    `${inches(margin).toFixed(3)} in`);

  for (const pair of CONTRAST_PAIRS) {
    const ratio = contrastRatio(pair.fg, pair.bg);
    check(`contrast: ${pair.name} ≥ ${pair.min}:1`, ratio >= pair.min, `${ratio.toFixed(2)}:1`);
  }

  // QR on the rendered back.
  const template = readFileSync(join(ROOT, 'templates/back.svg'), 'utf8');
  const qrOpen = template.match(/<g id="qr-code"[^>]*>/)[0];
  const qrBox = {
    x: Number(qrOpen.match(/data-x="([\d.]+)"/)[1]),
    y: Number(qrOpen.match(/data-y="([\d.]+)"/)[1]),
    size: Number(qrOpen.match(/data-size="([\d.]+)"/)[1]),
    radius: Number(template.match(/<g id="qr-code"[^>]*>\s*<rect[^>]*rx="([\d.]+)"/)?.[1] ?? 0),
  };
  const modules = matrix.size + 2 * QR_QUIET_ZONE_MODULES;
  const mm = moduleSizeMm(matrix, qrBox.size);
  check(`QR: module ≥ ${QR_MIN_MODULE_MM} mm`, mm >= QR_MIN_MODULE_MM,
    `version ${matrix.version}, ${matrix.size} modules + ${QR_QUIET_ZONE_MODULES}-module quiet zone, ${mm.toFixed(2)} mm modules, ${inches(qrBox.size).toFixed(2)} in with quiet zone`);
  check('QR: corner radius stays inside the quiet zone', qrBox.radius <= (qrBox.size / modules) * 1.5, `rx ${qrBox.radius} pt`);
  const darkest = await checkQuietZone(out('seed-card-back-300dpi.png'), qrBox, modules);
  check('QR: quiet zone is clear white on the rendered back', darkest >= 235, `darkest quiet-zone pixel ${darkest}`);
  const onCard = await decodeQr(out('seed-card-back-300dpi.png'));
  check('QR (rendered back, 300 DPI) decodes to the donation URL', onCard === DONATION_URL, onCard ?? 'not decoded');

  // The PDF itself.
  const pdf = await PDFDocument.load(readFileSync(out('seed-cards-print.pdf')));
  const pdfPages = pdf.getPages();
  check('PDF: two pages (front, back)', pdfPages.length === 2, `${pdfPages.length} pages`);
  pdfPages.forEach((p, i) => {
    const media = p.getMediaBox();
    const trim = p.getTrimBox();
    const bleed = p.getBleedBox();
    check(`PDF page ${i + 1}: 3.75 x 2.25 in media and bleed box, 3.5 x 2 in trim box`,
      media.width === MEDIA.width && media.height === MEDIA.height
        && bleed.width === MEDIA.width && bleed.height === MEDIA.height
        && trim.x === BLEED && trim.y === BLEED && trim.width === TRIM.width && trim.height === TRIM.height,
      `media ${media.width}x${media.height}, trim ${trim.x},${trim.y} ${trim.width}x${trim.height} pt`);
  });
  const { fonts, missing } = unembeddedFonts(pdf);
  check('PDF: all fonts embedded', fonts > 0 && missing.length === 0, missing.length ? missing.join(', ') : `${fonts} embedded font(s)`);

  if (hasCommand('pdftoppm')) {
    execFileSync('pdftoppm', ['-r', String(DPI), '-png', out('seed-cards-print.pdf'), out('pdf-render')]);
    for (const [i, side] of SIDES.entries()) {
      const rendered = out(`pdf-render-${i + 1}.png`);
      const size = await pngSize(rendered);
      check(`PDF page ${i + 1} renders at 1125 x 675 (${DPI} DPI with bleed)`, size.width === 1125 && size.height === 675, `${size.width}x${size.height}`);
      const diff = await meanDifference(rendered, out(`seed-card-${side}-bleed-300dpi.png`));
      check(`PDF page ${i + 1} matches the ${side} PNG`, diff < 6, `mean channel difference ${diff.toFixed(2)}`);
    }
    const fromPdf = await decodeQr(out('pdf-render-2.png'));
    check('QR (rendered from the PDF) decodes to the donation URL', fromPdf === DONATION_URL, fromPdf ?? 'not decoded');
  } else {
    check('PDF rendered for inspection (pdftoppm)', true, 'skipped: install poppler-utils to rasterise the PDF');
  }

  await buildPreview(out('seed-card-front-300dpi.png'), out('seed-card-back-300dpi.png'), out('seed-cards-preview.png'));
  await buildProof(out('seed-card-front-bleed-300dpi.png'), out('seed-card-back-bleed-300dpi.png'), out('seed-cards-proof.png'));

  const gotprintReport = WANT_GOTPRINT ? await gotprint(svgs) : undefined;

  const failed = results.filter((r) => !r.ok);
  writeFileSync(out('report.json'), `${JSON.stringify({
    donationUrl: DONATION_URL, qrVersion: matrix.version, ...(gotprintReport && { gotprint: gotprintReport }), checks: results,
  }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Files in ${OUT}`);
  if (failed.length) process.exitCode = 1;
}

await main();
