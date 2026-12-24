// Build-time snapshot of the public Okra Project stats and pins that feed
// /okra/where-okra-is-growing. The prerendered HTML and the page's first
// render come from this snapshot; the browser then refreshes against the live
// public endpoints and rebuilds the model (a failed refresh keeps these
// numbers).
//
// Refresh with: node apps/web/scripts/refresh-where-okra-snapshot.mjs
// (run before deploy; the script leaves this file untouched on failure).
//
// Shape matches the model inputs in where-okra-is-growing.mjs:
//   stats       - GET /okra/stats shape (plus optional by_region)
//   submissions - public-pin shape from GET /okra
// Types live in where-okra-is-growing-snapshot.d.mts.

export const whereOkraIsGrowingSnapshot = {
  asOf: '2026-12-21',
  stats: {
    total_pins: 0,
    country_count: 0,
    contributor_count: 0,
    seed_packets_sent: 0,
    by_region: [],
  },
  submissions: [],
};
