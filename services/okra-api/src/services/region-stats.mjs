// Public "where okra is growing" counts for GET /okra/stats (by_region).
//
// Privacy: rows carry only a state (United States) or country name and a
// count. States are looked up from the same fuzzed coordinates GET /okra
// already publishes, never the stored ones, so the aggregate can't say more
// about a grower than their public pin does.

import whichPolygon from 'which-polygon';
import { feature } from 'topojson-client';
import topology from 'us-atlas/states-10m.json';
import { fuzzCoordinates } from './privacy-fuzzing.mjs';

// The name resolveCountry() stores for US submissions (world-atlas).
const UNITED_STATES = 'United States of America';

const queryState = whichPolygon(feature(topology, topology.objects.states));

export function resolveUsState(lat, lng) {
  return queryState([lng, lat])?.name ?? null;
}

/**
 * Count approved, mappable submissions by region. US pins count toward their
 * state (or the country when the public pin falls outside every state);
 * everything else counts toward its country. Rows without a country are left out.
 *
 * @param {{ id: string, display_lat: number, display_lng: number, privacy_mode: string, country: string | null }[]} rows
 * @returns {{ region: string, country: string, count: number }[]} largest first
 */
export function countByRegion(rows) {
  const counts = new Map();

  for (const row of rows) {
    const { country } = row;
    if (!country) continue;

    let region = country;
    if (country === UNITED_STATES) {
      const pin = fuzzCoordinates(row.id, row.display_lat, row.display_lng, row.privacy_mode);
      region = resolveUsState(pin.lat, pin.lng) ?? country;
    }

    const key = JSON.stringify([region, country]);
    const entry = counts.get(key) ?? { region, country, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }

  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.region.localeCompare(b.region, 'en')
  );
}
