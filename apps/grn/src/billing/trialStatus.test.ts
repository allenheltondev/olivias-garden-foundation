import { describe, expect, it } from 'vitest';
import { trialBannerState } from './trialStatus';
import type { TrialBannerSubscription } from './trialStatus';

const NOW = new Date('2026-07-14T12:00:00Z');

function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}

function trialing(proExpiresAt?: string | null): TrialBannerSubscription {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('trialBannerState', () => {
  it('hides the banner when the subscription is not trialing', () => {
    for (const subscriptionStatus of ['active', 'none', 'past_due', 'canceled', null, undefined]) {
      const state = trialBannerState(
        { tier: 'pro', subscriptionStatus, proExpiresAt: daysFromNow(10) },
        NOW
      );
      expect(state).toEqual({ visible: false, daysLeft: 0, warning: false, expired: false });
    }
  });

  it('hides the banner when the subscription is missing entirely', () => {
    expect(trialBannerState(null, NOW).visible).toBe(false);
    expect(trialBannerState(undefined, NOW).visible).toBe(false);
  });

  it('hides the banner when a trialing subscription has no expiry', () => {
    expect(trialBannerState(trialing(null), NOW).visible).toBe(false);
    expect(trialBannerState(trialing(undefined), NOW).visible).toBe(false);
    expect(trialBannerState(trialing(''), NOW).visible).toBe(false);
  });

  it('hides the banner when the expiry cannot be parsed, without throwing', () => {
    expect(trialBannerState(trialing('not-a-date'), NOW).visible).toBe(false);
    expect(trialBannerState(trialing('2026-13-45T99:99:99Z'), NOW).visible).toBe(false);
  });

  it('shows the days left without warning when more than 3 days remain', () => {
    const state = trialBannerState(trialing(daysFromNow(10)), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 10, warning: false, expired: false });
  });

  it('does not warn at exactly 4 days left', () => {
    const state = trialBannerState(trialing(daysFromNow(4)), NOW);
    expect(state.visible).toBe(true);
    expect(state.daysLeft).toBe(4);
    expect(state.warning).toBe(false);
  });

  it('warns at exactly 3 days left', () => {
    const state = trialBannerState(trialing(daysFromNow(3)), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 3, warning: true, expired: false });
  });

  it('warns inside the last 3 days', () => {
    const state = trialBannerState(trialing(daysFromNow(2)), NOW);
    expect(state.warning).toBe(true);
    expect(state.expired).toBe(false);
  });

  it('counts an expiry later today as 1 day left', () => {
    const laterToday = new Date(NOW.getTime() + 5 * 60 * 60 * 1000).toISOString();
    const state = trialBannerState(trialing(laterToday), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 1, warning: true, expired: false });
  });

  it('reports an expired trial as visible with zero days left and warning', () => {
    const state = trialBannerState(trialing(daysFromNow(-1)), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 0, warning: true, expired: true });
  });

  it('treats an expiry exactly at now as expired', () => {
    const state = trialBannerState(trialing(NOW.toISOString()), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 0, warning: true, expired: true });
  });
});
