import { describe, expect, it } from 'vitest';
import { checkoutSuccessState, unlockedFeatures } from './checkoutSuccess';

const free = { tier: 'free' };

describe('checkoutSuccessState', () => {
  it('is success for paid tiers', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: { tier: 'pro' },
        error: null,
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: { tier: 'supporter' },
        error: null,
      }).phase
    ).toBe('success');
  });
  it('keeps finishing while free with retries left', () => {
    expect(
      checkoutSuccessState({
        attempt: 4,
        maxAttempts: 5,
        entitlements: free,
        error: null,
      }).phase
    ).toBe('finishing');
  });
  it('falls back to support when still free after retries', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: free,
        error: null,
      }).phase
    ).toBe('support');
  });
  it('keeps finishing on errors while retries remain, then errors', () => {
    expect(
      checkoutSuccessState({
        attempt: 2,
        maxAttempts: 5,
        entitlements: null,
        error: new Error('x'),
      }).phase
    ).toBe('finishing');
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: null,
        error: new Error('x'),
      }).phase
    ).toBe('error');
  });
});

describe('unlockedFeatures', () => {
  it('maps pro keys to links and ignores unknown keys', () => {
    const result = unlockedFeatures(['ai.copilot.weekly_grow_plan', 'nope', 'pro.analytics.read']);
    expect(result.map((f) => f.entitlementKey)).toEqual([
      'ai.copilot.weekly_grow_plan',
      'pro.analytics.read',
    ]);
    expect(result.every((f) => f.href.startsWith('/'))).toBe(true);
  });
  it('returns empty for empty input', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });
});
