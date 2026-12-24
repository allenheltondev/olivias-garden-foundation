// Types for where-okra-is-growing-snapshot.mjs. Keep in sync with that file
// and with the model-input shapes in where-okra-is-growing.d.mts.

import type { OkraStatsShape, OkraSubmissionShape } from './where-okra-is-growing.mjs';

export interface WhereOkraIsGrowingSnapshot {
  /** ISO date (YYYY-MM-DD) the snapshot was taken. */
  asOf: string;
  stats: OkraStatsShape;
  submissions: OkraSubmissionShape[];
}

export const whereOkraIsGrowingSnapshot: WhereOkraIsGrowingSnapshot;
