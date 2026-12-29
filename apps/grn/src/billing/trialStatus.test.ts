import { describe, expect, it } from 'vitest';
import type { SubscriptionMetadata } from '../types/user';
import { trialBannerState } from './trialStatus';

const NOW = new Date('2026-08-01T12:00:00Z');
const HIDDEN = { visible: false, daysLeft: 0, warning: false, expired: false };

function trial(proExpiresAt: string | null | undefined): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('trialBannerState', () => {
  it.each([
    ['ten days', '2026-08-11T12:00:00Z', 10, false],
    ['exactly four days', '2026-08-05T12:00:00Z', 4, false],
    ['a moment over three days', '2026-08-04T12:00:00.001Z', 4, false],
    ['exactly three days', '2026-08-04T12:00:00Z', 3, true],
    ['a day and a half', '2026-08-03T00:00:00Z', 2, true],
    ['later today', '2026-08-01T18:00:00Z', 1, true],
    ['one millisecond', '2026-08-01T12:00:00.001Z', 1, true],
  ])('counts %s left', (_label, proExpiresAt, daysLeft, warning) => {
    expect(trialBannerState(trial(proExpiresAt), NOW)).toEqual({
      visible: true,
      daysLeft,
      warning,
      expired: false,
    });
  });

  it.each([
    ['at the moment it ends', '2026-08-01T12:00:00Z'],
    ['an hour later', '2026-08-01T11:00:00Z'],
    ['a week later', '2026-07-25T12:00:00Z'],
  ])('reports a trial as expired %s', (_label, proExpiresAt) => {
    expect(trialBannerState(trial(proExpiresAt), NOW)).toEqual({
      visible: true,
      daysLeft: 0,
      warning: true,
      expired: true,
    });
  });

  it.each(['none', 'active', 'past_due', 'canceled', '', null, undefined])(
    'stays hidden while the status is %s',
    (subscriptionStatus) => {
      const subscription = { ...trial('2026-08-02T12:00:00Z'), subscriptionStatus };
      expect(trialBannerState(subscription, NOW)).toEqual(HIDDEN);
    }
  );

  it.each([null, undefined, '', 'soon', '2026-13-45T00:00:00Z'])(
    'stays hidden without a usable end date (%s)',
    (proExpiresAt) => {
      expect(trialBannerState(trial(proExpiresAt), NOW)).toEqual(HIDDEN);
    }
  );

  it('stays hidden without a subscription', () => {
    expect(trialBannerState(null, NOW)).toEqual(HIDDEN);
    expect(trialBannerState(undefined, NOW)).toEqual(HIDDEN);
  });

  it('reads the offset timestamps the API sends', () => {
    expect(trialBannerState(trial('2026-08-04T12:00:00.123456+00:00'), NOW).daysLeft).toBe(4);
  });
});
