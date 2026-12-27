import type { PublicPartnerType } from '../../site/partners';

/**
 * Symbols are drawn on a 24 x 24 grid in white. Every partner has the same map
 * pin, square where garden and seed pins are round, so nothing depends on
 * telling colors apart. The pin's details show the symbol for the partner's type.
 */
// Two people side by side
const PARTNER_GLYPH =
  '<g fill="#fff" stroke="none"><circle cx="7.5" cy="7.5" r="3.75"/><circle cx="16.5" cy="7.5" r="3.75"/><path d="M1 20v-2c0-3 2.5-5 5.5-5h2c1 0 1.7.2 2.5.6V20ZM13 20v-6.4c.8-.4 1.5-.6 2.5-.6h2c3 0 5.5 2 5.5 5v2Z"/></g>';

const GLYPHS: Record<PublicPartnerType, string> = {
  // Sprout
  satellite_grower:
    '<path d="M12 21v-9"/><path d="M12 13C12 8 8.5 5.5 4 5.5 4 10.5 7 13 12 13Z" fill="#fff"/><path d="M12 11c0-4 3-6.5 8-6.5 0 4.5-3 6.5-8 6.5Z" fill="#fff"/>',
  // Picket fence
  community_garden:
    '<path d="M4 20V8l2-3 2 3v12ZM10 20V8l2-3 2 3v12ZM16 20V8l2-3 2 3v12Z" fill="#fff" stroke="none"/><path d="M2.5 11.5h19M2.5 16.5h19"/>',
  // Graduation cap
  school:
    '<path d="M12 4 1.5 9.5 12 15l10.5-5.5Z" fill="#fff"/><path d="M6 13v4c2 2.5 10 2.5 12 0v-4M21.5 10v6"/>',
  // Bowl with steam
  food_pantry:
    '<path d="M3 12h18c0 5-3.5 8-9 8s-9-3-9-8Z" fill="#fff"/><path d="M8.5 9c-1.5-2 1.5-3 0-5M13.5 9c-1.5-2 1.5-3 0-5"/>',
  // Paw
  animal_sanctuary:
    '<g fill="#fff" stroke="none"><ellipse cx="5" cy="11" rx="2.2" ry="2.8"/><ellipse cx="9.5" cy="6.5" rx="2.2" ry="3"/><ellipse cx="14.5" cy="6.5" rx="2.2" ry="3"/><ellipse cx="19" cy="11" rx="2.2" ry="2.8"/><path d="M12 11.5c-3 0-6 4-6 6.5 0 3 3.5 2 6 2s6 1 6-2c0-2.5-3-6.5-6-6.5Z"/></g>',
  // Seeds held in a hand
  seed_donor:
    '<g fill="#fff" stroke="none"><ellipse cx="8" cy="8" rx="2" ry="3"/><ellipse cx="13" cy="5.5" rx="2" ry="3"/><ellipse cx="17" cy="9.5" rx="2" ry="3"/></g><path d="M3 15c3 5.5 15 5.5 18 0"/>',
  // Heart
  nonprofit:
    '<path d="M12 20C5 15 3 12 3 8.7 3 4 9.5 3 12 7.5 14.5 3 21 4 21 8.7 21 12 19 15 12 20Z" fill="#fff"/>',
};

const glyph = (shapes: string) =>
  `<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>`;

/** A map pin: a square sign on a point. */
export function partnerPinSvg(active: boolean): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="40" viewBox="0 0 32 40" aria-hidden="true">
  <path d="M5 1h22a4 4 0 0 1 4 4v22a4 4 0 0 1-4 4h-6l-5 8-5-8H5a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4Z" fill="${active ? '#8a5f10' : '#2f5d7c'}" stroke="#fff" stroke-width="1.5"/>
  <g transform="translate(6 6) scale(.8333)">${glyph(PARTNER_GLYPH)}</g>
</svg>`;
}

/** The same sign without its point: the shared symbol for the map key, or a type's own for its details. */
export function partnerBadgeSvg(type?: PublicPartnerType): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="5" fill="#2f5d7c"/><g transform="translate(5 5) scale(.9167)">${glyph(type ? GLYPHS[type] : PARTNER_GLYPH)}</g></svg>`;
}
