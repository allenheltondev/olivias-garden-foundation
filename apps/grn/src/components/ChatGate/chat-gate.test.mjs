import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { chatGateState } from './chat-gate.mjs';

describe('chatGateState', () => {
  it('shows chat for an entitled grower', () => {
    assert.deepEqual(chatGateState({ tier: 'pro', entitlements: ['ai.assistant.chat'] }), { showChat: true, showUpgradeCard: false });
  });
  it('shows the upgrade card otherwise, failing closed on bad input', () => {
    const card = { showChat: false, showUpgradeCard: true };
    assert.deepEqual(chatGateState({ tier: 'free', entitlements: ['core.discovery'] }), card);
    assert.deepEqual(chatGateState({ tier: 'pro', entitlements: 'ai.assistant.chat' }), card);
    assert.deepEqual(chatGateState({}), card);
    assert.deepEqual(chatGateState(), card);
  });
});
