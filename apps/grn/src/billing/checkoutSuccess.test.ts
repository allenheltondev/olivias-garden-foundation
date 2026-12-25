import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_MAX_ATTEMPTS,
  checkoutSuccessState,
  tierLabel,
  unlockedFeatures,
} from './checkoutSuccess';

const FREE_KEYS = ['core.discovery', 'reminders.deterministic.schedule'];
const PRO_KEYS = [
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
];

function snapshot(tier: string, keys: string[] = []) {
  return { tier, entitlements: keys };
}

describe('checkoutSuccessState', () => {
  it('confirms a paid tier on the first check', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('pro', [...FREE_KEYS, ...PRO_KEYS]),
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
  });

  it('treats supporter as a paid tier too', () => {
    expect(
      checkoutSuccessState({
        attempt: 2,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('supporter'),
      })
    ).toEqual({ phase: 'success', tier: 'supporter' });
  });

  it('keeps finishing while a free tier still has retries left', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('free', FREE_KEYS),
      })
    ).toEqual({ phase: 'finishing', tier: 'free' });

    expect(
      checkoutSuccessState({
        attempt: CHECKOUT_MAX_ATTEMPTS - 1,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('free', FREE_KEYS),
      })
    ).toEqual({ phase: 'finishing', tier: 'free' });
  });

  it('falls back to support when a free tier is still showing after the last retry', () => {
    expect(
      checkoutSuccessState({
        attempt: CHECKOUT_MAX_ATTEMPTS,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('free', FREE_KEYS),
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('keeps finishing after a failed check while retries remain', () => {
    expect(
      checkoutSuccessState({
        attempt: 2,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: null,
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'finishing', tier: null });
  });

  it('shows error only when retries are exhausted with no snapshot', () => {
    expect(
      checkoutSuccessState({
        attempt: CHECKOUT_MAX_ATTEMPTS,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: null,
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'error', tier: null });
  });

  it('uses the last good snapshot for support when a later check failed', () => {
    expect(
      checkoutSuccessState({
        attempt: CHECKOUT_MAX_ATTEMPTS,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('free', FREE_KEYS),
        error: new Error('timeout'),
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('still confirms a paid tier even if the latest check failed', () => {
    expect(
      checkoutSuccessState({
        attempt: 3,
        maxAttempts: CHECKOUT_MAX_ATTEMPTS,
        entitlements: snapshot('pro', PRO_KEYS),
        error: new Error('timeout'),
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
  });
});

describe('unlockedFeatures', () => {
  it('lists every Pro feature the grower has, with an app route for each', () => {
    const features = unlockedFeatures(PRO_KEYS);

    expect(features).toEqual([
      {
        entitlementKey: 'ai.copilot.weekly_grow_plan',
        label: 'Weekly grow plan',
        href: '/garden/plan/recommendations',
      },
      { entitlementKey: 'ai.copilot.garden_review', label: 'Garden review', href: '/garden' },
      { entitlementKey: 'ai.feed_insights.read', label: 'Feed insights', href: '/share/find' },
      {
        entitlementKey: 'agent.tasks.automation',
        label: 'Agent tasks',
        href: '/settings/api-keys',
      },
      {
        entitlementKey: 'pro.analytics.read',
        label: 'Pro analytics',
        href: '/settings/api-keys/reference',
      },
    ]);
  });

  it('produces no links for free or unknown keys', () => {
    expect(unlockedFeatures(FREE_KEYS)).toEqual([]);
    expect(unlockedFeatures(['made.up.key'])).toEqual([]);
  });

  it('returns an empty list when there are no entitlements', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });

  it('only includes the Pro features that were granted', () => {
    expect(unlockedFeatures(['core.discovery', 'pro.analytics.read']).map((f) => f.entitlementKey))
      .toEqual(['pro.analytics.read']);
  });
});

describe('tierLabel', () => {
  it('names the paid tiers for people', () => {
    expect(tierLabel('pro')).toBe('Pro');
    expect(tierLabel('supporter')).toBe('Supporter');
  });

  it('falls back to the raw label for anything unexpected', () => {
    expect(tierLabel('gold')).toBe('gold');
  });
});
