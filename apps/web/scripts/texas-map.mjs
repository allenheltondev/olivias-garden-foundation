// The numbered areas are approximate visual groupings, not USDA zones.
// Each leader ends at the example city used for that row of the guide.
export function plantingMap({ regions }) {
  const points = {
    Amarillo: [15, 94, 'M146 100 H250 V124', 250, 124],
    'El Paso': [14, 334, 'M75 314 V270 H84', 84, 270],
    Lubbock: [15, 183, 'M143 189 H249', 249, 189],
    Rockwall: [333, 85, 'M390 121 V205 L421 226', 421, 226],
    Athens: [502, 106, 'M554 142 V219 L458 256', 458, 256],
    Austin: [125, 446, 'M245 450 L262 382 382 339', 382, 339],
    Houston: [502, 417, 'M553 395 L474 348', 474, 348],
    McAllen: [202, 512, 'M333 514 L386 505', 386, 505],
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 650 600" width="650" height="600">
  <title>Texas • Approximate spring sowing starts for bush snap beans</title>
  <defs>
    <path id="texas" d="M200 65 H307 V151 L322 163 332 161 342 174 359 175 365 182 377 178 392 188 404 184 417 191 426 184 443 189 466 178 478 182 485 178 506 190 524 192 526 249 545 282 541 310 545 323 539 350 518 359 505 369 490 362 493 374 466 390 452 394 455 401 429 422 421 430 405 430 418 440 Q404 476 427 516 L416 525 399 516 380 511 367 503 349 501 339 481 338 456 317 436 292 396 286 380 258 357 235 352 216 359 194 390 168 378 143 361 136 331 115 305 80 279 69 261 H200 Z"/>
    <clipPath id="border"><use href="#texas"/></clipPath>
  </defs>
  <rect width="650" height="600" fill="#fffdf8" rx="16"/>
  <g font-family="Trebuchet MS, sans-serif" fill="#4f3825">
    <text x="325" y="37" text-anchor="middle" font-size="27" font-weight="bold">Texas • When to start bush beans</text>
    <g clip-path="url(#border)" stroke="#fffdf8" stroke-width="3">
      <rect width="650" height="600" fill="#9cc5a8"/>
      <path fill="#85aacc" d="M180 50 H318 V157 H180Z"/>
      <path fill="#daa57e" d="M50 250 H200 Q205 310 256 366 L195 410 H50Z"/>
      <path fill="#c8d881" d="M309 140 L314 239 391 268 449 248 468 170Z"/>
      <path fill="#62a899" d="M460 165 Q432 230 427 265 L455 322 557 302 V170Z"/>
      <path fill="#f4cd75" d="M314 239 L390 265 430 252 460 326 410 382 349 399 283 358Z"/>
      <path fill="#cb99b1" d="M417 315 L559 297 542 415 424 460 392 418Z"/>
      <path fill="#e99074" d="M264 350 Q316 377 405 370 L422 477 441 545 H277Z"/>
    </g>
    <use href="#texas" stroke="#344934" stroke-width="2.5" stroke-linejoin="round" fill="none"/>
    ${regions.map(({ city, beans }, i) => {
      const [x,y,line,cx,cy] = points[city];
      return `<path d="${line}" stroke="#263f30" stroke-width="2" fill="none"/>
      <circle cx="${cx}" cy="${cy}" r="16" fill="#263f30" stroke="white" stroke-width="2"/>
      <text x="${cx}" y="${cy+7}" text-anchor="middle" font-size="20" font-weight="bold" fill="white">${i+1}</text>
      <text x="${x}" y="${y}" font-size="24" font-weight="bold">${city}</text>
      <text x="${x}" y="${y+27}" font-size="23" fill="#231b16">${beans}</text>`;
    }).join('\n    ')}
    <text x="325" y="579" text-anchor="middle" font-size="20">Approximate starts • Wait until frost danger passes</text>
  </g>
</svg>\n`;
}
