/**
 * The Pro gate on the garden guide (#503).
 *
 * Before a turn opens its session, the runtime asks grn-api what the grower is
 * entitled to (`GET /me/entitlements`), as the grower, with the token they
 * connected with. grn-api resolves the tier against
 * config/entitlements/v1.tiers.json, so the runtime only looks for the key.
 *
 * It fails closed: anything short of a well-formed answer that lists the key
 * refuses the turn. A grower without the key is told the feature is locked; a
 * lookup that could not be answered is a different, retryable error.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

// A turn waits on this, and a connection runs one turn at a time.
const LOOKUP_TIMEOUT_MS = 5_000;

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

/**
 * Resolves to `{ allowed: true, tier, entitlements }`, or to
 * `{ allowed: false, error }` where `error` is the message for the socket:
 * `feature_locked`, or `entitlement_lookup_failed` when grn-api could not be
 * asked or its answer could not be read. Never rejects for either, and never
 * puts the token in the result. `onLookupFailure(reason)` is told why a lookup
 * failed, for the logs.
 */
export async function checkChatEntitlement({ fetchImpl = fetch, entitlementsUrl, token, correlationId, onLookupFailure }) {
  const failed = (reason) => {
    onLookupFailure?.(reason);
    return refusal('entitlement_lookup_failed', true, correlationId);
  };
  if (!token) return failed('no access token');
  if (!entitlementsUrl) return failed('no entitlements url');

  let body;
  try {
    const response = await fetchImpl(entitlementsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(correlationId ? { 'x-correlation-id': correlationId } : {})
      },
      // The token goes to this url and nowhere it points.
      redirect: 'error',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
    if (!response.ok) return failed(`status ${response.status}`);
    body = await response.json();
  } catch (error) {
    // Only the name: a message could quote the request.
    return failed(error?.name ?? 'request failed');
  }

  if (!Array.isArray(body?.entitlements)) return failed('response without entitlements');
  if (!body.entitlements.includes(CHAT_ENTITLEMENT_KEY)) return refusal('feature_locked', false, correlationId);
  return { allowed: true, tier: body.tier, entitlements: body.entitlements };
}

/** `GET /me/entitlements` under the GRN API's base url, or undefined without one. */
export function entitlementsUrlFor(apiUrl) {
  const base = String(apiUrl ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}/me/entitlements` : undefined;
}
