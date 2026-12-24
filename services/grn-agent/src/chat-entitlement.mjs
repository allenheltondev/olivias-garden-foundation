/**
 * The Pro gate on the guided garden chat (#503).
 *
 * Before a turn starts or resumes a session, the runtime asks grn-api who the
 * grower is (`GET /me/entitlements` with the grower's own token, the same token
 * it already forwards to grn-mcp). A grower without `ai.assistant.chat` gets a
 * `feature_locked` error and no agent is built, no history loaded, no model
 * called. The lookup itself fails closed: a network error, a non-2xx answer or
 * a malformed payload refuses the turn with a distinct retryable error rather
 * than letting it through.
 *
 * `checkChatEntitlement` resolves, never rejects for lookup problems, to
 * exactly one of:
 *
 * - `{ allowed: true, tier, entitlements }` — the response is 2xx and lists
 *   `ai.assistant.chat`.
 * - `{ allowed: false, error: { ...feature_locked, retryable: false } }` — the
 *   response is 2xx and the key is absent (free, supporter, any tier without
 *   it).
 * - `{ allowed: false, error: { ...entitlement_lookup_failed, retryable: true } }` —
 *   the lookup itself failed (network throw, non-2xx, malformed JSON,
 *   missing/non-array `entitlements`, missing token or URL). The missing
 *   token/URL cases refuse without calling fetch.
 *
 * The grower's token never appears in the result.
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
 * deps: { fetchImpl, entitlementsUrl, token, correlationId? }
 * `fetchImpl` is the global fetch (injectable for tests).
 */
export async function checkChatEntitlement({ fetchImpl, entitlementsUrl, token, correlationId }) {
  const fetchFn = fetchImpl ?? globalThis.fetch;

  // Fail closed before any network call when the basics are missing.
  if (typeof token !== 'string' || !token) {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }
  if (typeof entitlementsUrl !== 'string' || !entitlementsUrl) {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }
  if (typeof fetchFn !== 'function') {
    return { allowed: false, error: gateError('entitlement_lookup_failed', true, correlationId) };
  }

  let response;
  try {
    response = await fetchFn(entitlementsUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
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

  const tier = typeof body.tier === 'string' ? body.tier : undefined;
  if (body.entitlements.includes(CHAT_ENTITLEMENT_KEY)) {
    return { allowed: true, tier, entitlements: body.entitlements };
  }
  return { allowed: false, error: gateError('feature_locked', false, correlationId) };
}
