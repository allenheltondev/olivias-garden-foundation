import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CHAT_ENTITLEMENT_KEY, checkChatEntitlement, entitlementsUrlFor } from '../src/chat-entitlement.mjs';

const URL_ = 'https://api.example.org/grn/me/entitlements';
const TOKEN = 'grower-token';

/** Runs the gate against a fake grn-api and records what it was asked. */
async function check(respond, options = {}) {
  const requests = [];
  const reasons = [];
  const result = await checkChatEntitlement({
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return respond();
    },
    entitlementsUrl: URL_,
    token: TOKEN,
    onLookupFailure: (reason) => reasons.push(reason),
    ...options
  });
  return { result, requests, reasons };
}

const snapshot = (tier, entitlements) => () =>
  new Response(JSON.stringify({ tier, entitlementsVersion: 'v1', entitlements, policy: {} }));

const refusal = (error, retryable, extra = {}) => ({
  allowed: false,
  error: {
    type: 'error',
    error,
    entitlement_key: 'ai.assistant.chat',
    required_tier: 'pro',
    upgrade_hint_key: 'upgrade.pro',
    retryable,
    ...extra
  }
});

describe('the chat entitlement gate', () => {
  it('allows a grower whose entitlements include the key, asking as that grower', async () => {
    const { result, requests } = await check(snapshot('pro', ['core.discovery', CHAT_ENTITLEMENT_KEY]), { correlationId: 'turn-0001' });
    assert.deepEqual(result, { allowed: true, tier: 'pro', entitlements: ['core.discovery', 'ai.assistant.chat'] });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, URL_);
    assert.equal(requests[0].init.method, 'GET');
    assert.equal(requests[0].init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].init.headers['x-correlation-id'], 'turn-0001');
    assert.equal(requests[0].init.redirect, 'error');
  });

  it('locks free and supporter growers, and any tier without the key', async () => {
    for (const tier of ['free', 'supporter', 'pro']) {
      const { result, reasons } = await check(snapshot(tier, ['core.discovery']), { correlationId: 'turn-0002' });
      assert.deepEqual(result, refusal('feature_locked', false, { correlation_id: 'turn-0002' }));
      assert.deepEqual(reasons, []);
    }
  });

  it('refuses with a retryable error whenever the lookup fails', async () => {
    const failures = {
      'network error': () => {
        throw new TypeError(`fetch failed for Bearer ${TOKEN}`);
      },
      unauthorized: () => new Response('{}', { status: 401 }),
      'server error, even with the key in the body': () =>
        new Response(JSON.stringify({ entitlements: [CHAT_ENTITLEMENT_KEY] }), { status: 500 }),
      'malformed JSON': () => new Response('<html>'),
      'null body': () => new Response('null'),
      'no entitlements': () => new Response(JSON.stringify({ tier: 'pro' })),
      'entitlements not an array': () => new Response(JSON.stringify({ tier: 'pro', entitlements: CHAT_ENTITLEMENT_KEY }))
    };
    for (const [name, respond] of Object.entries(failures)) {
      const { result, reasons } = await check(respond);
      assert.deepEqual(result, refusal('entitlement_lookup_failed', true), name);
      assert.equal(reasons.length, 1, name);
      assert.ok(!JSON.stringify([result, reasons]).includes(TOKEN), name);
    }
  });

  it('refuses without calling anything when there is no token or url', async () => {
    for (const options of [{ token: undefined }, { token: '' }, { entitlementsUrl: undefined }, { entitlementsUrl: '' }]) {
      const { result, requests } = await check(snapshot('pro', [CHAT_ENTITLEMENT_KEY]), options);
      assert.deepEqual(result, refusal('entitlement_lookup_failed', true));
      assert.equal(requests.length, 0);
    }
  });

  it('builds the entitlements url from the GRN API url', () => {
    assert.equal(entitlementsUrlFor('https://api.example.org/grn/'), URL_);
    assert.equal(entitlementsUrlFor(''), undefined);
    assert.equal(entitlementsUrlFor(undefined), undefined);
  });

  it('is granted to Pro and not to Free by the entitlements config', () => {
    const config = JSON.parse(readFileSync(new URL('../../../config/entitlements/v1.tiers.json', import.meta.url), 'utf8'));
    assert.ok(config.tiers.pro.entitlements.includes(CHAT_ENTITLEMENT_KEY));
    assert.ok(!config.tiers.free.entitlements.includes(CHAT_ENTITLEMENT_KEY));
    assert.equal(config.feature_map.ai_assistant, CHAT_ENTITLEMENT_KEY);
  });
});
