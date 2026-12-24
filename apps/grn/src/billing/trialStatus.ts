import type { SubscriptionMetadata } from '../types/user';

/**
 * Derived state for the dashboard trial countdown banner.
 *
 * Kept pure (no React, no fetching) so the countdown rules — visible only
 * while trialing, ceil-day math, the last-3-days warning — are testable
 * without rendering anything.
 */
export interface TrialBannerState {
  visible: boolean;
  daysLeft: number;
  warning: boolean;
  expired: boolean;
}

const DAY_MS = 86_400_000;

/** The banner turns to a warning style inside this many remaining days. */
const WARNING_DAYS = 3;

const HIDDEN: TrialBannerState = {
  visible: false,
  daysLeft: 0,
  warning: false,
  expired: false,
};

/**
 * Compute what the dashboard banner should show for a subscription.
 *
 * - Visible only while `subscriptionStatus === 'trialing'` with a parseable
 *   `proExpiresAt`; anything else (including null/invalid expiry) is hidden
 *   and never throws.
 * - `daysLeft` is `ceil((expiry - now) / 86400000)`, so an expiry later
 *   today still counts as 1 day left.
 * - `warning` when `daysLeft <= 3` (exactly 3 warns; 4 does not).
 * - Trialing but already past expiry reports `{visible: true, daysLeft: 0,
 *   warning: true, expired: true}` so the banner can say the trial ended
 *   instead of disappearing mid-conversation.
 */
export function trialBannerState(
  subscription: SubscriptionMetadata | null | undefined,
  now: Date
): TrialBannerState {
  if (!subscription || subscription.subscriptionStatus !== 'trialing') {
    return HIDDEN;
  }

  const expiryMs = Date.parse(subscription.proExpiresAt ?? '');
  const nowMs = now.getTime();
  if (Number.isNaN(expiryMs) || Number.isNaN(nowMs)) {
    return HIDDEN;
  }

  const remainingMs = expiryMs - nowMs;
  if (remainingMs <= 0) {
    return { visible: true, daysLeft: 0, warning: true, expired: true };
  }

  const daysLeft = Math.ceil(remainingMs / DAY_MS);
  return {
    visible: true,
    daysLeft,
    warning: daysLeft <= WARNING_DAYS,
    expired: false,
  };
}
