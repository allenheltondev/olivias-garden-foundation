import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { MemoryKeyStore, mintKey, verifyKey } from '../src/mcp/keys.mjs';
import { StaticOperatorDirectory } from '../src/mcp/operator.mjs';
import { MAX_ACTIVE_KEYS_PER_OPERATOR, REAUTH_WINDOW_SECONDS, keysApi } from '../src/keys/api.mjs';
import { handleKeysEvent, routePath, serverUrlFor } from '../src/handlers/keys.mjs';

const NOW = new Date('2026-12-07T12:00:00Z');
const NOW_S = NOW.getTime() / 1000;
const SUB = '11111111-2222-4333-8444-555555555555';
const OTHER_SUB = '99999999-2222-4333-8444-555555555555';
const quiet = { info() {}, warn() {}, error() {} };

const claimsFor = {
  fresh: { sub: SUB, username: 'op-user', 'cognito:groups': ['admin'], auth_time: NOW_S - 60 },
  stale: { sub: SUB, username: 'op-user', 'cognito:groups': ['admin'], auth_time: NOW_S - REAUTH_WINDOW_SECONDS - 1 },
  member: { sub: SUB, username: 'op-user', 'cognito:groups': ['members'], auth_time: NOW_S - 60 },
  demoted: { sub: OTHER_SUB, username: 'ex-admin', 'cognito:groups': ['admin'], auth_time: NOW_S - 60 }
};

function setup() {
  const keys = new MemoryKeyStore();
  const operators = new StaticOperatorDirectory(['op-user'], { 'op-user': 'op@example.org' });
  const api = keysApi({
    keys,
    operators,
    verifyAccessToken: async (token) => {
      const claims = claimsFor[token];
      if (!claims) throw new Error('bad token');
      return claims;
    },
    serverUrl: 'https://api.example.org/mcp',
    now: () => NOW,
    logger: quiet
  });
  const call = (method, path, token, body) =>
    api({ method, path, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body ? JSON.stringify(body) : '' });
  return { keys, call };
}

describe('admin app MCP keys', () => {
  let keys;
  let call;
  beforeEach(() => {
    ({ keys, call } = setup());
  });

  it('mints a key as the signed-in admin, shown once, that the MCP server accepts', async () => {
    const res = await call('POST', '/keys', 'fresh', { label: 'laptop claude', scopes: ['all:write'], days: 30 });
    assert.equal(res.status, 201);
    assert.match(res.body.key, /^ogfmcp_[0-9a-f]{16}\./);
    assert.equal(res.body.serverUrl, 'https://api.example.org/mcp');
    assert.equal(res.body.info.mine, true);
    assert.equal(res.body.info.operatorEmail, 'op@example.org');
    assert.equal(res.body.info.expiresAt, '2027-01-06T12:00:00.000Z');
    assert.equal('secretHash' in res.body.info, false);
    const verified = await verifyKey(keys, res.body.key, NOW);
    assert.deepEqual(verified.operator, { sub: SUB, username: 'op-user', email: 'op@example.org' });
    assert.equal(verified.scopes.length, 7);
    assert.ok(verified.scopes.includes('contributions:write'));
    assert.ok(verified.scopes.includes('expenses:write'));
  });

  it('ignores any operator in the body: a key acts only as the caller', async () => {
    const res = await call('POST', '/keys', 'fresh', {
      label: 'sneaky', scopes: ['store:read'], operator: { sub: OTHER_SUB, username: 'someone-else' }
    });
    assert.equal(res.status, 201);
    const verified = await verifyKey(keys, res.body.key, NOW);
    assert.equal(verified.operator.sub, SUB);
  });

  it('asks for a fresh sign-in before minting, but still lists', async () => {
    const res = await call('POST', '/keys', 'stale', { label: 'laptop', scopes: ['store:read'] });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'reauth_required');
    assert.equal(keys.rows.size, 0);
    const list = await call('GET', '/keys', 'stale');
    assert.equal(list.status, 200);
    assert.equal(list.body.mintAllowedUntil, null);
    const fresh = await call('GET', '/keys', 'fresh');
    assert.equal(fresh.body.mintAllowedUntil, new Date((NOW_S - 60 + REAUTH_WINDOW_SECONDS) * 1000).toISOString());
  });

  it('refuses no token, a bad token, a non-admin token, and an admin Cognito no longer lists', async () => {
    assert.equal((await call('GET', '/keys')).status, 401);
    assert.equal((await call('GET', '/keys', 'forged')).status, 401);
    assert.equal((await call('GET', '/keys', 'member')).status, 403);
    assert.equal((await call('POST', '/keys', 'demoted', { label: 'x', scopes: ['store:read'] })).status, 403);
  });

  it('returns validation errors from the key rules as 400', async () => {
    const bad = await call('POST', '/keys', 'fresh', { label: 'x', scopes: ['store:admin'] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /Unknown scope/);
    assert.equal((await call('POST', '/keys', 'fresh', { label: 'x', scopes: [] })).status, 400);
    assert.equal((await call('POST', '/keys', 'fresh', { label: 'x', scopes: ['store:read'], days: 400 })).status, 400);
    const notJson = await setup().call('POST', '/keys', 'fresh');
    assert.equal(notJson.status, 400);
  });

  it('caps live keys per admin; expired keys and other admins do not count', async () => {
    await mintKey(keys, { label: 'old', scopes: ['store:read'], operator: { sub: SUB, username: 'op-user' }, days: 1, now: new Date('2026-01-01T00:00:00Z') });
    await mintKey(keys, { label: 'theirs', scopes: ['store:read'], operator: { sub: OTHER_SUB, username: 'x' }, now: NOW });
    for (let i = 0; i < MAX_ACTIVE_KEYS_PER_OPERATOR; i += 1) {
      assert.equal((await call('POST', '/keys', 'fresh', { label: `k${i}`, scopes: ['store:read'] })).status, 201);
    }
    const over = await call('POST', '/keys', 'fresh', { label: 'one more', scopes: ['store:read'] });
    assert.equal(over.status, 409);
    assert.equal(over.body.error, 'key_limit');
  });

  it('lists every key without secrets, newest first, marking mine and expired', async () => {
    await mintKey(keys, { label: 'theirs', scopes: ['store:read'], operator: { sub: OTHER_SUB, username: 'x', email: 'x@example.org' }, days: 1, now: new Date('2026-01-01T00:00:00Z') });
    await call('POST', '/keys', 'fresh', { label: 'mine', scopes: ['store:read'] });
    const res = await call('GET', '/keys', 'fresh');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.keys.map((k) => [k.label, k.mine, k.expired]), [['mine', true, false], ['theirs', false, true]]);
    assert.ok(!JSON.stringify(res.body).includes('secretHash'));
    assert.ok(!JSON.stringify(res.body).includes(OTHER_SUB));
    assert.deepEqual(res.body.areas, ['store', 'workshops', 'content', 'queues', 'reports', 'expenses', 'contributions']);
  });

  it('revokes any key, idempotently, and the MCP server stops accepting it', async () => {
    const minted = await call('POST', '/keys', 'fresh', { label: 'laptop', scopes: ['store:read'] });
    const id = minted.body.info.id;
    assert.equal((await call('DELETE', `/keys/${id}`, 'stale')).status, 204);
    assert.equal(await verifyKey(keys, minted.body.key, NOW), null);
    assert.equal((await call('DELETE', `/keys/${id}`, 'fresh')).status, 204);
    assert.equal((await call('DELETE', '/keys/not-an-id', 'fresh')).status, 404);
    assert.equal((await call('DELETE', `/keys/${id}`)).status, 401);
  });

  it('answers unknown paths and methods without checking auth details', async () => {
    assert.equal((await call('GET', '/nope', 'fresh')).status, 404);
    assert.equal((await call('PUT', '/keys', 'fresh')).status, 405);
  });
});

