/**
 * Self-serve operator MCP keys from the admin app (docs/mcp-server.md, "Keys").
 *
 *   GET    /keys        every key (no secrets), plus what the admin app needs to show setup
 *   POST   /keys        mint a key that acts as the signed-in admin; the key is returned once
 *   DELETE /keys/{id}   revoke a key (any admin may revoke any key)
 *
 * Callers present their Cognito access token from the admin app. The token
 * must carry the admin group, and Cognito must still say the user is an admin.
 *
 * Minting is guarded more tightly than reading: a key outlives the session
 * that made it, so only a session signed in within the last
 * REAUTH_WINDOW_SECONDS may mint (the token's auth_time). Older sessions get
 * 403 `reauth_required` and the admin app asks the person to sign in again.
 * A key always acts as the person who minted it, never someone else, and at
 * most MAX_LIVE_KEYS_PER_OPERATOR live keys per person are allowed (held
 * atomically by the key store, so concurrent mints cannot overshoot it).
 */

import { randomUUID } from 'node:crypto';
import { AREAS, KeyError, KeyLimitError, MAX_LIVE_KEYS_PER_OPERATOR, listKeys, mintKey, revokeKey } from '../mcp/keys.mjs';

export const REAUTH_WINDOW_SECONDS = 15 * 60;
export const MAX_ACTIVE_KEYS_PER_OPERATOR = MAX_LIVE_KEYS_PER_OPERATOR;
const KEY_ID_SHAPE = /^[0-9a-f]{16}$/;
const MAX_BODY_BYTES = 8 * 1024;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function bearerToken(headers) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? '');
  return match ? match[1] : null;
}

function hasAdminGroup(claims) {
  const groups = Array.isArray(claims?.['cognito:groups']) ? claims['cognito:groups'] : [];
  return groups.some((g) => typeof g === 'string' && g.toLowerCase() === 'admin');
}

/** What the admin app sees of a key: no hash, no Cognito ids. */
function view(info, callerSub, now) {
  return {
    id: info.id,
    label: info.label,
    scopes: info.scopes,
    operatorEmail: info.operator?.email ?? null,
    mine: info.operator?.sub === callerSub,
    createdAt: info.createdAt,
    expiresAt: info.expiresAt,
    lastUsedAt: info.lastUsedAt,
    expired: Date.parse(info.expiresAt) <= now.getTime()
  };
}

function parseBody(body) {
  if (!body) return {};
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new HttpError(413, 'too_large', 'The request body is too large.');
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Send a JSON object.');
  }
}

/**
 * deps: { keys, operators: { isAdmin(username), emailOf(username) },
 *         verifyAccessToken(token) -> claims, serverUrl?, now?(), logger? }
 *
 * Returns `(request) => { status, body }` where request is
 * `{ method, path, headers (lower-cased names), body, serverUrl? }` and path is
 * `/keys` or `/keys/<id>`. A request's serverUrl (from the Lambda adapter) wins over deps.serverUrl.
 */
