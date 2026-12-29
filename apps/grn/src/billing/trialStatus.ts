import type { SubscriptionMetadata } from '../types/user';

const DAY_MS = 24 * 60 * 60 * 1000;

/** From this many days left, the countdown becomes a warning. */
const WARNING_DAYS = 3;

export interface TrialBannerState {
  visible: boolean;
  /** Started days count in full, so a trial ending later today has 1 left. */
  daysLeft: number;
  warning: boolean;
  /** Past the end while still `trialing`: Stripe has not reported the outcome yet. */
  expired: boolean;
}

const HIDDEN: TrialBannerState = { visible: false, daysLeft: 0, warning: false, expired: false };

/** What the trial countdown should say for a subscription as reported by `GET /me`. */
export function trialBannerState(
  subscription: SubscriptionMetadata | null | undefined,
  now: Date
): TrialBannerState {
  if (subscription?.subscriptionStatus !== 'trialing' || !subscription.proExpiresAt) {
    return HIDDEN;
  }

  const msLeft = Date.parse(subscription.proExpiresAt) - now.getTime();
  if (Number.isNaN(msLeft)) return HIDDEN;
  if (msLeft <= 0) return { visible: true, daysLeft: 0, warning: true, expired: true };

  const daysLeft = Math.ceil(msLeft / DAY_MS);
  return { visible: true, daysLeft, warning: daysLeft <= WARNING_DAYS, expired: false };
}
