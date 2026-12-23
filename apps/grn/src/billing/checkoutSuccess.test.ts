import { describe, expect, it } from 'vitest';
import type { EntitlementsResponse } from '../services/api';
import { checkoutSuccessState, unlockedFeatures } from './checkoutSuccess';

function snapshot(tier: string, entitlements: string[] = []): EntitlementsResponse {
  return {
    tier,
    entitlementsVersion: 'v1',
    entitlements,
    policy: { aiIsProOnly: true, freeRemindersDeterministicOnly: true },
  };
}

const PRO_ENTITLEMENTS = [
  'core.discovery',
  'ai.copilot.weekly_grow_plan',
  'ai.copilot.garden_review',
  'ai.feed_insights.read',
  'agent.tasks.automation',
  'pro.analytics.read',
];

describe('checkoutSuccessState', () => {
  it('confirms success on the first check when entitlements are already Pro', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: snapshot('pro', PRO_ENTITLEMENTS),
        error: null,
      })
    ).toEqual({ phase: 'success', tier: 'pro' });
  });

  it('treats the supporter tier as paid', () => {
    expect(
      checkoutSuccessState({
        attempt: 1,
        maxAttempts: 5,
        entitlements: snapshot('supporter'),
        error: null,
      })
    ).toEqual({ phase: 'success', tier: 'supporter' });
  });

  it('stays finishing while the webhook has not landed and retries remain', () => {
    expect(
      checkoutSuccessState({
        attempt: 2,
        maxAttempts: 5,
        entitlements: snapshot('free'),
        error: null,
      })
    ).toEqual({ phase: 'finishing', tier: 'free' });
  });

  it('falls back to support when the tier is still free after the last attempt', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: snapshot('free'),
        error: null,
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('keeps finishing when a check fails but retries remain', () => {
    expect(
      checkoutSuccessState({
        attempt: 2,
        maxAttempts: 5,
        entitlements: null,
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'finishing', tier: null });
  });

  it('shows error only when attempts are exhausted with no snapshot', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: null,
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'error', tier: null });
  });

  it('keeps the free snapshot outcome when a later check fails after a success', () => {
    expect(
      checkoutSuccessState({
        attempt: 5,
        maxAttempts: 5,
        entitlements: snapshot('free'),
        error: new Error('network down'),
      })
    ).toEqual({ phase: 'support', tier: 'free' });
  });

  it('is finishing before the first check completes', () => {
    expect(
      checkoutSuccessState({ attempt: 0, maxAttempts: 5, entitlements: null, error: null })
    ).toEqual({ phase: 'finishing', tier: null });
  });
});

describe('unlockedFeatures', () => {
  it('maps every Pro entitlement key to a label and an existing app route', () => {
    expect(unlockedFeatures(PRO_ENTITLEMENTS)).toEqual([
      {
        entitlementKey: 'ai.copilot.weekly_grow_plan',
        label: 'Weekly grow plan',
        href: '/garden/plan/recommendations',
      },
      { entitlementKey: 'ai.copilot.garden_review', label: 'Garden review', href: '/garden' },
      { entitlementKey: 'ai.feed_insights.read', label: 'Feed insights', href: '/share/find' },
      { entitlementKey: 'agent.tasks.automation', label: 'Agent tasks', href: '/today/reminders' },
      { entitlementKey: 'pro.analytics.read', label: 'Pro analytics', href: '/' },
    ]);
  });

  it('skips free and unknown keys', () => {
    expect(
      unlockedFeatures(['core.discovery', 'reminders.deterministic.manage', 'unknown.key'])
    ).toEqual([]);
  });

  it('returns an empty list when no entitlements are present', () => {
    expect(unlockedFeatures([])).toEqual([]);
  });
});
