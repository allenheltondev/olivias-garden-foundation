import { indexIntake, refreshHouseholds } from '../services/seed-households.mjs';
import { listSeedRequests } from '../services/seed-request-admin.mjs';
import { checkSeedRequestAddress } from '../services/address-check.mjs';

/**
 * EventBridge `okra.seed-requests` / `seed-request.created`: look up a mailed
 * request's address and record the verdict (services/address-check.mjs).
 * Repeat deliveries skip previously checked requests. A failed lookup throws so Lambda's async retries try again.
 */
export async function handler(event) {
  const requestId = event?.detail?.requestId;
  const correlationId = event?.detail?.correlationId ?? event?.id ?? null;
  if (event?.sweep === true) {
    const rows = await listSeedRequests('open', { mailSweep: true });
    await refreshHouseholds(rows);
    const duplicates = rows.filter((row) => row.duplicateOf);
    console.log(JSON.stringify({ level: 'info', correlationId, message: 'Seed household sweep', count: duplicates.length }));
    return duplicates.map(({ id, duplicateOf }) => ({ id, duplicateOf }));
  }
  if (typeof requestId !== 'string' || !requestId) {
    console.warn(JSON.stringify({ level: 'warn', correlationId, message: 'Address check event without requestId' }));
    return;
  }

  try {
    const verdict = await checkSeedRequestAddress(requestId, { onlyMissing: true });
    const duplicateOf = await indexIntake(requestId);
    console.log(JSON.stringify({
      level: 'info',
      correlationId,
      requestId,
      duplicateOf,
      message: verdict ? 'Seed request address checked' : 'Seed request address check skipped',
      ...(verdict ? { status: verdict.status, issues: verdict.issues } : {})
    }));
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      correlationId,
      requestId,
      message: 'Seed request address check failed',
      error: error instanceof Error ? error.name : String(error)
    }));
    throw error;
  }
}
