import { describe, expect, it } from 'vitest';
import { trialBannerState } from './trialStatus';
import type { SubscriptionMetadata } from '../types/user';

const NOW = new Date('2026-07-14T12:00:00Z');

function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}

function trialing(proExpiresAt: string | null): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('trialBannerState', () => {
  it('is visible without a warning when more than 3 days remain', () => {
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
    const state = trialBannerState(trialing(daysFromNow(1)), NOW);

    expect(state).toEqual({ visible: true, daysLeft: 1, warning: true, expired: false });
  });

  it('counts an expiry later today as 1 day left (ceil, not floor)', () => {
    const laterToday = new Date(NOW.getTime() + 2 * 60 * 60 * 1000).toISOString();
    const state = trialBannerState(trialing(laterToday), NOW);

    expect(state).toEqual({ visible: true, daysLeft: 1, warning: true, expired: false });
  });

  it('rounds a partial day up (36 hours remaining ⇒ 2 days)', () => {
    const in36Hours = new Date(NOW.getTime() + 36 * 60 * 60 * 1000).toISOString();
    const state = trialBannerState(trialing(in36Hours), NOW);

    expect(state.daysLeft).toBe(2);
    expect(state.warning).toBe(true);
  });

  it('reports an already-past expiry as visible, expired, and warning', () => {
    const state = trialBannerState(trialing(daysFromNow(-2)), NOW);

    expect(state).toEqual({ visible: true, daysLeft: 0, warning: true, expired: true });
  });

  it('reports expiry exactly now as expired', () => {
    const state = trialBannerState(trialing(NOW.toISOString()), NOW);

    expect(state).toEqual({ visible: true, daysLeft: 0, warning: true, expired: true });
  });

  it.each(['active', 'past_due', 'canceled', 'none', null, undefined])(
    'hides the banner when the subscription status is %s (not trialing)',
    (subscriptionStatus) => {
      const state = trialBannerState(
        { tier: 'pro', subscriptionStatus, proExpiresAt: daysFromNow(10) },
        NOW
      );

      expect(state).toEqual({ visible: false, daysLeft: 0, warning: false, expired: false });
    }
  );

  it('hides the banner for a free-tier subscription even with a future expiry', () => {
    const state = trialBannerState(
      { tier: 'free', subscriptionStatus: 'none', proExpiresAt: daysFromNow(10) },
      NOW
    );

    expect(state.visible).toBe(false);
  });

  it('hides the banner when a trialing subscription has no expiry', () => {
    expect(trialBannerState(trialing(null), NOW).visible).toBe(false);
    expect(
      trialBannerState({ tier: 'pro', subscriptionStatus: 'trialing' }, NOW).visible
    ).toBe(false);
  });

  it('hides the banner when the expiry is unparseable, without throwing', () => {
    for (const proExpiresAt of ['not-a-date', '', '   ', '2026-13-45T99:99:99Z']) {
      expect(() => trialBannerState(trialing(proExpiresAt), NOW)).not.toThrow();
      expect(trialBannerState(trialing(proExpiresAt), NOW).visible).toBe(false);
    }
  });

  it('hides the banner when the subscription itself is missing, without throwing', () => {
    expect(() => trialBannerState(null, NOW)).not.toThrow();
    expect(() => trialBannerState(undefined, NOW)).not.toThrow();
    expect(trialBannerState(null, NOW).visible).toBe(false);
    expect(trialBannerState(undefined, NOW).visible).toBe(false);
  });
});
