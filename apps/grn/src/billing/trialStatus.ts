import type { SubscriptionMetadata } from '../types/user';

export interface TrialBannerState {
  visible: boolean;
  daysLeft: number;
  warning: boolean;
  expired: boolean;
}

const DAY_MS = 86_400_000;
const WARNING_DAYS = 3;

const HIDDEN: TrialBannerState = { visible: false, daysLeft: 0, warning: false, expired: false };

/**
 * Decides whether the dashboard shows the trial countdown. Only a
 * `trialing` subscription with a parseable expiry is shown; anything else is
 * hidden rather than guessed at.
 */
export function trialBannerState(
  subscription: Pick<SubscriptionMetadata, 'tier' | 'subscriptionStatus' | 'proExpiresAt'> | null | undefined,
  now: Date
): TrialBannerState {
  if (!subscription || subscription.subscriptionStatus !== 'trialing' || !subscription.proExpiresAt) {
    return HIDDEN;
  }

  const expiry = Date.parse(subscription.proExpiresAt);
  const nowMs = now.getTime();
  if (Number.isNaN(expiry) || Number.isNaN(nowMs)) {
    return HIDDEN;
  }

  const remaining = expiry - nowMs;
  if (remaining <= 0) {
    return { visible: true, daysLeft: 0, warning: true, expired: true };
  }

  const daysLeft = Math.ceil(remaining / DAY_MS);
  return { visible: true, daysLeft, warning: daysLeft <= WARNING_DAYS, expired: false };
}
