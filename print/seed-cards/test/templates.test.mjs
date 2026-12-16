import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { COLORS, COPY, DONATION_URL } from '../card.config.mjs';
import { boxesOverlap, insideBox, maxAlphaInBox, normalizeCopy, overlappingPairs } from '../scripts/lib/checks.mjs';
import { qrMatrix } from '../scripts/lib/qr.mjs';
import { buildCardSvg } from '../scripts/lib/svg.mjs';
import { extractOkra } from '../scripts/extract-okra.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const template = (side) => join(root, 'templates', `${side}.svg`);
const read = (side) => readFileSync(template(side), 'utf8');

/** The words of each data-copy element in a template, joined the way the generator reads them. */
function templateCopy(svg) {
  const copy = {};
  for (const match of svg.matchAll(/<(text|g)\b[^>]*data-copy="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    const inner = match[3].replace(/<!--[\s\S]*?-->/g, '');
    const texts = [...inner.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]);
    const raw = match[1] === 'text' ? [inner] : texts;
    copy[match[2]] = normalizeCopy(raw.join(' ').replace(/<[^>]+>/g, ' '));
  }
  return copy;
}

test('templates carry the approved copy verbatim', () => {
  const copy = { ...templateCopy(read('front')), ...templateCopy(read('back')) };
  assert.deepEqual(Object.keys(copy).sort(), Object.keys(COPY).sort());
  for (const [key, text] of Object.entries(copy)) {
    if (key === 'front.brand') assert.equal(text.toLowerCase(), COPY[key].toLowerCase());
    else assert.equal(text, COPY[key], key);
  }
});

test('templates print only the bare foundation domain: no tagged link, price or extra call to action', () => {
  for (const side of ['front', 'back']) {
    const text = read(side).replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(text, /https?:|www\.|utm_|\$\d/, side);
    const domains = text.match(/[\w.-]+\.org\S*/g) ?? [];
    assert.deepEqual(domains, side === 'back' ? ['oliviasgarden.org'] : [], side);
  }
});

test('templates use only brand colours, plus white and black for the QR code', () => {
  const allowed = new Set([...Object.values(COLORS), '#ffffff', '#000000']);
  for (const side of ['front', 'back']) {
    for (const [, colour] of read(side).matchAll(/(?:fill|stroke)="(#[0-9a-f]{6})"/gi)) {
      assert.ok(allowed.has(colour.toLowerCase()), `${side}: ${colour}`);
    }
  }
});

test('social icons are the site footer glyphs', () => {
  const footer = readFileSync(new URL('../../../packages/ui/src/components/SiteFooter.tsx', import.meta.url), 'utf8');
  const back = read('back');
  const icons = [...back.matchAll(/<path transform="[^"]*" fill="[^"]*"\s+d="([^"]+)"/g)];
  assert.equal(icons.length, 2, 'Instagram and Facebook glyphs');
  for (const [, d] of icons) {
    assert.ok(footer.includes(`d="${d}"`), `icon path not found in SiteFooter.tsx: ${d.slice(0, 30)}…`);
  }
});

test('generated SVGs are self-contained and keep the logo as vector', () => {
  const front = buildCardSvg(template('front'));
  const back = buildCardSvg(template('back'), { qr: { matrix: qrMatrix(DONATION_URL) } });
  for (const svg of [front, back]) {
    assert.doesNotMatch(svg, /href="(?!data:)/);
    assert.doesNotMatch(svg, /url\("(?!data:)/);
  }
  const logo = readFileSync(join(root, '../../apps/web/public/images/icons/logo.svg'), 'utf8');
  const logoPath = logo.match(/ d="([^"]{40})/)[1];
  assert.ok(front.includes(logoPath), 'logo path is inlined from apps/web/public/images/icons/logo.svg');
  assert.match(back, /<path fill="#000000" shape-rendering="crispEdges" d="M/);
});

test('layout checks: containment, overlap and illustration alpha', () => {
  const safe = { x: 18, y: 18, width: 234, height: 126 };
  assert.equal(insideBox({ x: 18, y: 18, width: 10, height: 10 }, safe), true);
  assert.equal(insideBox({ x: 17, y: 18, width: 10, height: 10 }, safe), false);
  assert.equal(boxesOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 5, height: 5 }), false);
  assert.deepEqual(overlappingPairs([
    { name: 'a', box: { x: 0, y: 0, width: 10, height: 10 } },
    { name: 'b', box: { x: 5, y: 5, width: 10, height: 10 } },
    { name: 'c', box: { x: 50, y: 50, width: 1, height: 1 } },
  ]), [['a', 'b']]);
  const alpha = { data: Buffer.from([0, 0, 0, 255]), width: 2, height: 2 };
  const placement = { x: 100, y: 0, width: 20, height: 20 };
  assert.equal(maxAlphaInBox(alpha, placement, { x: 100, y: 0, width: 9, height: 9 }), 0);
  assert.equal(maxAlphaInBox(alpha, placement, { x: 111, y: 11, width: 2, height: 2 }), 255);
  assert.equal(maxAlphaInBox(alpha, placement, { x: 0, y: 0, width: 50, height: 50 }), 0);
});

test('the committed okra artwork is exactly what extract-okra produces from the reference', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'okra-'));
  try {
    const { output } = await extractOkra({ output: join(dir, 'okra.png') });
    const [fresh, committed] = await Promise.all([output, join(root, 'assets/okra-plant.png')]
      .map((p) => sharp(p).raw().toBuffer({ resolveWithObject: true })));
    assert.deepEqual(fresh.info, committed.info);
    assert.ok(fresh.data.equals(committed.data), 'rerun npm run extract:okra and commit assets/okra-plant.png');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
