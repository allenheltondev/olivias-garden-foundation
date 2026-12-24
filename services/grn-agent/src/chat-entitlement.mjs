/**
 * The Pro gate for chat. Before every turn the runtime asks grn-api, as the
 * grower, what they are entitled to (`GET /me/entitlements`).
 *
 * It fails closed: only a successful response that lists the chat key lets a
 * turn through. A grower without it gets `feature_locked`; a check that could
 * not be made gets the retryable `entitlement_lookup_failed`.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';
export const ENTITLEMENT_TIMEOUT_MS = 5_000;

function refusal(error, retryable, correlationId) {
  return {
    type: 'error',
    error,
    entitlement_key: CHAT_ENTITLEMENT_KEY,
    required_tier: 'pro',
    upgrade_hint_key: 'upgrade.pro',
    retryable,
    ...(correlationId ? { correlation_id: correlationId } : {})
  };
}

/** The socket error for a check that could not be made. */
export function entitlementLookupFailed(correlationId) {
  return refusal('entitlement_lookup_failed', true, correlationId);
}

/** grn-api's entitlements url, or undefined unless `grnApiUrl` is an https url. */
export function entitlementsUrlFor(grnApiUrl) {
  const base = String(grnApiUrl ?? '').replace(/\/+$/, '');
  return base.startsWith('https://') ? `${base}/me/entitlements` : undefined;
}

/**
 * Resolves `{ allowed: true, tier, entitlements }` or `{ allowed: false, error }`,
 * where `error` is ready to send on the socket. Never rejects for a failed
 * lookup. `log` is optional and never sees the token.
 */
export async function checkChatEntitlement({ fetchImpl, entitlementsUrl, token, correlationId, log }) {
  const failed = (details) => {
    log?.warn({ correlationId, ...details }, 'Entitlement lookup failed');
    return { allowed: false, error: entitlementLookupFailed(correlationId) };
  };
  if (!token || !entitlementsUrl) return failed({ reason: token ? 'missing_url' : 'missing_token' });

  let body;
  try {
    const response = await fetchImpl(entitlementsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(correlationId ? { 'x-correlation-id': correlationId } : {})
      },
      redirect: 'error',
      signal: AbortSignal.timeout(ENTITLEMENT_TIMEOUT_MS)
    });
    if (!response.ok) return failed({ reason: 'http_status', status: response.status });
    body = await response.json();
  } catch (err) {
    // The error's name only: its message may quote the request or response.
    return failed({ reason: 'request_failed', errorName: err?.name });
  }

  if (!Array.isArray(body?.entitlements)) return failed({ reason: 'malformed_response' });
  if (!body.entitlements.includes(CHAT_ENTITLEMENT_KEY)) {
    return { allowed: false, error: refusal('feature_locked', false, correlationId) };
  }
  return { allowed: true, tier: body.tier, entitlements: body.entitlements };
}
