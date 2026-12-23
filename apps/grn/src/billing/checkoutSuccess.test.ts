import { describe, expect, it } from 'vitest';
import {
  checkoutSuccessState,
  unlockedFeatures,
} from './checkoutSuccess';
import type { EntitlementsResponse } from '../services/api';

function snapshot(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: {
      aiIsProOnly: true,
      freeRemindersDeterministicOnly: true,
    },
  };
}

describe('checkoutSuccessState', () => {
  it('returns success when the tier is pro', () => {
    const state = checkoutSuccessState({
      attempt: 1,
      maxAttempts: 5,
      entitlements: snapshot('pro'),
      error: null,
    });
    expect(state).toEqual({ phase: 'success', tier: 'pro' });
  });

  it('returns success when the tier is supporter', () => {
    const state = checkoutSuccessState({
      attempt: 1,
      maxAttempts: 5,
      entitlements: snapshot('supporter'),
      error: null,
    });
    expect(state).toEqual({ phase: 'success', tier: 'supporter' });
  });

  it('returns finishing when still free and attempts remain', () => {
    const state = checkoutSuccessState({
      attempt: 2,
      maxAttempts: 5,
      entitlements: snapshot('free'),
      error: null,
    });
    expect(state).toEqual({ phase: 'finishing', tier: 'free' });
  });

  it('returns support when still free at the last attempt', () => {
    const state = checkoutSuccessState({
      attempt: 5,
      maxAttempts: 5,
      entitlements: snapshot('free'),
      error: null,
    });
    expect(state).toEqual({ phase: 'support', tier: 'free' });
  });

  it('returns finishing on an error while retries remain', () => {
    const state = checkoutSuccessState({
      attempt: 2,
      maxAttempts: 5,
      entitlements: null,
      error: new Error('Network error'),
    });
    expect(state).toEqual({ phase: 'finishing', tier: 'free' });
  });

  it('returns error when retries are exhausted with no snapshot', () => {
    const state = checkoutSuccessState({
      attempt: 5,
      maxAttempts: 5,
      entitlements: null,
      error: new Error('Network error'),
    });
    expect(state).toEqual({ phase: 'error', tier: 'free' });
  });

  it('returns finishing before the first check', () => {
    const state = checkoutSuccessState({
      attempt: 0,
      maxAttempts: 5,
      entitlements: null,
      error: null,
    });
    expect(state).toEqual({ phase: 'finishing', tier: 'free' });
  });
});

describe('unlockedFeatures', () => {
  it('maps all Pro entitlement keys to feature links', () => {
    const features = unlockedFeatures([
      'ai.copilot.weekly_grow_plan',
      'ai.copilot.garden_review',
      'ai.feed_insights.read',
      'agent.tasks.automation',
      'pro.analytics.read',
    ]);
    expect(features).toHaveLength(5);
    expect(features.map((f) => f.entitlementKey)).toEqual([
      'ai.copilot.weekly_grow_plan',
      'ai.copilot.garden_review',
      'ai.feed_insights.read',
      'agent.tasks.automation',
      'pro.analytics.read',
    ]);
  });

  it('produces the correct labels and hrefs', () => {
    const features = unlockedFeatures(['ai.copilot.weekly_grow_plan']);
    expect(features).toEqual([
      {
        entitlementKey: 'ai.copilot.weekly_grow_plan',
        label: 'Weekly grow plan',
        href: '/garden/plan/recommendations',
      },
    ]);
  });

  it('produces no links for free-tier keys', () => {
    const features = unlockedFeatures([
      'core.discovery',
      'core.listings.write',
      'reminders.deterministic.schedule',
    ]);
    expect(features).toHaveLength(0);
  });

  it('produces no links for unknown keys', () => {
    const features = unlockedFeatures(['some.unknown.key']);
    expect(features).toHaveLength(0);
  });

  it('returns an empty array for an empty list', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });

  it('skips unknown keys while keeping known ones', () => {
    const features = unlockedFeatures([
      'core.discovery',
      'ai.copilot.weekly_grow_plan',
      'some.unknown.key',
      'pro.analytics.read',
    ]);
    expect(features).toHaveLength(2);
    expect(features.map((f) => f.entitlementKey)).toEqual([
      'ai.copilot.weekly_grow_plan',
      'pro.analytics.read',
    ]);
  });
});
