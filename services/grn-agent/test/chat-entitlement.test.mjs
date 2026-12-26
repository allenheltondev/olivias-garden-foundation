import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHAT_ENTITLEMENT_KEY, checkChatEntitlement, entitlementsUrlFor } from '../src/chat-entitlement.mjs';
import { createConnection } from '../src/connection.mjs';

const URL_ = 'https://api.example.org/grn/me/entitlements';
const TOKEN = 'grower-token';
const SESSION = '0b5c1c38-0d47-4d55-9d3b-2f7d0c3e9a11';
const quiet = { info() {}, warn() {}, error() {} };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const snapshot = (tier, entitlements) => ({ tier, entitlementsVersion: 'v1', entitlements, policy: {} });
const pro = () => json(snapshot('pro', ['core.discovery', CHAT_ENTITLEMENT_KEY]));
const free = () => json(snapshot('free', ['core.discovery']));

const refused = (error, retryable, correlationId) => ({
  allowed: false,
  error: {
    type: 'error',
    error,
    entitlement_key: 'ai.assistant.chat',
    required_tier: 'pro',
    upgrade_hint_key: 'upgrade.pro',
    retryable,
    ...(correlationId ? { correlation_id: correlationId } : {})
  }
});

const check = (fetchImpl, overrides = {}) => checkChatEntitlement({ fetchImpl, entitlementsUrl: URL_, token: TOKEN, ...overrides });

const lookupFailures = {
  'a network error': async () => {
    throw new TypeError(`fetch failed for ${TOKEN}`);
  },
  'a 401': async () => json({ message: 'Unauthorized' }, 401),
  'a 500 that lists the key': async () => json(snapshot('pro', [CHAT_ENTITLEMENT_KEY]), 500),
  'malformed JSON': async () => new Response('<html>', { status: 200 }),
  'a null body': async () => json(null),
  'no entitlements': async () => json({ tier: 'pro' }),
  'entitlements that are not a list': async () => json({ tier: 'pro', entitlements: CHAT_ENTITLEMENT_KEY })
};

describe('the chat entitlement check', () => {
  it('asks grn-api as the grower and allows a pro grower', async () => {
    const requests = [];
    const result = await check(async (url, init) => (requests.push({ url, init }), pro()), { correlationId: 'turn-0001' });
    assert.deepEqual(result, { allowed: true, tier: 'pro', entitlements: ['core.discovery', CHAT_ENTITLEMENT_KEY] });
    assert.equal(requests[0].url, URL_);
    assert.equal(requests[0].init.method, 'GET');
    assert.equal(requests[0].init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].init.headers['x-correlation-id'], 'turn-0001');
  });

  it('locks free and supporter growers', async () => {
    assert.deepEqual(await check(async () => free()), refused('feature_locked', false));
    assert.deepEqual(await check(async () => json(snapshot('supporter', [])), { correlationId: 'turn-0001' }), refused('feature_locked', false, 'turn-0001'));
  });

  for (const [name, fetchImpl] of Object.entries(lookupFailures)) {
    it(`fails closed on ${name}`, async () => {
      const result = await check(fetchImpl, { correlationId: 'turn-0001' });
      assert.deepEqual(result, refused('entitlement_lookup_failed', true, 'turn-0001'));
      assert.ok(!JSON.stringify(result).includes(TOKEN));
    });
  }

  it('fails closed without calling out when the token or url is missing', async () => {
    const fetchImpl = async () => assert.fail('no request expected');
    for (const overrides of [{ token: undefined }, { entitlementsUrl: undefined }]) {
      assert.deepEqual(await check(fetchImpl, overrides), refused('entitlement_lookup_failed', true));
    }
  });

  it('builds the url only from an https grn-api url', () => {
    assert.equal(entitlementsUrlFor('https://api.example.org/grn/'), URL_);
    for (const url of [undefined, '', 'not a url', 'http://api.example.org/grn']) {
      assert.equal(entitlementsUrlFor(url), undefined);
    }
  });
});

describe('a gated connection', () => {
  /** Answers each entitlement lookup with the next of `responses`. */
  function harness(...responses) {
    const sent = [];
    const work = [];
    const record = (name, result) => async () => (work.push(name), result);
    const connection = createConnection({
      userId: 'grower-sub-1',
      send: (out) => sent.push(out),
      log: quiet,
      deps: {
        checkChatEntitlement: ({ correlationId }) => check(responses.shift(), { correlationId }),
        openSession: record('open', { config: {}, plan: { id: 'first-garden' }, storageSessionId: 'stored' }),
        acquireTurn: record('acquire', 1),
        renewTurn: record('renew', true),
        releaseTurn: record('release', true),
        buildAgent: record('build (loads history)', { agent: {}, mcpClients: [] }),
        handleUserMessage: record('model'),
        closeMcpClients: async () => {},
        newHolderId: () => 'holder'
      }
    });
    const turn = (fields) => connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, correlation_id: 'turn-0001', ...fields }));
    return { sent, work, turn };
  }

  const ran = ['open', 'acquire', 'build (loads history)', 'model', 'release'];

  it('runs a pro grower\'s turn', async () => {
    const { sent, work, turn } = harness(async () => pro());
    await turn({ plan_id: 'first-garden' });
    assert.deepEqual(work, ran);
    assert.deepEqual(sent, []);
  });

  for (const [who, fetchImpl, error, retryable] of [
    ['a free grower', async () => free(), 'feature_locked', false],
    ...Object.entries(lookupFailures).map(([name, impl]) => [`a lookup with ${name}`, impl, 'entitlement_lookup_failed', true])
  ]) {
    it(`does no work for ${who}, starting or resuming`, async () => {
      const { sent, work, turn } = harness(fetchImpl, fetchImpl);
      await turn({ plan_id: 'first-garden' });
      await turn({});
      assert.deepEqual(work, []);
      const expected = refused(error, retryable, 'turn-0001').error;
      assert.deepEqual(sent, [expected, expected]);
    });
  }

  it('checks every turn, so a downgrade stops an open conversation', async () => {
    const { sent, work, turn } = harness(async () => pro(), async () => free());
    await turn({ plan_id: 'first-garden' });
    await turn({});
    assert.deepEqual(work, ran);
    assert.equal(sent.at(-1).error, 'feature_locked');
  });

  it('refuses when the gate itself throws or answers nothing usable', async () => {
    for (const gate of [async () => { throw new Error('boom'); }, async () => undefined, async () => ({ allowed: 'yes' })]) {
      const sent = [];
      const connection = createConnection({
        userId: 'grower-sub-1',
        send: (out) => sent.push(out),
        log: quiet,
        deps: { checkChatEntitlement: gate, openSession: async () => assert.fail('no session may open') }
      });
      await connection.onMessage(JSON.stringify({ request: 'hi', session_id: SESSION, correlation_id: 'turn-0001' }));
      assert.deepEqual(sent, [refused('entitlement_lookup_failed', true, 'turn-0001').error]);
    }
  });
});