export function keysApi(deps) {
  const logger = deps.logger ?? console;
  const clock = deps.now ?? (() => new Date());

  async function authenticate(headers) {
    const token = bearerToken(headers);
    if (!token) throw new HttpError(401, 'unauthorized', 'Sign in to the admin app to manage MCP keys.');
    let claims;
    try {
      claims = await deps.verifyAccessToken(token);
    } catch {
      throw new HttpError(401, 'unauthorized', 'Your session is not valid. Sign in again.');
    }
    const username = claims?.username ?? claims?.['cognito:username'];
    if (typeof claims?.sub !== 'string' || typeof username !== 'string') {
      throw new HttpError(401, 'unauthorized', 'Your session is not valid. Sign in again.');
    }
    if (!hasAdminGroup(claims)) throw new HttpError(403, 'forbidden', 'Only admins can manage MCP keys.');
    let isAdmin;
    try {
      isAdmin = await deps.operators.isAdmin(username);
    } catch (error) {
      logger.error?.(JSON.stringify({ level: 'ERROR', msg: 'Operator check failed', error: error?.message }));
      throw new HttpError(503, 'unavailable', 'Could not confirm you are still an admin. Try again shortly.');
    }
    if (!isAdmin) throw new HttpError(403, 'forbidden', 'Only admins can manage MCP keys.');
    const authTime = Number.isFinite(claims.auth_time) ? claims.auth_time : null;
    return { sub: claims.sub.toLowerCase(), username, authTime };
  }

  function mintAllowedUntil(caller) {
    return caller.authTime === null ? null : new Date((caller.authTime + REAUTH_WINDOW_SECONDS) * 1000);
  }

  async function list(caller, now, serverUrl) {
    const keys = await listKeys(deps.keys);
    const until = mintAllowedUntil(caller);
    return {
      status: 200,
      body: {
        keys: keys.map((k) => view(k, caller.sub, now)).reverse(),
        serverUrl,
        areas: AREAS,
        maxActiveKeys: MAX_ACTIVE_KEYS_PER_OPERATOR,
        mintAllowedUntil: until && until > now ? until.toISOString() : null
      }
    };
  }

  async function create(caller, now, body, correlationId, serverUrl) {
    const until = mintAllowedUntil(caller);
    if (!until || until <= now) {
      throw new HttpError(
        403,
        'reauth_required',
        'For your security, sign in again to create an MCP key. Keys can only be made within 15 minutes of signing in.'
      );
    }
    const input = parseBody(body);
    let email;
    try {
      email = await deps.operators.emailOf(caller.username);
    } catch (error) {
      logger.error?.(JSON.stringify({ level: 'ERROR', msg: 'Operator email lookup failed', correlationId, error: error?.message }));
      throw new HttpError(503, 'unavailable', 'Could not look up your account. Try again shortly.');
    }
    let minted;
    try {
      minted = await mintKey(deps.keys, {
        label: input.label,
        scopes: Array.isArray(input.scopes) ? input.scopes : [],
        operator: { sub: caller.sub, username: caller.username, email },
        days: input.days === undefined ? undefined : input.days,
        now
      });
    } catch (error) {
      if (error instanceof KeyLimitError) {
        throw new HttpError(
          409,
          'key_limit',
          `You already have ${MAX_ACTIVE_KEYS_PER_OPERATOR} active keys. Revoke one you no longer use first.`
        );
      }
      throw error;
    }
    const { key, info } = minted;
    logger.info?.(JSON.stringify({
      level: 'INFO',
      msg: 'MCP key minted from admin app',
      correlationId,
      keyId: info.id,
      label: info.label,
      scopes: info.scopes,
      expiresAt: info.expiresAt
    }));
    return { status: 201, body: { key, info: view(info, caller.sub, now), serverUrl } };
  }

  async function revoke(caller, id, correlationId) {
    if (!KEY_ID_SHAPE.test(id)) throw new HttpError(404, 'not_found', 'No such key.');
    try {
      await revokeKey(deps.keys, id);
    } catch (error) {
      // Already gone: revoking is idempotent.
      if (!(error instanceof KeyError)) throw error;
    }
    logger.info?.(JSON.stringify({ level: 'INFO', msg: 'MCP key revoked from admin app', correlationId, keyId: id, by: caller.sub }));
    return { status: 204, body: null };
  }

  return async (request) => {
    const correlationId = request.headers['x-correlation-id'] || randomUUID();
    const now = clock();
    try {
      const idMatch = /^\/keys\/([^/]+)$/.exec(request.path);
      const isCollection = request.path === '/keys';
      if (!isCollection && !idMatch) throw new HttpError(404, 'not_found', 'Not found.');
      const allowed = isCollection ? ['GET', 'POST'] : ['DELETE'];
      if (!allowed.includes(request.method)) throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');

      const caller = await authenticate(request.headers);
      const serverUrl = request.serverUrl ?? deps.serverUrl ?? null;
      let result;
      if (idMatch) result = await revoke(caller, idMatch[1], correlationId);
      else if (request.method === 'POST') result = await create(caller, now, request.body, correlationId, serverUrl);
      else result = await list(caller, now, serverUrl);
      return { ...result, correlationId };
    } catch (error) {
      if (error instanceof HttpError) {
        return { status: error.status, body: { error: error.code, message: error.message }, correlationId };
      }
      if (error instanceof KeyError) {
        return { status: 400, body: { error: 'invalid_key_request', message: error.message }, correlationId };
      }
      logger.error?.(JSON.stringify({
        level: 'ERROR',
        msg: 'MCP keys request failed',
        correlationId,
        error: error instanceof Error ? error.message : String(error)
      }));
      return { status: 500, body: { error: 'internal', message: 'Something went wrong. Try again.' }, correlationId };
    }
  };
}
