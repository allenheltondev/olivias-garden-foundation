import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHAT_ENTITLEMENT_KEY, checkChatEntitlement } from '../src/chat-entitlement.mjs';
import { createConnection } from '../src/connection.mjs';

const URL_ = 'https://api.example.org/me/entitlements';
const reply = (body, ok = true) => async () => ({ ok, json: async () => body });
const run = (fetchImpl, extra = {}) => checkChatEntitlement({ fetchImpl, entitlementsUrl: URL_, token: 'tok', ...extra });

describe('checkChatEntitlement', () => {
  it('allows pro and sends the bearer', async () => {
    let seen;
    const out = await run(async (url, init) => ((seen = { url, init }), { ok: true, json: async () => ({ tier: 'pro', entitlements: [CHAT_ENTITLEMENT_KEY] }) }));
    assert.equal(out.allowed, true);
    assert.equal(seen.url, URL_);
    assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  });

  it('locks free with the feature_locked shape', async () => {
    const out = await run(reply({ tier: 'free', entitlements: ['core.discovery'] }), { correlationId: 'c1' });
    assert.deepEqual(out, {
      allowed: false,
      error: { type: 'error', error: 'feature_locked', entitlement_key: 'ai.assistant.chat', required_tier: 'pro', upgrade_hint_key: 'upgrade.pro', retryable: false, correlation_id: 'c1' }
    });
    assert.ok(!JSON.stringify(out).includes('tok'));
  });

  const failures = {
    'network throw': () => run(async () => { throw new Error('down'); }),
    'non-2xx': () => run(reply({ entitlements: [CHAT_ENTITLEMENT_KEY] }, false)),
    'malformed json': () => run(async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } })),
    'missing entitlements': () => run(reply({ tier: 'pro' })),
    'non-array entitlements': () => run(reply({ entitlements: CHAT_ENTITLEMENT_KEY }))
  };
  for (const [name, call] of Object.entries(failures)) {
    it(`fails closed on ${name}`, async () => {
      const out = await call();
      assert.equal(out.allowed, false);
      assert.equal(out.error.error, 'entitlement_lookup_failed');
      assert.equal(out.error.retryable, true);
      assert.equal('correlation_id' in out.error, false);
    });
  }

  it('does not call fetch without a token or url', async () => {
    const fetchImpl = async () => assert.fail('no fetch');
    assert.equal((await checkChatEntitlement({ fetchImpl, entitlementsUrl: URL_ })).error.error, 'entitlement_lookup_failed');
    assert.equal((await checkChatEntitlement({ fetchImpl, token: 'tok' })).error.error, 'entitlement_lookup_failed');
  });
});

describe('connection gate', () => {
  const quiet = { info() {}, warn() {}, error() {} };
  function setup(gate) {
    const sent = [];
    const touched = [];
    const trap = (name) => async () => (touched.push(name), assert.fail(name));
    const connection = createConnection({
      userId: 'u',
      send: (m) => sent.push(m),
      log: quiet,
      deps: { checkChatEntitlement: gate, openSession: trap('openSession'), buildAgent: trap('buildAgent'), handleUserMessage: trap('model'), acquireTurn: trap('acquire'), closeMcpClients: async () => {} }
    });
    return { connection, sent, touched };
  }
  const msg = JSON.stringify({ request: 'hi', session_id: 's1', correlation_id: 'c1' });

  for (const [name, gate] of Object.entries({
    locked: async () => (await run(reply({ entitlements: [] }))),
    'lookup failure': async () => (await run(async () => { throw new Error('x'); })),
    'gate throws': async () => { throw new Error('boom'); },
    'no gate wired': undefined
  })) {
    it(`refuses a turn when ${name} and touches nothing`, async () => {
      const { connection, sent, touched } = setup(gate);
      await connection.onMessage(msg);
      assert.deepEqual(touched, []);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].type, 'error');
      assert.match(sent[0].error, /feature_locked|entitlement_lookup_failed/);
    });
  }
});
