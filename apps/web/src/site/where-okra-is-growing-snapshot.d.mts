// Types for where-okra-is-growing-snapshot.mjs. Keep in sync with that file
// and with the model-input shapes in where-okra-is-growing.d.mts.

import type { OkraStatsInput, OkraSubmissionInput } from './where-okra-is-growing.mjs';

export interface WhereOkraIsGrowingSnapshot {
  /** ISO date (YYYY-MM-DD) the snapshotted numbers are as of. */
  asOf: string;
  stats: OkraStatsInput;
  submissions: OkraSubmissionInput[];
}

export const whereOkraIsGrowingSnapshot: WhereOkraIsGrowingSnapshot;
