import { describe, expect, it } from 'vitest';
import { trialBannerState } from './trialStatus';

const NOW = new Date('2026-01-15T12:00:00Z');

function trialing(proExpiresAt: string | null | undefined) {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('trialBannerState', () => {
  it('hides the banner when the subscription is not trialing', () => {
    for (const status of ['active', 'none', 'past_due', 'canceled', null, undefined]) {
      const state = trialBannerState(
        { tier: 'pro', subscriptionStatus: status, proExpiresAt: '2026-02-01T00:00:00Z' },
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
  });

  it('hides the banner when the expiry is unparseable, without throwing', () => {
    expect(() => trialBannerState(trialing('not-a-date'), NOW)).not.toThrow();
    expect(trialBannerState(trialing('not-a-date'), NOW).visible).toBe(false);
  });

  it('shows the days left without a warning when more than 3 days remain', () => {
    // 10 days out exactly.
    const state = trialBannerState(trialing('2026-01-25T12:00:00Z'), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 10, warning: false, expired: false });
  });

  it('counts an expiry later today as 1 day left', () => {
    const state = trialBannerState(trialing('2026-01-15T18:00:00Z'), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 1, warning: true, expired: false });
  });

  it('warns at exactly 3 days left', () => {
    const state = trialBannerState(trialing('2026-01-18T12:00:00Z'), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 3, warning: true, expired: false });
  });

  it('does not warn at 4 days left', () => {
    const state = trialBannerState(trialing('2026-01-19T12:00:00Z'), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 4, warning: false, expired: false });
  });

  it('rounds a partial day up, so 3 days and 1 hour left counts as 4', () => {
    const state = trialBannerState(trialing('2026-01-18T13:00:00Z'), NOW);
    expect(state.daysLeft).toBe(4);
    expect(state.warning).toBe(false);
  });

  it('keeps the banner visible with expired state once the expiry has passed', () => {
    const state = trialBannerState(trialing('2026-01-14T12:00:00Z'), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 0, warning: true, expired: true });
  });

  it('treats an expiry exactly at now as expired', () => {
    const state = trialBannerState(trialing('2026-01-15T12:00:00Z'), NOW);
    expect(state).toEqual({ visible: true, daysLeft: 0, warning: true, expired: true });
  });

  it('never throws for an invalid now', () => {
    expect(() => trialBannerState(trialing('2026-02-01T00:00:00Z'), new Date('invalid'))).not.toThrow();
    expect(trialBannerState(trialing('2026-02-01T00:00:00Z'), new Date('invalid')).visible).toBe(false);
  });
});
