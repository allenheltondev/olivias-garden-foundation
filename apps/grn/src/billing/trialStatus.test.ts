import { describe, expect, it } from 'vitest';
import type { SubscriptionMetadata } from '../types/user';
import { trialBannerState } from './trialStatus';

const NOW = new Date('2027-01-05T15:00:00Z');
const HIDDEN = { visible: false, daysLeft: 0, warning: false, expired: false };

function trial(proExpiresAt: string | null | undefined): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('trialBannerState', () => {
  it.each([
    ['later today', '2027-01-05T23:00:00Z', 1, true],
    ['a millisecond from now', '2027-01-05T15:00:00.001Z', 1, true],
    ['exactly a day away', '2027-01-06T15:00:00Z', 1, true],
    ['just over a day away', '2027-01-06T15:00:00.001Z', 2, true],
    ['exactly three days away', '2027-01-08T15:00:00Z', 3, true],
    ['just over three days away', '2027-01-08T15:00:00.001Z', 4, false],
    ['exactly four days away', '2027-01-09T15:00:00Z', 4, false],
    ['two weeks away', '2027-01-19T15:00:00Z', 14, false],
  ])('counts a trial that ends %s', (_when, proExpiresAt, daysLeft, warning) => {
    expect(trialBannerState(trial(proExpiresAt), NOW)).toEqual({
      visible: true,
      daysLeft,
      warning,
      expired: false,
    });
  });

  it.each([
    ['right now', '2027-01-05T15:00:00Z'],
    ['earlier today', '2027-01-05T14:00:00Z'],
    ['last month', '2026-12-05T15:00:00Z'],
  ])('reports a trial that ended %s as expired', (_when, proExpiresAt) => {
    // toEqual tells 0 from -0, which rounding up a small negative would give.
    expect(trialBannerState(trial(proExpiresAt), NOW)).toEqual({
      visible: true,
      daysLeft: 0,
      warning: true,
      expired: true,
    });
  });

  it('reads the timestamp format GET /me sends', () => {
    expect(trialBannerState(trial('2027-01-12T00:00:00.123456+00:00'), NOW).daysLeft).toBe(7);
  });

  it.each([null, undefined, '', 'soon', '2027-13-45'])(
    'stays hidden when the end date is %s',
    (proExpiresAt) => {
      expect(trialBannerState(trial(proExpiresAt), NOW)).toEqual(HIDDEN);
    }
  );

  it.each(['none', 'active', 'past_due', 'canceled', null, undefined])(
    'stays hidden while the subscription is %s',
    (subscriptionStatus) => {
      const subscription: SubscriptionMetadata = {
        tier: 'pro',
        subscriptionStatus,
        proExpiresAt: '2027-01-06T15:00:00Z',
      };
      expect(trialBannerState(subscription, NOW)).toEqual(HIDDEN);
    }
  );

  it.each([null, undefined])('stays hidden without a subscription (%s)', (subscription) => {
    expect(trialBannerState(subscription, NOW)).toEqual(HIDDEN);
  });
});
