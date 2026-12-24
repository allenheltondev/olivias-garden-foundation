import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHAT_ENTITLEMENT_KEY, checkChatEntitlement } from '../src/chat-entitlement.mjs';

const URL = 'https://api.example.org/grn/me/entitlements';
const TOKEN = 'grower-token';

function jsonResponse(status, body) {
  return {
    status,
    async json() {
      if (typeof body === 'string') throw new Error('malformed JSON');
      return body;
    }
  };
}

describe('chat entitlement gate', () => {
  it('exposes the entitlement key', () => {
    assert.equal(CHAT_ENTITLEMENT_KEY, 'ai.assistant.chat');
  });

  it('allows a pro grower whose entitlements include the key', async () => {
    const calls = [];
    const result = await checkChatEntitlement({
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse(200, {
          tier: 'pro',
          entitlementsVersion: 'v1',
          entitlements: ['core.discovery', CHAT_ENTITLEMENT_KEY],
          policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true }
        });
      },
      entitlementsUrl: URL,
      token: TOKEN,
      correlationId: 'turn-0001'
    });
    assert.equal(result.allowed, true);
    assert.equal(result.tier, 'pro');
    assert.deepEqual(result.entitlements, ['core.discovery', CHAT_ENTITLEMENT_KEY]);
    // The grower's token authorizes the call and never appears in the result.
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, URL);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(JSON.stringify(result).includes(TOKEN), false);
  });

  it('locks a free grower (2xx without the key) with feature_locked, not retryable', async () => {
    const result = await checkChatEntitlement({
      fetchImpl: async () =>
        jsonResponse(200, {
          tier: 'free',
          entitlementsVersion: 'v1',
          entitlements: ['core.discovery', 'reminders.deterministic.schedule'],
          policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true }
        }),
      entitlementsUrl: URL,
      token: TOKEN,
      correlationId: 'turn-0002'
    });
    assert.equal(result.allowed, false);
    assert.deepEqual(result.error, {
      type: 'error',
      error: 'feature_locked',
      entitlement_key: CHAT_ENTITLEMENT_KEY,
      required_tier: 'pro',
      upgrade_hint_key: 'upgrade.pro',
      retryable: false,
      correlation_id: 'turn-0002'
    });
  });

  it('locks any tier without the key, including a supporter resolved to free', async () => {
    for (const tier of ['supporter', 'free', 'unknown-tier']) {
      const result = await checkChatEntitlement({
        fetchImpl: async () => jsonResponse(200, { tier, entitlementsVersion: 'v1', entitlements: ['core.discovery'] }),
        entitlementsUrl: URL,
        token: TOKEN
      });
      assert.equal(result.allowed, false, tier);
      assert.equal(result.error.error, 'feature_locked', tier);
      assert.equal(result.error.retryable, false, tier);
      // No correlation id was provided, so none is included.
      assert.equal('correlation_id' in result.error, false, tier);
    }
  });

  it('fails closed, retryable, when the lookup throws', async () => {
    const result = await checkChatEntitlement({
      fetchImpl: async () => {
        throw new Error('network down');
      },
      entitlementsUrl: URL,
      token: TOKEN,
      correlationId: 'turn-0003'
    });
    assert.equal(result.allowed, false);
    assert.deepEqual(result.error, {
      type: 'error',
      error: 'entitlement_lookup_failed',
      entitlement_key: CHAT_ENTITLEMENT_KEY,
      required_tier: 'pro',
      upgrade_hint_key: 'upgrade.pro',
      retryable: true,
      correlation_id: 'turn-0003'
    });
  });

  it('fails closed on a non-2xx response', async () => {
    for (const status of [401, 403, 500, 503]) {
      const result = await checkChatEntitlement({
        fetchImpl: async () => jsonResponse(status, { tier: 'pro', entitlements: [CHAT_ENTITLEMENT_KEY] }),
        entitlementsUrl: URL,
        token: TOKEN
      });
      assert.equal(result.allowed, false, `status ${status}`);
      assert.equal(result.error.error, 'entitlement_lookup_failed', `status ${status}`);
      assert.equal(result.error.retryable, true, `status ${status}`);
    }
  });

  it('fails closed on malformed JSON and on a missing or non-array entitlements', async () => {
    const cases = [
      jsonResponse(200, 'not json at all'),
      jsonResponse(200, { tier: 'pro' }),
      jsonResponse(200, { tier: 'pro', entitlements: 'ai.assistant.chat' }),
      jsonResponse(200, null)
    ];
    for (const response of cases) {
      const result = await checkChatEntitlement({
        fetchImpl: async () => response,
        entitlementsUrl: URL,
        token: TOKEN
      });
      assert.equal(result.allowed, false);
      assert.equal(result.error.error, 'entitlement_lookup_failed');
      assert.equal(result.error.retryable, true);
    }
  });

  it('fails closed without calling fetch when the token or URL is missing', async () => {
    let called = 0;
    const fetchImpl = async () => {
      called += 1;
      return jsonResponse(200, { tier: 'pro', entitlements: [CHAT_ENTITLEMENT_KEY] });
    };
    for (const args of [
      { fetchImpl, entitlementsUrl: URL, token: undefined },
      { fetchImpl, entitlementsUrl: URL, token: '' },
      { fetchImpl, entitlementsUrl: undefined, token: TOKEN },
      { fetchImpl, entitlementsUrl: '', token: TOKEN },
      { fetchImpl }
    ]) {
      const result = await checkChatEntitlement(args);
      assert.equal(result.allowed, false);
      assert.equal(result.error.error, 'entitlement_lookup_failed');
      assert.equal(result.error.retryable, true);
    }
    assert.equal(called, 0);
  });

  it('never rejects, whatever the lookup does', async () => {
    const results = await Promise.allSettled([
      checkChatEntitlement({ fetchImpl: async () => { throw new Error('boom'); }, entitlementsUrl: URL, token: TOKEN }),
      checkChatEntitlement({ fetchImpl: async () => jsonResponse(200, 'bad'), entitlementsUrl: URL, token: TOKEN }),
      checkChatEntitlement({ fetchImpl: async () => null, entitlementsUrl: URL, token: TOKEN }),
      checkChatEntitlement({})
    ]);
    for (const result of results) {
      assert.equal(result.status, 'fulfilled');
      assert.equal(result.value.allowed, false);
    }
  });
});
