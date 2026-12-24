/**
 * Pure trial-countdown seam for the dashboard banner.
 *
 * The subscription argument is the `/me` subscription shape
 * (`{tier, subscriptionStatus, proExpiresAt}`); only the status and expiry
 * fields are read. The function never throws: a missing or unparseable
 * expiry simply hides the banner.
 */

export interface TrialBannerSubscription {
  tier: string;
  subscriptionStatus?: string | null;
  proExpiresAt?: string | null;
}

export interface TrialBannerState {
  visible: boolean;
  daysLeft: number;
  warning: boolean;
  expired: boolean;
}

const DAY_MS = 86_400_000;

/** Warning style applies for the last three days, including day 3 itself. */
const WARNING_DAYS = 3;

const HIDDEN: TrialBannerState = {
  visible: false,
  daysLeft: 0,
  warning: false,
  expired: false,
};

export function trialBannerState(
  subscription: TrialBannerSubscription | null | undefined,
  now: Date
): TrialBannerState {
  if (!subscription || subscription.subscriptionStatus !== 'trialing') {
    return HIDDEN;
  }

  const rawExpiry = subscription.proExpiresAt;
  if (typeof rawExpiry !== 'string' || rawExpiry.trim() === '') {
    return HIDDEN;
  }

  const expiryMs = Date.parse(rawExpiry);
  if (Number.isNaN(expiryMs)) {
    return HIDDEN;
  }

  // Any positive remainder rounds up, so an expiry later today counts as 1
  // day left; an expiry at or before `now` has run out.
  const daysLeft = Math.ceil((expiryMs - now.getTime()) / DAY_MS);
  if (daysLeft <= 0) {
    return { visible: true, daysLeft: 0, warning: true, expired: true };
  }

  return {
    visible: true,
    daysLeft,
    warning: daysLeft <= WARNING_DAYS,
    expired: false,
  };
}
