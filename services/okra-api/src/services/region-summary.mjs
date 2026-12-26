// Gardens per region for GET /okra/stats (by_region).
//
// Privacy: a US state is looked up from the same fuzzed coordinates the public
// map already shows for that pin, so the totals can't reveal anything beyond
// the grower's privacy setting. Everywhere else the region is the country.

import whichPolygon from 'which-polygon';
import { feature } from 'topojson-client';
import topology from 'us-atlas/states-10m.json';
import { fuzzCoordinates } from './privacy-fuzzing.mjs';

// Matches the country name stored on submissions (world-atlas).
const UNITED_STATES = 'United States of America';

let query = null;

try {
  query = whichPolygon(feature(topology, topology.objects.states));
} catch (err) {
  console.error('Failed to load US state boundaries dataset:', err.message);
}

function regionFor(row) {
  if (row.country !== UNITED_STATES || !query) {
    return row.country;
  }
  const { lat, lng } = fuzzCoordinates(row.id, row.display_lat, row.display_lng, row.privacy_mode);
  return query([lng, lat])?.name ?? row.country;
}

/**
 * @param {Array<{ id: string, display_lat: number, display_lng: number, privacy_mode: string, country: string | null }>} rows
 *   Approved submissions.
 * @returns {Array<{ region: string, country: string, count: number }>} Sorted by
 *   count descending, then region. Submissions without a country are left out.
 */
export function summarizeByRegion(rows) {
  const totals = new Map();
  for (const row of rows) {
    if (!row.country) continue;
    const region = regionFor(row);
    const key = JSON.stringify([region, row.country]);
    const total = totals.get(key) ?? { region, country: row.country, count: 0 };
    total.count += 1;
    totals.set(key, total);
  }
  return [...totals.values()].sort(
    (left, right) => right.count - left.count || left.region.localeCompare(right.region, 'en'),
  );
}
