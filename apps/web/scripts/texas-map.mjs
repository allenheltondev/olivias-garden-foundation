// Simplified Texas outline and approximate spring planting regions.
// Region numbers follow Aggie Horticulture, not USDA hardiness zones.
export function plantingMap({ regions }) {
  const labels = [
    [15, 94, 'M175 102 H228', 228, 102],
    [16, 203, 'M164 211 H244', 244, 211],
    [359, 66, 'M424 109 V181 H436 V238', 436, 238],
    [450, 426, 'M446 431 H424 L382 413', 382, 413],
    [70, 488, 'M255 496 H392', 392, 496],
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 622 568" width="622" height="568">
  <title>Texas spring planting dates for bush snap beans</title>
  <defs>
    <path id="texas" d="M200 65 H307 V151 L322 163 332 161 342 174 359 175 365 182 377 178 392 188 404 184 417 191 426 184 443 189 466 178 478 182 485 178 506 190 524 192 526 249 545 282 541 310 545 323 539 350 518 359 505 369 490 362 493 374 466 390 452 394 455 401 429 422 421 430 405 430 418 440 Q404 476 427 516 L416 525 399 516 380 511 367 503 349 501 339 481 338 456 317 436 292 396 286 380 258 357 235 352 216 359 194 390 168 378 143 361 136 331 115 305 80 279 69 261 H200 Z"/>
    <clipPath id="border"><use href="#texas"/></clipPath>
  </defs>
  <rect width="622" height="568" fill="#fffdf8" rx="16"/>
  <g font-family="Trebuchet MS, sans-serif" fill="#4f3825">
    <text x="311" y="37" text-anchor="middle" font-size="27" font-weight="bold">Texas • Spring bush beans</text>
    <g clip-path="url(#border)" stroke="#fffdf8" stroke-width="3">
      <rect y="50" width="600" height="500" fill="#92b9a3"/>
      <path fill="#789ab8" d="M190 50 H315 V124 Q293 150 263 154 T219 203 L199 249 H186Z"/>
      <path fill="#cfda88" d="M235 370 Q265 323 320 343 T396 288 Q395 280 359 278 T365 215 Q380 183 450 204 T506 288 Q511 342 554 365 L531 399 305 453Z"/>
      <path fill="#efba54" d="M273 384 Q350 404 403 385 T525 379 L439 540 H305Z"/>
      <path fill="#dc8560" d="M338 491 Q381 451 429 443 L453 540 H340Z"/>
    </g>
    <use href="#texas" stroke="#344934" fill="none" stroke-width="2.6" stroke-linejoin="round"/>
    ${regions.map(([region, beans], i) => {
      const [x,y,line,cx,cy] = labels[i];
      return `<path d="${line}" stroke="#344934" stroke-width="2" fill="none"/>
      <circle cx="${cx}" cy="${cy}" r="13" fill="#263f30"/>
      <text x="${cx}" y="${cy+6}" text-anchor="middle" font-size="16" font-weight="bold" fill="white">${i+1}</text>
      <text x="${x}" y="${y}" font-size="20" font-weight="bold">${region.replaceAll("&", "&amp;")}</text>
      <text x="${x}" y="${y+28}" font-size="22" fill="#231b16">${beans}</text>`;
    }).join('\n    ')}
    <text x="311" y="551" text-anchor="middle" font-size="17">Approximate windows • Check local frost risk first</text>
  </g>
</svg>\n`;
}
