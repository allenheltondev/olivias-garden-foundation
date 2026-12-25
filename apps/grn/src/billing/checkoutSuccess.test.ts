import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_SUCCESS_MAX_ATTEMPTS,
  checkoutSuccessState,
  isPaidTier,
  tierLabel,
  unlockedFeatures,
} from './checkoutSuccess';

const MAX = CHECKOUT_SUCCESS_MAX_ATTEMPTS;

describe('checkoutSuccessState', () => {
  it('confirms the upgrade on the first check when the tier is already paid', () => {
    expect(
      checkoutSuccessState({ attempt: 1, maxAttempts: MAX, entitlements: { tier: 'pro' } })
    ).toEqual({ phase: 'success', tier: 'pro' });
    expect(
      checkoutSuccessState({ attempt: 1, maxAttempts: MAX, entitlements: { tier: 'supporter' } })
    ).toEqual({ phase: 'success', tier: 'supporter' });
  });

  it('keeps finishing while the tier is still free and retries remain', () => {
    for (let attempt = 1; attempt < MAX; attempt += 1) {
      expect(
        checkoutSuccessState({ attempt, maxAttempts: MAX, entitlements: { tier: 'free' } })
      ).toEqual({ phase: 'finishing', tier: 'free' });
    }
  });

  it('shows the support fallback once a free tier survives every attempt', () => {
    expect(
      checkoutSuccessState({ attempt: MAX, maxAttempts: MAX, entitlements: { tier: 'free' } })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('keeps finishing after a failed check while retries remain', () => {
    expect(
      checkoutSuccessState({ attempt: 2, maxAttempts: MAX, entitlements: null, error: new Error('offline') })
    ).toEqual({ phase: 'finishing', tier: null });
  });

  it('becomes error only when retries are exhausted with no snapshot', () => {
    expect(
      checkoutSuccessState({ attempt: MAX, maxAttempts: MAX, entitlements: null, error: new Error('offline') })
    ).toEqual({ phase: 'error', tier: null });
  });

  it('uses an earlier snapshot when a later check failed', () => {
    expect(
      checkoutSuccessState({
        attempt: 3,
        maxAttempts: MAX,
        entitlements: { tier: 'free' },
        error: new Error('offline'),
      })
    ).toEqual({ phase: 'finishing', tier: 'free' });
    expect(
      checkoutSuccessState({
        attempt: MAX,
        maxAttempts: MAX,
        entitlements: { tier: 'pro' },
        error: new Error('offline'),
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
  });

  it('does not treat an unknown tier as paid', () => {
    expect(
      checkoutSuccessState({ attempt: 1, maxAttempts: MAX, entitlements: { tier: 'legacy' } })
    ).toEqual({ phase: 'finishing', tier: 'legacy' });
  });
});

describe('isPaidTier and tierLabel', () => {
  it('treats supporter and pro as paid only', () => {
    expect(isPaidTier('supporter')).toBe(true);
    expect(isPaidTier('pro')).toBe(true);
    expect(isPaidTier('free')).toBe(false);
    expect(isPaidTier(null)).toBe(false);
    expect(isPaidTier(undefined)).toBe(false);
  });

  it('labels known tiers and falls back to the raw tier name', () => {
    expect(tierLabel('pro')).toBe('Pro');
    expect(tierLabel('supporter')).toBe('Supporter');
    expect(tierLabel('mystery')).toBe('mystery');
  });
});

describe('unlockedFeatures', () => {
  it('links every Pro entitlement to an app route, in display order', () => {
    const features = unlockedFeatures([
      'pro.analytics.read',
      'agent.tasks.automation',
      'ai.feed_insights.read',
      'ai.copilot.garden_review',
      'ai.copilot.weekly_grow_plan',
    ]);

    expect(features).toEqual([
      {
        entitlementKey: 'ai.copilot.weekly_grow_plan',
        label: 'Weekly grow plan',
        href: '/garden/plan/recommendations',
      },
      { entitlementKey: 'ai.copilot.garden_review', label: 'Garden review', href: '/garden' },
      { entitlementKey: 'ai.feed_insights.read', label: 'Feed insights', href: '/share/find' },
      { entitlementKey: 'agent.tasks.automation', label: 'Agent tasks', href: '/settings' },
      { entitlementKey: 'pro.analytics.read', label: 'Pro analytics', href: '/settings' },
    ]);
    for (const feature of features) {
      expect(feature.href.startsWith('/')).toBe(true);
    }
  });

  it('produces no links for free or unknown entitlements', () => {
    expect(
      unlockedFeatures(['core.discovery', 'reminders.deterministic.manage', 'made.up.key'])
    ).toEqual([]);
  });

  it('returns an empty list when the grower has no entitlements', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });
});
