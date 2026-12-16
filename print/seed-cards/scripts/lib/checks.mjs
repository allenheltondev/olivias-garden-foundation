// Pure layout and colour checks used by the generator (and unit tested).
// Boxes are { x, y, width, height } in template points.

/** True when `inner` lies entirely inside `outer` (with a small tolerance). */
export function insideBox(inner, outer, tolerance = 0.01) {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

/** True when the two boxes share any area. */
export function boxesOverlap(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Every pair of named boxes that overlap: [[nameA, nameB], ...]. */
export function overlappingPairs(named) {
  const pairs = [];
  for (let i = 0; i < named.length; i += 1) {
    for (let j = i + 1; j < named.length; j += 1) {
      if (boxesOverlap(named[i].box, named[j].box)) pairs.push([named[i].name, named[j].name]);
    }
  }
  return pairs;
}

export function expandBox(box, by) {
  return { x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by };
}

/**
 * Largest alpha (0-255) of a placed RGBA image inside `box`.
 * @param {{ data: Buffer, width: number, height: number }} alpha raw single-channel alpha
 * @param {{ x: number, y: number, width: number, height: number }} placement where the image sits, in points
 */
export function maxAlphaInBox(alpha, placement, box) {
  const sx = alpha.width / placement.width;
  const sy = alpha.height / placement.height;
  const x0 = Math.max(0, Math.floor((box.x - placement.x) * sx));
  const y0 = Math.max(0, Math.floor((box.y - placement.y) * sy));
  const x1 = Math.min(alpha.width, Math.ceil((box.x + box.width - placement.x) * sx));
  const y1 = Math.min(alpha.height, Math.ceil((box.y + box.height - placement.y) * sy));
  let max = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const value = alpha.data[y * alpha.width + x];
      if (value > max) max = value;
    }
  }
  return max;
}

function channel(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex) {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrastRatio(a, b) {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Collapses whitespace so copy split across tspans compares with the approved string. */
export function normalizeCopy(text) {
  return text.replace(/\s+/g, ' ').trim();
}
