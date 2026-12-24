/**
 * The Pro gate for the guided garden chat (#503).
 *
 * Before the runtime opens a session, builds an agent, loads history or
 * calls a model, it asks grn-api who the grower is (`GET /me/entitlements`
 * with the grower's own token, the same call grn-mcp makes on the grower's
 * behalf). A grower without `ai.assistant.chat` gets `feature_locked`; a
 * failed lookup fails closed with `entitlement_lookup_failed`, which is
 * retryable because the next turn tries the lookup again.
 *
 * The check never throws: every lookup problem resolves to a refusal, so a
 * turn is never let through on a broken or missing entitlement response. The
 * grower's token is used only for the request and never appears in the
 * result.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

const REQUIRED_TIER = 'pro';
const UPGRADE_HINT_KEY = 'upgrade.pro';

function refusal(error, correlationId, retryable) {
  return {
    allowed: false,
    error: {
      type: 'error',
      error,
      entitlement_key: CHAT_ENTITLEMENT_KEY,
      required_tier: REQUIRED_TIER,
      upgrade_hint_key: UPGRADE_HINT_KEY,
      retryable,
      ...(correlationId ? { correlation_id: correlationId } : {})
    }
  };
}

/**
 * Resolves the grower's chat entitlement, never rejects.
 *
 * - allowed: `{ allowed: true, tier, entitlements }` on a 2xx response whose
 *   `entitlements` include `ai.assistant.chat`.
 * - locked: `feature_locked` (not retryable) on a 2xx response without the
 *   key — free, supporter-resolved-to-free, or any tier lacking it.
 * - lookup failure: `entitlement_lookup_failed` (retryable) on a network
 *   throw, non-2xx, malformed JSON, a missing/non-array `entitlements`, or a
 *   missing token or URL (refused without calling fetch).
 */
export async function checkChatEntitlement({ fetchImpl, entitlementsUrl, token, correlationId } = {}) {
  const fetcher = fetchImpl ?? fetch;
  if (typeof token !== 'string' || !token || typeof entitlementsUrl !== 'string' || !entitlementsUrl) {
    return refusal('entitlement_lookup_failed', correlationId, true);
  }

  let response;
  try {
    response = await fetcher(entitlementsUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    });
  } catch {
    return refusal('entitlement_lookup_failed', correlationId, true);
  }

  if (!response || typeof response.status !== 'number' || response.status < 200 || response.status >= 300) {
    return refusal('entitlement_lookup_failed', correlationId, true);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return refusal('entitlement_lookup_failed', correlationId, true);
  }

  const entitlements = body?.entitlements;
  if (!Array.isArray(entitlements)) {
    return refusal('entitlement_lookup_failed', correlationId, true);
  }

  if (!entitlements.includes(CHAT_ENTITLEMENT_KEY)) {
    return refusal('feature_locked', correlationId, false);
  }

  return { allowed: true, tier: body?.tier, entitlements };
}
