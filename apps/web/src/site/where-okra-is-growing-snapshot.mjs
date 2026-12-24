// Build-time snapshot of the public Okra Project numbers for
// /okra/where-okra-is-growing (#425).
//
// The prerendered HTML and the page's first render are built from this
// snapshot so crawlers and no-JS readers see real numbers, not a client-side
// fetch. The browser then refreshes from the live public endpoints; a failed
// refresh keeps these numbers.
//
// Values here are placeholders until the snapshot is refreshed. Run:
//
//   node apps/web/scripts/refresh-where-okra-snapshot.mjs
//
// before deploying so the prerendered numbers are current. The refresh
// script fetches the live public stats/pins endpoints and rewrites this
// file; on failure the existing snapshot survives untouched.
// Types live in where-okra-is-growing-snapshot.d.mts.

export const whereOkraIsGrowingSnapshot = {
  asOf: '2026-12-24',
  stats: {
    total_pins: 0,
    country_count: 0,
    contributor_count: 0,
    seed_packets_sent: 0,
    by_region: [],
  },
  submissions: [],
};
