/**
 * The admin app's MCP key endpoints (../keys/api.mjs): `/keys` and
 * `/keys/{id}` on this stack's REST API, so `https://api.<domain>/mcp/keys`.
 *
 * A separate function from the MCP server: it may write the keys table
 * (mint, revoke), which the MCP function's role may not.
 */

import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { DynamoKeyStore } from '../mcp/dynamo-keys.mjs';
import { CognitoOperatorDirectory } from '../mcp/operator.mjs';
import { keysApi } from '../keys/api.mjs';

let api = null;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function live() {
  if (api) return api;
  const verifier = CognitoJwtVerifier.create({
    userPoolId: required('USER_POOL_ID'),
    clientId: required('USER_POOL_CLIENT_ID'),
    tokenUse: 'access'
  });
  api = keysApi({
    keys: new DynamoKeyStore(required('MCP_KEYS_TABLE')),
    operators: new CognitoOperatorDirectory(required('USER_POOL_ID')),
    verifyAccessToken: (token) => verifier.verify(token),
    serverUrl: process.env.MCP_SERVER_URL || null
  });
  return api;
}

/**
 * The route path, whichever way the request came in. Through the shared
 * custom domain API Gateway leaves the `/mcp` base path in `event.path`;
 * through the execute-api URL there is none (and some setups add `/api`).
 */
export function routePath(path = '/') {
  let p = String(path || '/').replace(/\/+$/, '') || '/';
  for (const prefix of ['/api', '/mcp']) {
    if (p === prefix) p = '/';
    else if (p.startsWith(`${prefix}/`)) p = p.slice(prefix.length);
  }
  return p;
}

export function corsHeaders(allowedOrigin) {
  return {
    'access-control-allow-origin': allowedOrigin || '*',
    'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
    'access-control-allow-headers': 'Content-Type,Authorization,X-Correlation-Id',
    'access-control-expose-headers': 'X-Correlation-Id',
    'access-control-max-age': '600',
    vary: 'Origin'
  };
}

export async function handleKeysEvent(event, run, allowedOrigin) {
  const cors = corsHeaders(allowedOrigin);
  if (event?.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
  const headers = Object.fromEntries(
    Object.entries(event?.headers ?? {})
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k.toLowerCase(), String(v)])
  );
  const body = event?.body
    ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body)
    : '';
  const result = await run({ method: event?.httpMethod ?? 'GET', path: routePath(event?.path), headers, body });
  return {
    statusCode: result.status,
    headers: {
      ...cors,
      'cache-control': 'no-store',
      'x-correlation-id': result.correlationId,
      ...(result.body === null ? {} : { 'content-type': 'application/json' }),
      ...(result.status === 401 ? { 'www-authenticate': 'Bearer' } : {})
    },
    body: result.body === null ? '' : JSON.stringify(result.body)
  };
}

export async function handler(event) {
  return handleKeysEvent(event, (request) => live()(request), process.env.ADMIN_APP_ORIGIN);
}