describe('keys Lambda adapter', () => {
  it('strips the shared-domain base path and the /api stage path', () => {
    assert.equal(routePath('/mcp/keys'), '/keys');
    assert.equal(routePath('/api/mcp/keys/abc/'), '/keys/abc');
    assert.equal(routePath('/keys'), '/keys');
    assert.equal(routePath('/api/keys'), '/keys');
  });

  it('uses the configured server URL, else this API execute-api host and stage', () => {
    const event = { requestContext: { domainName: 'abc123.execute-api.us-east-1.amazonaws.com', stage: 'api' } };
    assert.equal(serverUrlFor(event, 'https://api.example.org/mcp'), 'https://api.example.org/mcp');
    assert.equal(serverUrlFor(event, null), 'https://abc123.execute-api.us-east-1.amazonaws.com/api/');
    assert.equal(serverUrlFor({ requestContext: { domainName: 'evil.example.com', stage: 'api' } }, null), null);
    assert.equal(serverUrlFor({}, null), null);
  });

  it('prefers the request server URL over the configured default', async () => {
    const api = keysApi({
      keys: new MemoryKeyStore(),
      operators: new StaticOperatorDirectory(['op-user']),
      verifyAccessToken: async () => claimsFor.fresh,
      serverUrl: 'https://default.example.org/mcp',
      now: () => NOW,
      logger: quiet
    });
    const res = await api({ method: 'GET', path: '/keys', headers: { authorization: 'Bearer fresh' }, body: '', serverUrl: 'https://abc.execute-api.us-east-1.amazonaws.com/api/' });
    assert.equal(res.body.serverUrl, 'https://abc.execute-api.us-east-1.amazonaws.com/api/');
  });

  it('answers preflight with CORS for the admin origin and passes a correlation id back', async () => {
    const pre = await handleKeysEvent({ httpMethod: 'OPTIONS', path: '/mcp/keys' }, null, 'https://admin.example.org');
    assert.equal(pre.statusCode, 204);
    assert.equal(pre.headers['access-control-allow-origin'], 'https://admin.example.org');
    assert.match(pre.headers['access-control-allow-headers'], /Authorization/);

    const { call } = setup();
    const run = (req) => call(req.method, req.path, req.headers.authorization?.replace('Bearer ', ''));
    const res = await handleKeysEvent(
      { httpMethod: 'GET', path: '/mcp/keys', headers: { Authorization: 'Bearer fresh' } },
      run,
      'https://admin.example.org'
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(res.headers['x-correlation-id']);
    assert.equal(JSON.parse(res.body).serverUrl, 'https://api.example.org/mcp');

    const unauth = await handleKeysEvent({ httpMethod: 'GET', path: '/mcp/keys', headers: {} }, run, '*');
    assert.equal(unauth.statusCode, 401);
    assert.equal(unauth.headers['www-authenticate'], 'Bearer');
  });
});
