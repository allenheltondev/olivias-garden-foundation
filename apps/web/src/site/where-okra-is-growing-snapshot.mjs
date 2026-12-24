// Build-time snapshot of public Okra Project numbers. Rewritten by
// scripts/refresh-where-okra-snapshot.mjs; refresh before deploying.
// Public-pin shape only: no coordinates beyond what the pin endpoint exposes.

export const whereOkraIsGrowingSnapshot = {
  asOf: '2026-01-01',
  stats: {
    total_pins: 0,
    country_count: 0,
    contributor_count: 0,
    seed_packets_sent: 0,
    by_region: [],
  },
  submissions: [],
};
