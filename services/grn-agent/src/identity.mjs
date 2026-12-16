/**
 * Who is connecting. AgentCore's inbound JWT authorizer has already checked
 * the grower's Cognito access token (issuer, signature, expiry and app client)
 * before a request reaches the runtime, and forwards it as the Authorization
 * header. The runtime only reads it.
 *
 * Adapted from rsc-core's agent-runtime/src/index.ts, without the custom
 * user-id header fallback: Good Roots has no debug caller that needs it, and
 * a header any caller can set is not an identity.
 */

function headerValue(headers, name) {
  const wanted = name.toLowerCase();
  const key = Object.keys(headers ?? {}).find((h) => h.toLowerCase() === wanted);
  return key ? headers[key] : undefined;
}

/** The connecting grower's bearer token without the `Bearer ` prefix, or undefined. */
export function bearerToken(headers) {
  const raw = headerValue(headers, 'authorization');
  if (typeof raw !== 'string') return undefined;
  const token = raw.replace(/^Bearer\s+/i, '').trim();
  return token || undefined;
}

/** Decodes (does not verify) a JWT payload. AgentCore verified it already. */
export function jwtClaims(token) {
  const payload = typeof token === 'string' ? token.split('.')[1] : undefined;
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : undefined;
  } catch {
    return undefined;
  }
}

/** The verified grower's Cognito `sub`, or undefined when there is none. */
export function verifiedUserId(headers) {
  const sub = jwtClaims(bearerToken(headers))?.sub;
  return typeof sub === 'string' && sub ? sub : undefined;
}
