import { fuzzCoordinates } from './privacy-fuzzing.mjs';
import { resolveUsState } from './reverse-geocoder.mjs';

// The country name world-atlas gives, as stored on submissions.
const UNITED_STATES = 'United States of America';

/**
 * Count approved submissions by region: the US state where one applies,
 * otherwise the country. Public aggregate, so nothing but names and totals.
 *
 * The state is looked up from the same fuzzed point the public map shows, never
 * the stored one, so this can't narrow down a location beyond the grower's
 * privacy setting (including near a state line).
 */
export function buildRegionBreakdown(rows) {
  const totals = new Map();
  for (const row of rows) {
    let state = null;
    if (!row.country || row.country === UNITED_STATES) {
      const pin = fuzzCoordinates(row.id, row.display_lat, row.display_lng, row.privacy_mode);
      state = resolveUsState(pin.lat, pin.lng);
    }
    const country = row.country || (state ? UNITED_STATES : null);
    if (!country) continue;

    const region = state ?? country;
    const key = JSON.stringify([region, country]);
    const total = totals.get(key) ?? { region, country, count: 0 };
    total.count += 1;
    totals.set(key, total);
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || a.region.localeCompare(b.region, 'en'));
}
