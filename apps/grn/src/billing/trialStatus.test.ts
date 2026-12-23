import { describe, expect, it } from 'vitest';
import { trialBannerState } from './trialStatus';

const now = new Date('2026-06-01T12:00:00Z');
const trial = (iso: string | null | undefined) => ({
  tier: 'pro',
  subscriptionStatus: 'trialing',
  proExpiresAt: iso,
});

describe('trialBannerState', () => {
  it('shows days left without warning when more than 3 days remain', () => {
    expect(trialBannerState(trial('2026-06-05T12:00:00Z'), now)).toEqual({
      visible: true, daysLeft: 4, warning: false, expired: false,
    });
  });

  it('warns at exactly 3 days', () => {
    expect(trialBannerState(trial('2026-06-04T12:00:00Z'), now)).toMatchObject({ daysLeft: 3, warning: true });
  });

  it('counts later today as 1 day', () => {
    expect(trialBannerState(trial('2026-06-01T18:00:00Z'), now)).toMatchObject({ daysLeft: 1, warning: true });
  });

  it('reports an expired trial', () => {
    expect(trialBannerState(trial('2026-05-30T12:00:00Z'), now)).toEqual({
      visible: true, daysLeft: 0, warning: true, expired: true,
    });
  });

  it('is hidden when not trialing', () => {
    expect(trialBannerState({ tier: 'pro', subscriptionStatus: 'active', proExpiresAt: '2026-06-02T00:00:00Z' }, now).visible).toBe(false);
  });

  it('is hidden for missing or invalid expiry without throwing', () => {
    expect(trialBannerState(trial(null), now).visible).toBe(false);
    expect(trialBannerState(trial('nonsense'), now).visible).toBe(false);
    expect(trialBannerState(null, now).visible).toBe(false);
  });
});
