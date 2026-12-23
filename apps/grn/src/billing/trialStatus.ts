export interface TrialSubscription {
  tier?: string | null;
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
const WARNING_DAYS = 3;

const HIDDEN: TrialBannerState = { visible: false, daysLeft: 0, warning: false, expired: false };

/** Pure: decides whether (and how) to show the trial countdown banner. */
export function trialBannerState(
  subscription: TrialSubscription | null | undefined,
  now: Date
): TrialBannerState {
  if (!subscription || subscription.subscriptionStatus !== 'trialing' || !subscription.proExpiresAt) {
    return HIDDEN;
  }

  const expiry = new Date(subscription.proExpiresAt).getTime();
  const current = now.getTime();
  if (Number.isNaN(expiry) || Number.isNaN(current)) return HIDDEN;

  const diff = expiry - current;
  if (diff <= 0) return { visible: true, daysLeft: 0, warning: true, expired: true };

  const daysLeft = Math.ceil(diff / DAY_MS);
  return { visible: true, daysLeft, warning: daysLeft <= WARNING_DAYS, expired: false };
}
