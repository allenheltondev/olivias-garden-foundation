import type { SubscriptionMetadata } from '../types/user';

const DAY_MS = 86_400_000;

/** The countdown turns into a warning once this many days are left. */
const WARNING_DAYS = 3;

export interface TrialBannerState {
  visible: boolean;
  daysLeft: number;
  warning: boolean;
  expired: boolean;
}

const HIDDEN: TrialBannerState = { visible: false, daysLeft: 0, warning: false, expired: false };

/**
 * What the trial countdown shows for a subscription at a given moment.
 *
 * Part of a day counts as a whole one, so a trial that ends later today still
 * has a day left. A trial past its end stays visible until the subscription
 * itself moves on. A missing or unreadable end date hides the countdown, since
 * there is nothing to count down to.
 */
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
