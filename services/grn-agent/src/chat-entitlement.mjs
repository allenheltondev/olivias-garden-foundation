/**
 * The Pro gate on the garden guide (#503). Before a turn opens a session, the
 * runtime asks grn-api for the grower's entitlements with the grower's own
 * token. Anything short of a clear answer that includes the chat key refuses
 * the turn: the check fails closed.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';
const LOOKUP_TIMEOUT_MS = 5_000;

// The `FeatureLockedErrorResponse` fields grn-api uses, on a socket error.
function refusal(error, retryable, correlationId) {
  return {
    allowed: false,
    error: {
      type: 'error',
      error,
      entitlement_key: CHAT_ENTITLEMENT_KEY,
      required_tier: 'pro',
      upgrade_hint_key: 'upgrade.pro',
      retryable,
      ...(correlationId ? { correlation_id: correlationId } : {})
    }
  };
}

/** The refusal for a check that could not be completed. The grower may retry. */
export function entitlementLookupFailed(correlationId) {
  return refusal('entitlement_lookup_failed', true, correlationId);
}

/** grn-api's `GET /me/entitlements`, or undefined unless the base url is https. */
export function entitlementsUrlFor(grnApiUrl) {
  try {
    if (new URL(grnApiUrl).protocol !== 'https:') return undefined;
  } catch {
    return undefined;
  }
  return `${grnApiUrl.replace(/\/+$/, '')}/me/entitlements`;
}

/**
 * Resolves `{ allowed: true, tier, entitlements }`, or `{ allowed: false, error }`
 * where `error` is `feature_locked` or `entitlement_lookup_failed`. Never
 * rejects for a lookup problem.
 */
export async function checkChatEntitlement({ fetchImpl, entitlementsUrl, token, correlationId }) {
  if (!token || !entitlementsUrl) return entitlementLookupFailed(correlationId);
  try {
    const response = await fetchImpl(entitlementsUrl, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(correlationId ? { 'x-correlation-id': correlationId } : {})
      },
      // The token goes to this url and nowhere it might point.
      redirect: 'error',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
    if (!response.ok) return entitlementLookupFailed(correlationId);
    const body = await response.json();
    const entitlements = body?.entitlements;
    if (!Array.isArray(entitlements)) return entitlementLookupFailed(correlationId);
    if (!entitlements.includes(CHAT_ENTITLEMENT_KEY)) return refusal('feature_locked', false, correlationId);
    return { allowed: true, tier: body.tier, entitlements };
  } catch {
    return entitlementLookupFailed(correlationId);
  }
}
