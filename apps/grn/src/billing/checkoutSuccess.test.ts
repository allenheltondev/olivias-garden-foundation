import { describe, expect, it } from 'vitest';
import {
  checkoutSuccessState,
  isPaidTier,
  unlockedFeatures,
} from './checkoutSuccess';

const PRO_ENTITLEMENTS = [
  'core.discovery',
  'reminders.deterministic.schedule',
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
];

const FREE_ENTITLEMENTS = [
  'core.discovery',
  'core.listings.write',
  'reminders.deterministic.schedule',
];

describe('isPaidTier', () => {
  it('treats supporter and pro as paid', () => {
    expect(isPaidTier('supporter')).toBe(true);
    expect(isPaidTier('pro')).toBe(true);
  });

  it('treats free and unknown tiers as not paid', () => {
    expect(isPaidTier('free')).toBe(false);
    expect(isPaidTier('')).toBe(false);
    expect(isPaidTier('enterprise')).toBe(false);
  });
});

describe('checkoutSuccessState', () => {
  it('confirms success immediately when entitlements are already Pro', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: { tier: 'pro', entitlements: PRO_ENTITLEMENTS },
        error: null,
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
  });

  it('confirms success for a supporter tier', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: { tier: 'supporter', entitlements: PRO_ENTITLEMENTS },
        error: null,
      })
    ).toEqual({ phase: 'success', tier: 'supporter' });
  });

  it('keeps finishing while a free snapshot has retries remaining', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: { tier: 'free', entitlements: FREE_ENTITLEMENTS },
        error: null,
      })
    ).toEqual({ phase: 'finishing', tier: 'free' });
  });

  it('falls back to support when still free at the last attempt', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: { tier: 'free', entitlements: FREE_ENTITLEMENTS },
        error: null,
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('keeps finishing when checks error but retries remain', () => {
    expect(
      checkoutSuccessState({
        attempt: 2,
        maxAttempts: 5,
        entitlements: null,
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'finishing', tier: null });
  });

  it('becomes error only when retries are exhausted with no snapshot', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: null,
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'error', tier: null });
  });

  it('keeps a free snapshot as support even if later checks error', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: { tier: 'free', entitlements: FREE_ENTITLEMENTS },
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('reports finishing before the first check settles', () => {
    expect(
      checkoutSuccessState({
        attempt: 0,
        maxAttempts: 5,
        entitlements: null,
        error: null,
      })
    ).toEqual({ phase: 'finishing', tier: null });
  });
});

describe('unlockedFeatures', () => {
  it('maps every Pro entitlement key to a labeled link', () => {
    const features = unlockedFeatures(PRO_ENTITLEMENTS);
    expect(features.map((feature) => feature.entitlementKey)).toEqual([
      'ai.copilot.weekly_grow_plan',
      'ai.copilot.garden_review',
      'ai.feed_insights.read',
      'agent.tasks.automation',
      'pro.analytics.read',
    ]);
    for (const feature of features) {
      expect(feature.label.length).toBeGreaterThan(0);
      expect(feature.href.startsWith('/')).toBe(true);
    }
  });

  it('produces no links for free-tier keys', () => {
    expect(unlockedFeatures(FREE_ENTITLEMENTS)).toEqual([]);
  });

  it('produces no links for unknown keys', () => {
    expect(unlockedFeatures(['core.discovery', 'something.else'])).toEqual([]);
  });

  it('produces no links for an empty list', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });

  it('only includes the granted Pro features', () => {
    expect(unlockedFeatures(['ai.feed_insights.read', 'core.discovery'])).toEqual([
      { entitlementKey: 'ai.feed_insights.read', label: 'Feed insights', href: '/share/find' },
    ]);
  });
});
