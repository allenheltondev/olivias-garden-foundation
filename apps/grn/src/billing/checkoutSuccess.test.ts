import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_SUCCESS_MAX_ATTEMPTS,
  checkoutSuccessState,
  tierLabel,
  unlockedFeatures,
} from './checkoutSuccess';

const MAX = CHECKOUT_SUCCESS_MAX_ATTEMPTS;

describe('checkoutSuccessState', () => {
  it('reports success on the first check when the grower is already Pro', () => {
    expect(checkoutSuccessState({ attempt: 1, maxAttempts: MAX, entitlements: { tier: 'pro' } })).toEqual({
      phase: 'success',
      tier: 'pro',
    });
  });

  it('treats supporter as a paid tier', () => {
    expect(
      checkoutSuccessState({ attempt: 2, maxAttempts: MAX, entitlements: { tier: 'supporter' } })
    ).toEqual({ phase: 'success', tier: 'supporter' });
  });

  it('keeps finishing while a free snapshot is returned and retries remain', () => {
    expect(checkoutSuccessState({ attempt: 1, maxAttempts: MAX, entitlements: { tier: 'free' } })).toEqual({
      phase: 'finishing',
      tier: 'free',
    });
    expect(
      checkoutSuccessState({ attempt: MAX - 1, maxAttempts: MAX, entitlements: { tier: 'free' } })
    ).toEqual({ phase: 'finishing', tier: 'free' });
  });

  it('falls back to support when still free after the final attempt', () => {
    expect(checkoutSuccessState({ attempt: MAX, maxAttempts: MAX, entitlements: { tier: 'free' } })).toEqual({
      phase: 'support',
      tier: 'free',
    });
  });

  it('keeps finishing on check errors while retries remain', () => {
    expect(
      checkoutSuccessState({ attempt: 1, maxAttempts: MAX, entitlements: null, error: new Error('network') })
    ).toEqual({ phase: 'finishing', tier: null });
  });

  it('reports error when retries are exhausted with no snapshot', () => {
    expect(
      checkoutSuccessState({ attempt: MAX, maxAttempts: MAX, entitlements: null, error: new Error('network') })
    ).toEqual({ phase: 'error', tier: null });
  });

  it('reports support, not error, when exhausted after an earlier snapshot', () => {
    expect(
      checkoutSuccessState({
        attempt: MAX,
        maxAttempts: MAX,
        entitlements: { tier: 'free' },
        error: new Error('network'),
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('keeps a paid snapshot as success even if the latest check failed', () => {
    expect(
      checkoutSuccessState({
        attempt: 3,
        maxAttempts: MAX,
        entitlements: { tier: 'pro' },
        error: new Error('network'),
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
  });

  it('starts in finishing before any check has completed', () => {
    expect(checkoutSuccessState({ attempt: 0, maxAttempts: MAX, entitlements: null })).toEqual({
      phase: 'finishing',
      tier: null,
    });
  });
});

describe('unlockedFeatures', () => {
  it('returns every Pro feature in a stable order with links', () => {
    const features = unlockedFeatures([
      'pro.analytics.read',
      'agent.tasks.automation',
      'ai.feed_insights.read',
      'ai.copilot.garden_review',
      'ai.copilot.weekly_grow_plan',
    ]);

    expect(features.map((feature) => feature.entitlementKey)).toEqual([
      'ai.copilot.weekly_grow_plan',
      'ai.copilot.garden_review',
      'ai.feed_insights.read',
      'agent.tasks.automation',
      'pro.analytics.read',
    ]);
    for (const feature of features) {
      expect(feature.label).toEqual(expect.any(String));
      expect(feature.href.startsWith('/')).toBe(true);
    }
  });

  it('produces no links for free-tier or unknown keys', () => {
    expect(unlockedFeatures(['core.discovery', 'reminders.deterministic.schedule', 'unknown.key'])).toEqual([]);
  });

  it('returns only the Pro features held when keys are mixed', () => {
    expect(unlockedFeatures(['core.discovery', 'ai.feed_insights.read']).map((f) => f.entitlementKey)).toEqual([
      'ai.feed_insights.read',
    ]);
  });

  it('returns an empty list for an empty entitlement set', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });
});

describe('tierLabel', () => {
  it('names paid tiers for people', () => {
    expect(tierLabel('pro')).toBe('Pro');
    expect(tierLabel('supporter')).toBe('Supporter');
  });
});
