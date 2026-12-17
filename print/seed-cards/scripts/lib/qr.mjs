// Standard QR code for the donation URL: black modules on white, four-module
// quiet zone, no logo or overlay. Vector output so it stays sharp in the PDF.

import QRCode from 'qrcode';
import { QR_ERROR_CORRECTION, QR_QUIET_ZONE_MODULES } from '../../card.config.mjs';

/** The module matrix for `text`: { size, dark(row, col) }. */
export function qrMatrix(text, errorCorrectionLevel = QR_ERROR_CORRECTION) {
  const { modules, version } = QRCode.create(text, { errorCorrectionLevel });
  return {
    version,
    size: modules.size,
    dark: (row, col) => Boolean(modules.get(row, col)),
  };
}

const round = (value) => Number(value.toFixed(4));

/**
 * SVG elements for the code at (x, y), `size` wide including the quiet zone:
 * a white square (optionally with corner radius `radius`, which must stay well
 * inside the quiet zone) and one path of black module runs.
 */
export function qrSvgElements(matrix, { x, y, size, radius = 0, quietZone = QR_QUIET_ZONE_MODULES }) {
  const modules = matrix.size + 2 * quietZone;
  const module = size / modules;
  const runs = [];
  for (let row = 0; row < matrix.size; row += 1) {
    let col = 0;
    while (col < matrix.size) {
      if (!matrix.dark(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < matrix.size && matrix.dark(row, col)) col += 1;
      const left = round(x + (start + quietZone) * module);
      const top = round(y + (row + quietZone) * module);
      runs.push(`M${left} ${top}h${round((col - start) * module)}v${round(module)}h${round(-(col - start) * module)}z`);
    }
  }
  return [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(size)}" height="${round(size)}"${radius ? ` rx="${radius}"` : ''} fill="#ffffff"/>`,
    // crispEdges keeps neighbouring module runs from showing hairline seams when rasterised.
    `<path fill="#000000" shape-rendering="crispEdges" d="${runs.join('')}"/>`,
  ].join('\n    ');
}

/** A standalone square SVG of the code, `size` points wide. */
export function qrSvgDocument(matrix, size = 72) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}pt" height="${size}pt" viewBox="0 0 ${size} ${size}">
    ${qrSvgElements(matrix, { x: 0, y: 0, size })}
</svg>
`;
}

/** Module width in millimetres when the code is `size` points wide. */
export function moduleSizeMm(matrix, size, quietZone = QR_QUIET_ZONE_MODULES) {
  return (size / (matrix.size + 2 * quietZone)) * (25.4 / 72);
}
