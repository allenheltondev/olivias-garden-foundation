/**
 * Pro gate for the guided chat. Reads the grower's entitlements from grn-api
 * (GET /me/entitlements) with their own token and fails closed.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

export function entitlementsUrlFor(baseUrl) {
  return baseUrl ? `${String(baseUrl).replace(/\/+$/, '')}/me/entitlements` : undefined;
}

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

export async function checkChatEntitlement({ fetchImpl, entitlementsUrl, token, correlationId } = {}) {
  const failed = () => refusal('entitlement_lookup_failed', true, correlationId);
  if (!token || !entitlementsUrl || typeof fetchImpl !== 'function') return failed();
  try {
    const response = await fetchImpl(entitlementsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(correlationId ? { 'x-correlation-id': correlationId } : {})
      }
    });
    if (!response || !response.ok) return failed();
    const body = await response.json();
    if (!body || !Array.isArray(body.entitlements)) return failed();
    if (!body.entitlements.includes(CHAT_ENTITLEMENT_KEY)) return refusal('feature_locked', false, correlationId);
    return { allowed: true, tier: body.tier, entitlements: body.entitlements };
  } catch {
    return failed();
  }
}
