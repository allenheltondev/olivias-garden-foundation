import { describe, expect, it } from 'vitest';
import type { SubscriptionMetadata } from '../types/user';
import { trialBannerState } from './trialStatus';

const NOW = new Date('2027-01-10T12:00:00Z');
const HIDDEN = { visible: false, daysLeft: 0, warning: false, expired: false };

function trialEnding(proExpiresAt: string | null | undefined): SubscriptionMetadata {
  return { tier: 'pro', subscriptionStatus: 'trialing', proExpiresAt };
}

describe('trialBannerState', () => {
  it.each([
    ['later today', '2027-01-10T18:00:00Z', 1, true],
    ['in exactly a day', '2027-01-11T12:00:00Z', 1, true],
    ['in a day and a bit', '2027-01-11T12:00:01Z', 2, true],
    ['in exactly 3 days', '2027-01-13T12:00:00Z', 3, true],
    ['in just over 3 days', '2027-01-13T12:00:01Z', 4, false],
    ['in exactly 4 days', '2027-01-14T12:00:00Z', 4, false],
    ['in two weeks', '2027-01-24T12:00:00Z', 14, false],
  ])('counts a trial ending %s', (_when, proExpiresAt, daysLeft, warning) => {
    expect(trialBannerState(trialEnding(proExpiresAt), NOW)).toEqual({
      visible: true,
      daysLeft,
      warning,
      expired: false,
    });
  });

  it.each([
    ['this instant', '2027-01-10T12:00:00Z'],
    ['an hour ago', '2027-01-10T11:00:00Z'],
    ['last month', '2026-12-10T12:00:00Z'],
  ])('reports a trial that ended %s as expired', (_when, proExpiresAt) => {
    expect(trialBannerState(trialEnding(proExpiresAt), NOW)).toEqual({
      visible: true,
      daysLeft: 0,
      warning: true,
      expired: true,
    });
  });

  it('reads the offset format the API sends', () => {
    expect(trialBannerState(trialEnding('2027-01-15T12:00:00+00:00'), NOW).daysLeft).toBe(5);
  });

  it.each(['none', 'active', 'past_due', 'canceled', null, undefined])(
    'hides when the status is %s',
    (subscriptionStatus) => {
      const subscription = { ...trialEnding('2027-01-12T12:00:00Z'), subscriptionStatus };
      expect(trialBannerState(subscription, NOW)).toEqual(HIDDEN);
    }
  );

  it.each([null, undefined, '', 'not a date'])(
    'hides rather than guessing when the end date is %s',
    (proExpiresAt) => {
      expect(trialBannerState(trialEnding(proExpiresAt), NOW)).toEqual(HIDDEN);
    }
  );

  it.each([null, undefined])('hides when the subscription is %s', (subscription) => {
    expect(trialBannerState(subscription, NOW)).toEqual(HIDDEN);
  });
});
