// CMYK conversion for the GotPrint export. Chromium writes the card PDF in
// sRGB; this rewrites it as DeviceCMYK without rasterising anything: every
// flat colour operator is replaced with the brand CMYK build from
// card.config.mjs, and the one image (the okra artwork) is converted with the
// same ICC profile and flattened onto the page background, so the PDF has no
// RGB and no transparency left.

import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { CMYK, COLORS, PRINT_COLORS } from '../../card.config.mjs';

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)`;
const RGB_OPERATOR = new RegExp(String.raw`(^|\s)(${NUMBER})\s+(${NUMBER})\s+(${NUMBER})\s+(rg|RG)(?=\s|$)`, 'g');
/** Operators that set a colour in any space other than DeviceCMYK (k / K). */
const NON_CMYK_OPERATORS = new Set(['rg', 'RG', 'g', 'G', 'cs', 'CS', 'sc', 'SC', 'scn', 'SCN']);

/** Map of #rrggbb to [c, m, y, k] percent for every colour with a CMYK build. */
export function cmykTable(cmyk = CMYK, colors = { ...COLORS, ...PRINT_COLORS }) {
  const table = new Map();
  for (const [name, hex] of Object.entries(colors)) {
    if (!cmyk[name]) throw new Error(`No CMYK build for ${name} (${hex}) in card.config.mjs`);
    table.set(hex.toLowerCase(), cmyk[name]);
  }
  return table;
}

/** PDF rg operands (0-1) to #rrggbb. */
export function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** [c, m, y, k] percent as PDF operands (0-1). */
export function formatCmyk(cmyk) {
  return cmyk.map((v) => {
    const s = String(Math.round(v * 100) / 10000);
    return s.startsWith('0.') ? s.slice(1) : s;
  }).join(' ');
}

export function totalInk(cmyk) {
  return cmyk.reduce((sum, v) => sum + v, 0);
}

/**
 * Replaces every `r g b rg` / `r g b RG` in a content stream with the CMYK
 * build of that colour (`c m y k k` / `K`). Colours without a build are left
 * as they are and reported, so the audit fails rather than guessing.
 */
export function convertContentStream(text, table) {
  const used = new Set();
  const unknown = new Set();
  const converted = text.replace(RGB_OPERATOR, (match, lead, r, g, b, op) => {
    const hex = rgbToHex(Number(r), Number(g), Number(b));
    const cmyk = table.get(hex);
    if (!cmyk) {
      unknown.add(hex);
      return match;
    }
    used.add(hex);
    return `${lead}${formatCmyk(cmyk)} ${op === 'rg' ? 'k' : 'K'}`;
  });
  return { text: converted, used: [...used].sort(), unknown: [...unknown].sort() };
}

/** Colour operators in a content stream that are not DeviceCMYK. */
export function nonCmykOperators(text) {
  return [...new Set(text.split(/[\s[\]<>()/]+/).filter((token) => NON_CMYK_OPERATORS.has(token)))];
}

/** Composites a CMYK image (4 bytes a pixel) with an alpha mask onto a flat CMYK colour (percent). */
export function flattenOnto(cmykPixels, alpha, background) {
  const bg = background.map((v) => (v / 100) * 255);
  const out = Buffer.alloc(cmykPixels.length);
  for (let i = 0; i < alpha.length; i += 1) {
    const a = alpha[i] / 255;
    for (let c = 0; c < 4; c += 1) {
      out[i * 4 + c] = Math.round(cmykPixels[i * 4 + c] * a + bg[c] * (1 - a));
    }
  }
  return out;
}

/** sRGB pixels (3 bytes a pixel) to CMYK (4 bytes, 0 = no ink) with the given sharp/libvips profile. */
export async function rgbToCmykPixels(rgb, width, height, profile) {
  const { data, info } = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .withIccProfile(profile)
    .toColourspace('cmyk')
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`expected 4 CMYK channels, got ${info.channels}`);
  return data;
}

function streams(pdf) {
  return pdf.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream);
}

/** Refs (as strings) of every page content stream; /Contents may be one stream or an array of them. */
function pageContentRefs(pdf) {
  const refs = new Set();
  for (const page of pdf.getPages()) {
    const contents = page.node.get(PDFName.of('Contents'));
    const list = contents instanceof PDFArray ? contents.asArray() : [contents];
    list.filter(Boolean).forEach((ref) => refs.add(ref.toString()));
  }
  return refs;
}

const name = (dict, key) => {
  const value = dict.get(PDFName.of(key));
  return value instanceof PDFName ? value.asString() : value;
};

/**
 * Converts a Chromium card PDF (pdf-lib document, modified in place) to
 * DeviceCMYK. `background` is the CMYK build of the page background images
 * are flattened onto.
 * @returns {{ used: string[], unknown: string[], images: { width: number, height: number }[] }}
 */
export async function convertPdfToCmyk(pdf, { table, background, profile }) {
  const used = new Set();
  const unknown = new Set();
  const images = [];
  const contentRefs = pageContentRefs(pdf);

  for (const [ref, stream] of streams(pdf)) {
    const { dict } = stream;
    const subtype = name(dict, 'Subtype');
    if (subtype === '/Image') {
      if (dict.has(PDFName.of('Matte')) || name(dict, 'ColorSpace') === '/DeviceGray') continue; // masks: handled with their image
      const smaskRef = dict.get(PDFName.of('SMask'));
      const width = dict.get(PDFName.of('Width')).asNumber();
      const height = dict.get(PDFName.of('Height')).asNumber();
      if (dict.get(PDFName.of('BitsPerComponent')).asNumber() !== 8) throw new Error(`image ${ref}: not 8 bits per component`);
      const pixels = Buffer.from(decodePDFRawStream(stream).decode());
      if (pixels.length !== width * height * 3) throw new Error(`image ${ref}: expected RGB pixels`);
      const cmyk = await rgbToCmykPixels(pixels, width, height, profile);
      const alpha = smaskRef
        ? Buffer.from(decodePDFRawStream(pdf.context.lookup(smaskRef)).decode())
        : Buffer.alloc(width * height, 255);
      const flat = flattenOnto(cmyk, alpha, background);
      pdf.context.assign(ref, pdf.context.flateStream(flat, {
        Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceCMYK', BitsPerComponent: 8,
      }));
      if (smaskRef) pdf.context.delete(smaskRef);
      // Drop the image's sRGB ICC profile stream ([/ICCBased ref]) with it.
      const space = dict.get(PDFName.of('ColorSpace'));
      if (space instanceof PDFArray && space.get(1) instanceof PDFRef) pdf.context.delete(space.get(1));
      images.push({ width, height });
    } else if (subtype === '/Form' || contentRefs.has(ref.toString())) {
      const text = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
      const result = convertContentStream(text, table);
      result.used.forEach((c) => used.add(c));
      result.unknown.forEach((c) => unknown.add(c));
      const extra = {};
      for (const [key, value] of stream.dict.entries()) {
        if (!['Filter', 'Length', 'DecodeParms'].includes(key.asString().slice(1))) extra[key.asString().slice(1)] = value;
      }
      pdf.context.assign(ref, pdf.context.flateStream(Buffer.from(result.text, 'latin1'), extra));
    }
  }
  return { used: [...used].sort(), unknown: [...unknown].sort(), images };
}

/** Everything in a PDF that is not CMYK: colour operators, image colour spaces, soft masks and RGB ICC profiles. */
export function auditPdfColour(pdf) {
  const problems = [];
  const contentRefs = pageContentRefs(pdf);
  for (const [ref, object] of pdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream) {
      const subtype = name(object.dict, 'Subtype');
      if (subtype === '/Image') {
        const space = name(object.dict, 'ColorSpace');
        if (space !== '/DeviceCMYK') problems.push(`image ${ref}: colour space ${space ?? 'array'}`);
        if (object.dict.has(PDFName.of('SMask'))) problems.push(`image ${ref}: soft mask (transparency)`);
      } else if (subtype === '/Form' || contentRefs.has(ref.toString())) {
        const ops = nonCmykOperators(Buffer.from(decodePDFRawStream(object).decode()).toString('latin1'));
        if (ops.length) problems.push(`content ${ref}: ${ops.join(', ')}`);
      } else if (object.dict.get(PDFName.of('N'))?.asNumber?.() === 3) {
        problems.push(`stream ${ref}: RGB ICC profile`);
      }
    } else if (object instanceof PDFDict) {
      if (object.has(PDFName.of('SMask')) && name(object, 'SMask') !== '/None') problems.push(`graphics state ${ref}: soft mask`);
      const ca = [object.get(PDFName.of('ca')), object.get(PDFName.of('CA'))].filter(Boolean).map((v) => v.asNumber());
      if (ca.some((v) => v < 1)) problems.push(`graphics state ${ref}: opacity below 1`);
    }
  }
  return problems;
}
