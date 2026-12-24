// Build-time snapshot of the public Okra Project stats and pins, used to
// prerender /okra/where-okra-is-growing with real numbers in the HTML (see
// scripts/seo-data.mjs) and as the React page's first render before the
// browser refreshes from the live public endpoints.
//
// Run `node scripts/refresh-where-okra-snapshot.mjs` before deploying to
// replace these seed values with live data from the public API. The refresh
// script only rewrites this file on success, so a failed fetch never
// destroys a good snapshot.
//
// Shape: exactly the model-input shapes accepted by
// buildWhereOkraIsGrowing() in ./where-okra-is-growing.mjs.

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
