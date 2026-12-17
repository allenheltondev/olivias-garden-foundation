import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import jsQR from 'jsqr';
import sharp from 'sharp';
import {
  BLEED,
  CONTRAST_PAIRS,
  DONATION_URL,
  MEDIA,
  QR_QUIET_ZONE_MODULES,
  SAFE_BOX,
  TRIM,
  TRIM_BOX,
} from '../card.config.mjs';
import { contrastRatio } from '../scripts/lib/checks.mjs';
import { moduleSizeMm, qrMatrix, qrSvgDocument, qrSvgElements } from '../scripts/lib/qr.mjs';

async function decode(svg) {
  const { data, info } = await sharp(Buffer.from(svg), { density: 600 })
    .flatten({ background: '#ffffff' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height)?.data;
}

test('the standalone QR code decodes to the donation URL', async () => {
  assert.equal(await decode(qrSvgDocument(qrMatrix(DONATION_URL))), DONATION_URL);
});

test('the QR code is plain black on white with a four-module quiet zone', () => {
  const matrix = qrMatrix(DONATION_URL);
  const svg = qrSvgElements(matrix, { x: 0, y: 0, size: 98 });
  const fills = [...svg.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(fills, ['#ffffff', '#000000']);
  const module = 98 / (matrix.size + 2 * QR_QUIET_ZONE_MODULES);
  const coords = [...svg.matchAll(/M([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const min = Math.min(...coords.flat());
  assert.ok(Math.abs(min - 4 * module) < 1e-3, `first module at ${min}, expected ${4 * module}`);
  assert.equal(QR_QUIET_ZONE_MODULES, 4);
});

test('module size is reported in millimetres', () => {
  const matrix = qrMatrix(DONATION_URL);
  const size = (matrix.size + 8) * 72 / 25.4; // 1 mm modules
  assert.ok(Math.abs(moduleSizeMm(matrix, size) - 1) < 1e-9);
});

test('the donation URL is the foundation donate page with the seed card campaign tags', () => {
  const url = new URL(DONATION_URL);
  assert.equal(url.origin, 'https://oliviasgarden.org');
  assert.equal(url.pathname, '/donate');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    utm_source: 'seed_card',
    utm_medium: 'print',
    utm_campaign: 'free_seeds',
  });
  const routes = readFileSync(new URL('../../../apps/web/src/site/routes.ts', import.meta.url), 'utf8');
  assert.match(routes, /path: '\/donate'/, 'the site still has a /donate route');
  const visitSource = readFileSync(new URL('../../../apps/web/src/observability/visit-source.ts', import.meta.url), 'utf8');
  for (const param of url.searchParams.keys()) {
    assert.ok(visitSource.includes(`'${param}'`), `the site captures ${param}`);
  }
});

test('trim, bleed and safe-area geometry is 3.5 x 2 in with 0.125 in bleed and inset', () => {
  assert.deepEqual(TRIM, { width: 3.5 * 72, height: 2 * 72 });
  assert.equal(BLEED, 0.125 * 72);
  assert.deepEqual(MEDIA, { width: 3.75 * 72, height: 2.25 * 72 });
  assert.deepEqual(TRIM_BOX, { x: 9, y: 9, width: 252, height: 144 });
  assert.deepEqual(SAFE_BOX, { x: 18, y: 18, width: 234, height: 126 });
});

test('contrast ratios use the WCAG formula and every text pairing passes', () => {
  assert.equal(contrastRatio('#000000', '#ffffff').toFixed(2), '21.00');
  for (const pair of CONTRAST_PAIRS) {
    assert.ok(contrastRatio(pair.fg, pair.bg) >= pair.min, `${pair.name}: ${contrastRatio(pair.fg, pair.bg)}`);
  }
});
