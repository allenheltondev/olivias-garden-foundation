import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';
import {
  BLEED,
  CMYK,
  CMYK_PROFILE,
  COLORS,
  GOTPRINT_CROP,
  GOTPRINT_DPI,
  GOTPRINT_MEDIA,
  GOTPRINT_SAFE_BOX,
  GOTPRINT_SAFE_BOX_TEMPLATE,
  GOTPRINT_TRIM_BOX,
  MAX_TOTAL_INK,
  MEDIA,
  PRINT_COLORS,
  SAFE_BOX,
} from '../card.config.mjs';
import { insideBox } from '../scripts/lib/checks.mjs';
import {
  cmykTable,
  convertContentStream,
  flattenOnto,
  formatCmyk,
  nonCmykOperators,
  rgbToHex,
  totalInk,
} from '../scripts/lib/cmyk.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('GotPrint geometry: 3.7 x 2.2 in artwork, 0.1 in bleed, 3.3 x 1.8 in safe area, 1295 x 770 px at 350 DPI', () => {
  const inch = (pt) => pt / 72;
  assert.deepEqual([inch(GOTPRINT_MEDIA.width), inch(GOTPRINT_MEDIA.height)].map((v) => +v.toFixed(6)), [3.7, 2.2]);
  assert.deepEqual(GOTPRINT_TRIM_BOX, { x: 7.2, y: 7.2, width: 252, height: 144 });
  assert.deepEqual([inch(GOTPRINT_SAFE_BOX.width), inch(GOTPRINT_SAFE_BOX.height)].map((v) => +v.toFixed(6)), [3.3, 1.8]);
  assert.equal(GOTPRINT_SAFE_BOX.x, 14.4, 'safe line 0.2 in from the artwork edge');
  assert.equal(GOTPRINT_DPI, 350);
  assert.deepEqual([inch(GOTPRINT_MEDIA.width), inch(GOTPRINT_MEDIA.height)].map((v) => Math.round(v * GOTPRINT_DPI)), [1295, 770]);
  // The GotPrint artwork is the template canvas with 0.025 in trimmed evenly from each side.
  assert.ok(Math.abs(GOTPRINT_CROP.x - (BLEED - 7.2)) < 1e-9);
  assert.ok(Math.abs(GOTPRINT_CROP.x * 2 + GOTPRINT_CROP.width - MEDIA.width) < 1e-9);
  assert.ok(Math.abs(GOTPRINT_CROP.y * 2 + GOTPRINT_CROP.height - MEDIA.height) < 1e-9);
  // The existing 0.125 in safe area sits inside GotPrint's, so a layout that passes one passes both.
  assert.ok(insideBox(SAFE_BOX, GOTPRINT_SAFE_BOX_TEMPLATE));
});

test('every colour printed on the card has a CMYK build', () => {
  const table = cmykTable();
  for (const side of ['front', 'back']) {
    for (const [, hex] of read(`../templates/${side}.svg`).matchAll(/(?:fill|stroke)="(#[0-9a-f]{6})"/gi)) {
      assert.ok(table.has(hex.toLowerCase()), `${side}: ${hex}`);
    }
  }
  const logo = read('../../../apps/web/public/images/icons/logo.svg');
  for (const [, hex] of logo.matchAll(/(?:fill|stroke)[:=]"?(#[0-9a-f]{6})/gi)) {
    assert.ok(table.has(hex.toLowerCase()), `logo: ${hex}`);
  }
  assert.deepEqual(Object.keys(CMYK).sort(), Object.keys({ ...COLORS, ...PRINT_COLORS }).sort());
});

test('CMYK builds are the profile conversion rounded to whole percent, except 100% K for the QR code', async () => {
  for (const [name, hex] of Object.entries({ ...COLORS, ...PRINT_COLORS })) {
    const total = totalInk(CMYK[name]);
    assert.ok(total <= MAX_TOTAL_INK, `${name}: ${total}% total ink`);
    if (name === 'black') {
      assert.deepEqual(CMYK.black, [0, 0, 0, 100]);
      continue;
    }
    const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: hex } })
      .withIccProfile(CMYK_PROFILE).toColourspace('cmyk').raw().toBuffer();
    const fromProfile = [...pixel].map((v) => v / 2.55);
    CMYK[name].forEach((v, i) => assert.ok(Math.abs(v - fromProfile[i]) <= 1, `${name}: ${CMYK[name]} vs ${fromProfile.map((p) => p.toFixed(1))}`));
  }
});

test('content streams: RGB colour operators become the CMYK builds, unknown colours are reported', () => {
  const table = cmykTable();
  assert.equal(rgbToHex(0.9686, 0.949, 0.9059), '#f7f2e7');
  assert.equal(formatCmyk([0, 2, 5, 5]), '0 .02 .05 .05');
  assert.equal(formatCmyk([0, 0, 0, 100]), '0 0 0 1');
  const input = 'q\n.9686 .949 .9059 RG .9686 .949 .9059 rg\n0 0 270 162 re\nf\n0 0 0 rg\n/G3 gs\n.1 .2 .3 rg\nBT <0049> Tj ET\nQ';
  const { text, used, unknown } = convertContentStream(input, table);
  assert.equal(text, 'q\n0 .02 .05 .05 K 0 .02 .05 .05 k\n0 0 270 162 re\nf\n0 0 0 1 k\n/G3 gs\n.1 .2 .3 rg\nBT <0049> Tj ET\nQ');
  assert.deepEqual(used, ['#000000', '#f7f2e7']);
  assert.deepEqual(unknown, ['#1a334d']);
  assert.deepEqual(nonCmykOperators(text), ['rg']);
  assert.deepEqual(nonCmykOperators('0 0 0 1 k /G3 gs <0067> Tj /CS0 cs'), ['cs']);
});

test('images are flattened onto the background in CMYK', () => {
  const pixels = Buffer.from([255, 0, 0, 0, 0, 0, 0, 255, 100, 100, 100, 100]);
  const alpha = Buffer.from([255, 0, 128]);
  const flat = flattenOnto(pixels, alpha, [0, 20, 40, 100]);
  assert.deepEqual([...flat.subarray(0, 4)], [255, 0, 0, 0]);
  assert.deepEqual([...flat.subarray(4, 8)], [0, 51, 102, 255]);
  assert.deepEqual([...flat.subarray(8, 12)], [50, 76, 101, 177]);
});
