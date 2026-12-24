/**
 * The Pro gate on the guided garden chat (#503).
 *
 * Before the runtime opens a session, builds an agent, loads history or
 * calls a model for a turn, it asks grn-api who the grower is entitled to be
 * (`GET /me/entitlements`, with the grower's own token, the same call
 * grn-mcp makes as the grower). The gate fails closed: a grower without
 * `ai.assistant.chat` gets `feature_locked`, and a lookup that fails for any
 * reason gets `entitlement_lookup_failed` (retryable) rather than a turn
 * through. Neither error is built from the token, and the token never
 * appears in the result.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';
const REQUIRED_TIER = 'pro';
const UPGRADE_HINT_KEY = 'upgrade.pro';

function gateError(code, retryable, correlationId) {
  return {
    type: 'error',
    error: code,
    entitlement_key: CHAT_ENTITLEMENT_KEY,
    required_tier: REQUIRED_TIER,
    upgrade_hint_key: UPGRADE_HINT_KEY,
    retryable,
    ...(correlationId ? { correlation_id: correlationId } : {})
  };
}

/**
 * Resolves the gate decision for one turn; never rejects for lookup problems.
 *
 * Returns exactly one of:
 * - `{ allowed: true, tier, entitlements }` — the response was 2xx and the
 *   grower's entitlements include `ai.assistant.chat`.
 * - `{ allowed: false, error: { ...feature_locked, retryable: false } }` —
 *   the response was 2xx but the key is absent (free, supporter resolved to
 *   free, or any tier without the key).
 * - `{ allowed: false, error: { ...entitlement_lookup_failed, retryable: true } }`
 *   — the lookup itself failed: network throw, non-2xx, malformed JSON,
 *   missing/non-array `entitlements`, missing token or missing URL. In the
 *   last two cases fetch is never called.
 */
export async function checkChatEntitlement({ fetchImpl, entitlementsUrl, token, correlationId }) {
  if (!token || !entitlementsUrl) {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }

  let response;
  try {
    response = await fetchImpl(entitlementsUrl, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' }
    });
  } catch {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }

  if (!response || typeof response.status !== 'number' || response.status < 200 || response.status >= 300) {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }

  if (!body || typeof body !== 'object' || !Array.isArray(body.entitlements)) {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }

  if (body.entitlements.includes(CHAT_ENTITLEMENT_KEY)) {
    return { allowed: true, tier: body.tier, entitlements: body.entitlements };
  }

  return { allowed: false, error: gateError('feature_locked', false, correlationId) };
}
