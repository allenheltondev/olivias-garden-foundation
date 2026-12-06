import { checkSeedRequestAddress } from '../services/address-check.mjs';

/**
 * EventBridge `okra.seed-requests` / `seed-request.created`: look up a mailed
 * request's address and record the verdict (services/address-check.mjs).
 * Replay-safe: a repeat delivery runs the same lookup and writes the same
 * attribute. A failed lookup throws so Lambda's async retries try again.
 */
export async function handler(event) {
  const requestId = event?.detail?.requestId;
  const correlationId = event?.detail?.correlationId ?? event?.id ?? null;
  if (typeof requestId !== 'string' || !requestId) {
    console.warn(JSON.stringify({ level: 'warn', correlationId, message: 'Address check event without requestId' }));
    return;
  }

  try {
    const verdict = await checkSeedRequestAddress(requestId);
    console.log(JSON.stringify({
      level: 'info',
      correlationId,
      requestId,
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
