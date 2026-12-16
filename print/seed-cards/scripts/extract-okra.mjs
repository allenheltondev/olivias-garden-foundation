// Extracts the standalone okra plant illustration from the approved reference
// mockup (assets/reference/olivias-garden-corrected-mockup.png) into
// assets/okra-plant.png: a transparent PNG the card templates place on the
// front, so the artwork can be reused or replaced without touching the card.
//
//   npm run extract:okra --workspace @olivias/print-seed-cards
//
// Steps, all deterministic:
//   1. Crop the plant from inside the front card of the mockup (clear of the
//      card's drop shadow and rounded corners).
//   2. Upscale 2x with Lanczos so the art keeps smooth edges at print size.
//   3. Key out the cream card background: alpha follows each pixel's distance
//      from the local background colour, and colour is un-mixed from the
//      background so pale petals keep their colour without a cream halo.
//   4. Blank the mockup's headline and wordmark fragments that sit inside the
//      crop, and the card's rounded corners.
//   5. Fill holes: pale petal areas that the key made see-through but that
//      the background cannot reach from outside the plant become opaque, so
//      the blossom stays solid on any background.
//
// Only rerun this when the reference changes; commit the resulting PNG.

import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = new URL('..', import.meta.url);
const SOURCE = fileURLToPath(new URL('assets/reference/olivias-garden-corrected-mockup.png', root));
const OUTPUT = fileURLToPath(new URL('assets/okra-plant.png', root));

/** Crop of the plant in mockup pixels: inside the front card, right of the copy. */
export const CROP = { left: 880, top: 14, width: 461, height: 476 };
const SCALE = 2;
/** Mockup card background, sampled at the top and bottom of the crop (it has a faint gradient). */
const BG_TOP = [252, 246, 233];
const BG_BOTTOM = [251, 243, 228];
/** Channel distance from the background below which a pixel is background, and above which it is opaque art. */
const KEY_LOW = 7;
const KEY_HIGH = 30;
/** Mockup copy that falls inside the crop, as crop-pixel rectangles to blank. */
const COPY_FRAGMENTS = [
  { x0: 0, y0: 0, x1: 100, y1: 142 }, // "...den" and the gold rule under FOUNDATION
  { x0: 0, y0: 170, x1: 150, y1: 245 }, // "...with us."
  { x0: 0, y0: 265, x1: 42, y1: 350 }, // "...y" / "...ty,"
];
/** The mockup card's corner radius in mockup pixels (top-right and bottom-right corners are inside the crop). */
const CORNER_RADIUS = 22;

function smoothstep(edge0, edge1, value) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function insideCopyFragment(x, y) {
  return COPY_FRAGMENTS.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);
}

function outsideRoundedCorner(x, y) {
  const right = CROP.width - CORNER_RADIUS;
  if (x < right) return false;
  const dx = x - right;
  if (y < CORNER_RADIUS) return Math.hypot(dx, CORNER_RADIUS - y) > CORNER_RADIUS;
  const bottom = CROP.height - CORNER_RADIUS;
  if (y > bottom) return Math.hypot(dx, y - bottom) > CORNER_RADIUS;
  return false;
}

/** Alpha below this counts as background when looking for enclosed holes. */
const HOLE_ALPHA = 200;
/**
 * Mean background distance that separates a see-through patch of petal (about
 * 20: pale yellow) from a pocket of real background enclosed by leaves and
 * stems (about 7).
 */
const PETAL_DISTANCE = 14;

/**
 * Flood-fills the background from all four edges of the crop. Each see-through
 * patch the flood cannot reach is either a pocket of background enclosed by the
 * plant (left transparent) or a pale part of a petal (made opaque with its
 * original colour), told apart by how far its colour is from the background.
 */
function fillEnclosedHoles(out, rgb, distance, width, height) {
  const size = width * height;
  const open = (p) => out[p * 4 + 3] < HOLE_ALPHA;
  const visited = new Uint8Array(size);
  const neighbours = (p, visit) => {
    const x = p % width;
    if (x > 0) visit(p - 1);
    if (x < width - 1) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p < size - width) visit(p + width);
  };
  const flood = (seeds) => {
    const stack = [];
    const region = [];
    const visit = (p) => {
      if (visited[p] || !open(p)) return;
      visited[p] = 1;
      stack.push(p);
    };
    seeds.forEach(visit);
    while (stack.length) {
      const p = stack.pop();
      region.push(p);
      neighbours(p, visit);
    }
    return region;
  };

  const edges = [];
  for (let x = 0; x < width; x += 1) edges.push(x, size - width + x);
  for (let y = 0; y < height; y += 1) edges.push(y * width, y * width + width - 1);
  flood(edges);

  for (let p = 0; p < size; p += 1) {
    if (visited[p] || !open(p)) continue;
    const region = flood([p]);
    const mean = region.reduce((sum, q) => sum + distance[q], 0) / region.length;
    if (mean < PETAL_DISTANCE) continue;
    for (const q of region) {
      out[q * 4] = rgb[q * 3];
      out[q * 4 + 1] = rgb[q * 3 + 1];
      out[q * 4 + 2] = rgb[q * 3 + 2];
      out[q * 4 + 3] = 255;
    }
  }
}

export async function extractOkra({ source = SOURCE, output = OUTPUT } = {}) {
  const width = CROP.width * SCALE;
  const height = CROP.height * SCALE;
  const { data } = await sharp(source)
    .removeAlpha()
    .extract(CROP)
    .resize(width, height, { kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const out = Buffer.alloc(width * height * 4);
  const distances = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const t = y / (height - 1);
    const bg = BG_TOP.map((top, i) => top + (BG_BOTTOM[i] - top) * t);
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const o = (y * width + x) * 4;
      const cropX = x / SCALE;
      const cropY = y / SCALE;
      if (insideCopyFragment(cropX, cropY) || outsideRoundedCorner(cropX, cropY)) continue;

      const px = [data[i], data[i + 1], data[i + 2]];
      const distance = Math.max(...px.map((v, c) => Math.abs(v - bg[c])));
      distances[y * width + x] = distance;
      const alpha = smoothstep(KEY_LOW, KEY_HIGH, distance);
      if (alpha <= 0) continue;
      for (let c = 0; c < 3; c += 1) {
        // Un-mix the background: observed = a * art + (1 - a) * bg.
        const art = (px[c] - (1 - alpha) * bg[c]) / alpha;
        out[o + c] = Math.round(Math.min(255, Math.max(0, art)));
      }
      out[o + 3] = Math.round(alpha * 255);
    }
  }

  fillEnclosedHoles(out, data, distances, width, height);

  await sharp(out, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(output);
  return { output, width, height };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { output, width, height } = await extractOkra();
  console.log(`Wrote ${output} (${width}x${height})`);
}
