/**
 * The grower MCP endpoint (docs/grn-mcp-server.md): `https://api.<domain>/grn-mcp`.
 *
 * Built like the operator server (services/mcp-api/src/mcp/handler.mjs): the
 * 2026-07-28 Streamable HTTP transport served statelessly, one fresh server
 * per request bound to the caller, the SDK's stateless fallback for 2025-era
 * clients, and browser origins refused.
 *
 * grn-api authenticates self-serve keys and Cognito access tokens.
 * Only API key checks are cached. Every tool call is authorized again.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createMcpHandler, originValidationResponse } from '@modelcontextprotocol/server';
import { createGrnClient } from './grn-client.mjs';
import { buildServer } from './server.mjs';

const MAX_BODY_BYTES = 1024 * 1024;
const KEY_SHAPE = /^grnk_[A-Za-z0-9]{16,128}$/;
// This check can only reject a token. grn-api verifies the signature and identity.
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const VERIFIED_TTL_MS = 60_000;
const VERIFIED_LIMIT = 1000;

export function bearerKey(header) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  return match ? match[1] : null;
}

// API Gateway may cache an allow policy for five minutes beyond the JWT expiry.
function tokenExpiryMs(token) {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return Number.isSafeInteger(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function refusal(status, message, correlationId) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }), {
    status,
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
      ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {})
    }
  });
}

/**
 * deps: { grnApiUrl, fetch?, allowedOriginHosts?, logger?, now? }
 */
export function grnMcpEndpoint(deps) {
  const logger = deps.logger ?? console;
  const now = deps.now ?? Date.now;
  const verified = new Map();

  const mcp = createMcpHandler(
    ({ authInfo }) => {
      const client = authInfo?.extra?.client;
      // Fail closed: nothing reaches the factory without a checked credential.
      if (!client) throw new Error('GRN MCP server built without a checked credential');
      return buildServer({ client, logger });
    },
    {
      maxRequestBodySize: MAX_BODY_BYTES,
      onerror: (error) => logger.warn?.(JSON.stringify({ level: 'WARN', msg: 'MCP request rejected', error: error.message }))
    }
  );

  /** 'valid', 'invalid' or 'unavailable', as determined by the API. */
  async function check(client, cacheId) {
    const cached = cacheId && verified.get(cacheId);
    if (cached && cached > now()) return 'valid';
    const { status } = await client
      .send('GET', '/me', { label: { operation: 'getMe', route: '/me' } })
      .catch(() => ({ status: 0 }));
    // 404 means an authenticated grower has not set up a profile yet.
    if ((status >= 200 && status < 300) || status === 404) {
      if (!cacheId) return 'valid';
      if (verified.size >= VERIFIED_LIMIT) verified.delete(verified.keys().next().value);
      verified.set(cacheId, now() + VERIFIED_TTL_MS);
      return 'valid';
    }
    if (cacheId) verified.delete(cacheId);
    return status === 401 || status === 403 ? 'invalid' : 'unavailable';
  }

  return async (request, requestTimeEpoch = now()) => {
    // Include gateway and cold-start time. Reserve 4s of the 29s budget for the response.
    const deadline = Math.min(requestTimeEpoch, now()) + 25_000;
    const correlationId = request.headers.get('x-correlation-id') || randomUUID();
    const key = bearerKey(request.headers.get('authorization'));
    const isKey = KEY_SHAPE.test(key);
    if (!isKey && !JWT_SHAPE.test(key)) {
      return refusal(401, 'Provide a Good Roots access token or API key. Create a key in Settings → API keys.', correlationId);
    }
    const expiresAt = isKey ? Infinity : tokenExpiryMs(key);
    if (now() >= expiresAt) {
      return refusal(401, 'Access token refused. Sign in again.', correlationId);
    }
    // Logs name a credential by a short hash, never the bearer.
    const keyId = createHash('sha256').update(key).digest('hex').slice(0, 12);
    const client = createGrnClient({ baseUrl: deps.grnApiUrl, key, correlationId, fetch: deps.fetch, logger, deadline, expiresAt, now });

    const verdict = await check(client, isKey ? keyId : null);
    if (now() >= expiresAt) return refusal(401, 'Access token refused. Sign in again.', correlationId);
    if (now() >= deadline) return refusal(503, 'Request timed out before dispatch.', correlationId);
    if (verdict === 'invalid') {
      logger.warn?.(JSON.stringify({ level: 'WARN', msg: 'GRN credential refused', correlationId, keyId }));
      if (!isKey) return refusal(401, 'Access token refused. Sign in again.', correlationId);
      return refusal(401, 'This API key is not working. A key created in the last minute or so may not be active yet: try again shortly. Otherwise it may have been revoked; create a new one in Settings → API keys.', correlationId);
    }
    if (verdict === 'unavailable') {
      return refusal(503, 'Could not check your credentials just now. Try again shortly.', correlationId);
    }

    const rejected = originValidationResponse(request, deps.allowedOriginHosts ?? []);
    if (rejected) return rejected;

    logger.info?.(JSON.stringify({ level: 'INFO', msg: 'GRN MCP request', correlationId, keyId }));
    const response = await mcp.fetch(request, { authInfo: { token: '', clientId: keyId, scopes: [], extra: { client } } });
    const headers = new Headers(response.headers);
    headers.set('x-correlation-id', correlationId);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}
