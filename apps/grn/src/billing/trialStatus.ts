import type { SubscriptionMetadata } from '../types/user';

const MS_PER_DAY = 86_400_000;
const WARNING_DAYS = 3;

export interface TrialBannerState {
  visible: boolean;
  /** Whole days left, counting a part day as one: a trial ending later today has 1. */
  daysLeft: number;
  warning: boolean;
  /** Past its end date, but Stripe has not told us how the trial turned out. */
  expired: boolean;
}

const HIDDEN: TrialBannerState = { visible: false, daysLeft: 0, warning: false, expired: false };

/** What the trial banner should say about a subscription at a given moment. */
export function trialBannerState(
  subscription:
    | Pick<SubscriptionMetadata, 'tier' | 'subscriptionStatus' | 'proExpiresAt'>
    | null
    | undefined,
  now: Date
): TrialBannerState {
  if (subscription?.subscriptionStatus !== 'trialing' || !subscription.proExpiresAt) return HIDDEN;

  const msLeft = new Date(subscription.proExpiresAt).getTime() - now.getTime();
  if (Number.isNaN(msLeft)) return HIDDEN;
  if (msLeft <= 0) return { visible: true, daysLeft: 0, warning: true, expired: true };

  const daysLeft = Math.ceil(msLeft / MS_PER_DAY);
  return { visible: true, daysLeft, warning: daysLeft <= WARNING_DAYS, expired: false };
}
