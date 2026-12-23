import { describe, expect, it } from 'vitest';
import { checkoutSuccessState, unlockedFeatures } from './checkoutSuccess';

describe('checkoutSuccessState', () => {
  it('succeeds for paid tiers', () => {
    expect(checkoutSuccessState({ attempt: 1, maxAttempts: 5, entitlements: { tier: 'pro' } })).toEqual({ phase: 'success', tier: 'pro' });
    expect(checkoutSuccessState({ attempt: 1, maxAttempts: 5, entitlements: { tier: 'supporter' } }).phase).toBe('success');
  });
  it('keeps finishing while free with retries left', () => {
    expect(checkoutSuccessState({ attempt: 4, maxAttempts: 5, entitlements: { tier: 'free' } }).phase).toBe('finishing');
  });
  it('falls back to support when still free at max attempts', () => {
    expect(checkoutSuccessState({ attempt: 5, maxAttempts: 5, entitlements: { tier: 'free' } }).phase).toBe('support');
  });
  it('treats errors as finishing until exhausted, then error', () => {
    expect(checkoutSuccessState({ attempt: 2, maxAttempts: 5, entitlements: null, error: new Error('x') }).phase).toBe('finishing');
    expect(checkoutSuccessState({ attempt: 5, maxAttempts: 5, entitlements: null, error: new Error('x') }).phase).toBe('error');
  });
});

describe('unlockedFeatures', () => {
  it('maps Pro keys to links and ignores unknown keys', () => {
    const result = unlockedFeatures(['ai.copilot.weekly_grow_plan', 'pro.analytics.read', 'free.reminders']);
    expect(result.map((f) => f.entitlementKey)).toEqual(['ai.copilot.weekly_grow_plan', 'pro.analytics.read']);
    expect(result.every((f) => f.href.startsWith('/'))).toBe(true);
  });
  it('returns empty for none', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });
});
