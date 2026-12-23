import { describe, expect, it } from 'vitest';
import { checkoutSuccessState, unlockedFeatures } from './checkoutSuccess';

const free = { tier: 'free', entitlements: [] };

describe('checkoutSuccessState', () => {
  it('is success for paid tiers', () => {
    expect(
      checkoutSuccessState({ attempt: 1, maxAttempts: 5, entitlements: { tier: 'pro' } })
    ).toEqual({ phase: 'success', tier: 'pro' });
    expect(
      checkoutSuccessState({ attempt: 5, maxAttempts: 5, entitlements: { tier: 'supporter' } }).phase
    ).toBe('success');
  });

  it('keeps finishing while free with retries left, then falls back to support', () => {
    expect(checkoutSuccessState({ attempt: 2, maxAttempts: 5, entitlements: free }).phase).toBe(
      'finishing'
    );
    expect(checkoutSuccessState({ attempt: 5, maxAttempts: 5, entitlements: free }).phase).toBe(
      'support'
    );
  });

  it('treats errors as finishing until exhausted with no snapshot', () => {
    const error = new Error('boom');
    expect(checkoutSuccessState({ attempt: 2, maxAttempts: 5, error }).phase).toBe('finishing');
    expect(checkoutSuccessState({ attempt: 5, maxAttempts: 5, error }).phase).toBe('error');
    expect(checkoutSuccessState({ attempt: 5, maxAttempts: 5, entitlements: free, error }).phase).toBe(
      'support'
    );
  });
});

describe('unlockedFeatures', () => {
  it('maps Pro keys to links and ignores unknown keys', () => {
    const result = unlockedFeatures(['ai.copilot.weekly_grow_plan', 'unknown.key', 'ai.feed_insights.read']);
    expect(result.map((f) => f.entitlementKey)).toEqual([
      'ai.copilot.weekly_grow_plan',
      'ai.feed_insights.read',
    ]);
    expect(result.every((f) => f.href.startsWith('/'))).toBe(true);
    expect(unlockedFeatures([])).toEqual([]);
  });
});
