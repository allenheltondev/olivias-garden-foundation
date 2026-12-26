import { describe, expect, it } from 'vitest';
import { chatGateState } from './chat-gate.mjs';

const chat = { showChat: true, showUpgradeCard: false };
const card = { showChat: false, showUpgradeCard: true };

describe('chatGateState', () => {
  it('shows the chat only when the entitlements include the chat key', () => {
    expect(chatGateState({ tier: 'pro', entitlements: ['ai.assistant.chat'] })).toEqual(chat);
    expect(chatGateState({ tier: 'free', entitlements: ['core.discovery'] })).toEqual(card);
    expect(chatGateState({ tier: 'supporter', entitlements: [] })).toEqual(card);
    expect(chatGateState({ tier: 'pro', entitlements: ['ai.feed_insights.read'] })).toEqual(card);
  });

  it('fails closed on missing or malformed input', () => {
    expect(chatGateState()).toEqual(card);
    expect(chatGateState({ tier: 'pro' })).toEqual(card);
    expect(chatGateState({ entitlements: 'ai.assistant.chat' as unknown as string[] })).toEqual(card);
  });
});
