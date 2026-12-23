import { describe, expect, it } from 'vitest';
import { trialBannerState } from './trialStatus';

const now = new Date('2026-06-01T12:00:00Z');
const trial = (proExpiresAt: string | null | undefined, subscriptionStatus = 'trialing') => ({
  tier: 'pro',
  subscriptionStatus,
  proExpiresAt,
});

describe('trialBannerState', () => {
  it('hides when not trialing', () => {
    expect(trialBannerState(trial('2026-06-10T12:00:00Z', 'active'), now).visible).toBe(false);
    expect(trialBannerState({ tier: 'free' }, now).visible).toBe(false);
    expect(trialBannerState(null, now).visible).toBe(false);
  });

  it('hides without throwing for null or invalid expiry', () => {
    expect(trialBannerState(trial(null), now).visible).toBe(false);
    expect(trialBannerState(trial('not-a-date'), now).visible).toBe(false);
  });

  it('shows days left without warning above three days', () => {
    expect(trialBannerState(trial('2026-06-05T12:00:00Z'), now)).toEqual({
      visible: true,
      daysLeft: 4,
      warning: false,
      expired: false,
    });
  });

  it('warns at exactly three days and fewer', () => {
    expect(trialBannerState(trial('2026-06-04T12:00:00Z'), now)).toMatchObject({ daysLeft: 3, warning: true });
    expect(trialBannerState(trial('2026-06-02T12:00:00Z'), now)).toMatchObject({ daysLeft: 1, warning: true });
  });

  it('counts later today as one day', () => {
    expect(trialBannerState(trial('2026-06-01T18:00:00Z'), now).daysLeft).toBe(1);
  });

  it('reports an expired trial', () => {
    expect(trialBannerState(trial('2026-05-30T12:00:00Z'), now)).toEqual({
      visible: true,
      daysLeft: 0,
      warning: true,
      expired: true,
    });
  });
});
