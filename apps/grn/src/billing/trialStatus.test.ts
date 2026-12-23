import { describe, expect, it } from 'vitest';
import { trialBannerState } from './trialStatus';

const now = new Date('2026-03-01T12:00:00Z');
const trialing = (proExpiresAt: string | null) => ({
  tier: 'pro' as const,
  subscriptionStatus: 'trialing',
  proExpiresAt,
});
const inDays = (d: number) => new Date(now.getTime() + d * 86_400_000).toISOString();

describe('trialBannerState', () => {
  it('shows days left without a warning when more than 3 days remain', () => {
    expect(trialBannerState(trialing(inDays(4)), now)).toEqual({
      visible: true, daysLeft: 4, warning: false, expired: false,
    });
  });

  it('warns at exactly 3 days', () => {
    expect(trialBannerState(trialing(inDays(3)), now)).toMatchObject({ daysLeft: 3, warning: true });
  });

  it('counts later today as 1 day', () => {
    expect(trialBannerState(trialing(inDays(0.1)), now)).toMatchObject({ daysLeft: 1, warning: true });
  });

  it('marks a past expiry as expired', () => {
    expect(trialBannerState(trialing(inDays(-1)), now)).toEqual({
      visible: true, daysLeft: 0, warning: true, expired: true,
    });
  });

  it('hides when not trialing', () => {
    expect(
      trialBannerState({ tier: 'pro', subscriptionStatus: 'active', proExpiresAt: inDays(2) }, now).visible
    ).toBe(false);
    expect(trialBannerState({ tier: 'free' }, now).visible).toBe(false);
  });

  it('hides without throwing for null or invalid expiry', () => {
    expect(trialBannerState(trialing(null), now).visible).toBe(false);
    expect(trialBannerState(trialing('not-a-date'), now).visible).toBe(false);
  });
});
