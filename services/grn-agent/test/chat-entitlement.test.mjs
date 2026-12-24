import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHAT_ENTITLEMENT_KEY, checkChatEntitlement } from '../src/chat-entitlement.mjs';
import { createConnection } from '../src/connection.mjs';

const URL_ = 'https://api.example.org/me/entitlements';
const reply = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const run = (fetchImpl, extra = {}) => checkChatEntitlement({ fetchImpl, entitlementsUrl: URL_, token: 'tok-secret', ...extra });

describe('checkChatEntitlement', () => {
  it('allows pro', async () => {
    let seen;
    const result = await run(async (url, init) => {
      seen = { url, init };
      return { ok: true, json: async () => ({ tier: 'pro', entitlements: [CHAT_ENTITLEMENT_KEY] }) };
    });
    assert.equal(result.allowed, true);
    assert.equal(seen.url, URL_);
    assert.equal(seen.init.headers.Authorization, 'Bearer tok-secret');
  });

  it('locks free growers with a non-retryable feature_locked', async () => {
    const result = await run(reply(200, { tier: 'free', entitlements: ['core.discovery'] }), { correlationId: 'c1' });
    assert.deepEqual(result, {
      allowed: false,
      error: { type: 'error', error: 'feature_locked', entitlement_key: 'ai.assistant.chat', required_tier: 'pro', upgrade_hint_key: 'upgrade.pro', retryable: false, correlation_id: 'c1' }
    });
  });

  for (const [name, fetchImpl] of [
    ['network throw', async () => { throw new Error('boom'); }],
    ['non-2xx', reply(503, {})],
    ['malformed json', async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } })],
    ['missing entitlements', reply(200, { tier: 'pro' })],
    ['non-array entitlements', reply(200, { entitlements: 'ai.assistant.chat' })]
  ]) {
    it(`fails closed and retryable on ${name}`, async () => {
      const result = await run(fetchImpl);
      assert.equal(result.allowed, false);
      assert.equal(result.error.error, 'entitlement_lookup_failed');
      assert.equal(result.error.retryable, true);
      assert.equal('correlation_id' in result.error, false);
      assert.ok(!JSON.stringify(result).includes('tok-secret'));
    });
  }

  it('does not call fetch without a token or URL', async () => {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return reply(200, { entitlements: [CHAT_ENTITLEMENT_KEY] })(); };
    assert.equal((await checkChatEntitlement({ fetchImpl, entitlementsUrl: URL_ })).error.error, 'entitlement_lookup_failed');
    assert.equal((await checkChatEntitlement({ fetchImpl, token: 't' })).error.error, 'entitlement_lookup_failed');
    assert.equal(calls, 0);
  });
});

describe('connection gate', () => {
  const quiet = { info() {}, warn() {}, error() {} };
  const msg = JSON.stringify({ request: 'hi', session_id: 's1', plan_id: 'first-garden' });

  async function attempt(checkChatEntitlement) {
    const sent = [];
    const touched = [];
    const trap = (name) => async () => { touched.push(name); throw new Error(name); };
    const connection = createConnection({
      userId: 'u1',
      send: (m) => sent.push(m),
      log: quiet,
      deps: { checkChatEntitlement, openSession: trap('openSession'), buildAgent: trap('buildAgent'), handleUserMessage: trap('handleUserMessage'), acquireTurn: trap('acquireTurn'), closeMcpClients: async () => {}, releaseTurn: trap('releaseTurn') }
    });
    await connection.onMessage(msg);
    return { sent, touched };
  }

  it('refuses a free grower before opening a session', async () => {
    const error = { type: 'error', error: 'feature_locked', retryable: false };
    const { sent, touched } = await attempt(async () => ({ allowed: false, error }));
    assert.deepEqual(sent, [error]);
    assert.deepEqual(touched, []);
  });

  it('refuses on lookup failure and when the gate itself throws', async () => {
    const error = { type: 'error', error: 'entitlement_lookup_failed', retryable: true };
    const a = await attempt(async () => ({ allowed: false, error }));
    assert.deepEqual(a.sent, [error]);
    const b = await attempt(async () => { throw new Error('x'); });
    assert.equal(b.sent[0].error, 'entitlement_lookup_failed');
    assert.deepEqual([...a.touched, ...b.touched], []);
  });

  it('lets a pro grower reach openSession', async () => {
    const { touched } = await attempt(async () => ({ allowed: true }));
    assert.deepEqual(touched, ['openSession']);
  });
});
