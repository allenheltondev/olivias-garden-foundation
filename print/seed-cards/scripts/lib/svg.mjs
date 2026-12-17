// Turns an editable template (relative asset and font references, empty QR
// placeholder) into a portable, self-contained SVG.

import { readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { qrSvgElements } from './qr.mjs';

const MIME = { '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff' };

function dataUri(path) {
  const mime = MIME[extname(path)];
  if (!mime) throw new Error(`No MIME type for ${path}`);
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`;
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? match[1] : undefined;
}

/**
 * Replaces an <image> that points at an SVG with that SVG's own content in a
 * nested <svg>, so the artwork stays vector in every export (an SVG drawn
 * through <image> may be rasterised by renderers).
 */
function inlineSvgImage(tag, path) {
  const source = readFileSync(path, 'utf8').replace(/<\?xml[^>]*\?>/, '').trim();
  const open = source.match(/<svg\b[^>]*>/);
  if (!open) throw new Error(`${path} is not an SVG`);
  const viewBox = attr(open[0], 'viewBox');
  const body = source.slice(open.index + open[0].length, source.lastIndexOf('</svg>'));
  const id = attr(tag, 'id');
  return `<svg${id ? ` id="${id}"` : ''} x="${attr(tag, 'x')}" y="${attr(tag, 'y')}" width="${attr(tag, 'width')}" height="${attr(tag, 'height')}" viewBox="${viewBox}" preserveAspectRatio="xMidYMid meet">${body}</svg>`;
}

/**
 * @param {string} templatePath absolute path of a template in templates/
 * @param {{ qr?: { matrix: object } }} options
 * @returns {string} the self-contained SVG document
 */
export function buildCardSvg(templatePath, { qr } = {}) {
  const dir = dirname(templatePath);
  let svg = readFileSync(templatePath, 'utf8');

  svg = svg.replace(/url\("([^"]+\.woff2?)"\)/g, (_, rel) => `url("${dataUri(resolve(dir, rel))}")`);
  svg = svg.replace(/<image\b[^>]*\/>/g, (tag) => {
    const href = attr(tag, 'href');
    if (!href || href.startsWith('data:')) return tag;
    const path = resolve(dir, href);
    if (extname(path) === '.svg') return inlineSvgImage(tag, path);
    return tag.replace(`href="${href}"`, `href="${dataUri(path)}"`);
  });

  svg = svg.replace(/(<g id="qr-code"[^>]*>)([\s\S]*?)(<\/g>)/, (_, open, inner, close) => {
    if (!qr) throw new Error(`${templatePath} has a QR placeholder but no QR matrix was given`);
    const x = Number(attr(open, 'data-x'));
    const y = Number(attr(open, 'data-y'));
    const size = Number(attr(open, 'data-size'));
    const radius = Number(attr(inner.match(/<rect\b[^>]*>/)?.[0] ?? '', 'rx') ?? 0);
    return `${open}\n    ${qrSvgElements(qr.matrix, { x, y, size, radius })}\n  ${close}`;
  });

  return svg;
}

/** The same card cropped to its trim box (no bleed): for trim-size PNGs and previews. */
export function trimView(svg, trimBox, widthIn, heightIn) {
  return svg
    .replace(/viewBox="0 0 [\d.]+ [\d.]+"/, `viewBox="${trimBox.x} ${trimBox.y} ${trimBox.width} ${trimBox.height}"`)
    .replace(/width="[\d.]+in"/, `width="${widthIn}in"`)
    .replace(/height="[\d.]+in"/, `height="${heightIn}in"`);
}
