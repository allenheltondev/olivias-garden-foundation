/**
 * Trial countdown state for the dashboard banner.
 *
 * Pure seam: given the subscription shape from `GET /me` and a "now"
 * timestamp, decide whether the trial banner is visible, how many days are
 * left, and whether it should render in the warning style (last 3 days).
 */

/** The subscription fields the banner reads, mirroring `GET /me`. */
export interface TrialBannerSubscription {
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

const HIDDEN: TrialBannerState = {
  visible: false,
  daysLeft: 0,
  warning: false,
  expired: false,
};

/**
 * Compute the banner state for a subscription.
 *
 * Visible only while `subscriptionStatus` is `trialing` with a parseable
 * `proExpiresAt`; anything else (including a null or invalid expiry) is
 * hidden and never throws. `daysLeft` is `ceil((expiry - now) / 86400000)`,
 * so an expiry later today still counts as 1 day. The warning style applies
 * from 3 days out (exactly 3 warns; 4 does not). A trialing subscription
 * whose expiry has passed stays visible with `daysLeft: 0` and `expired:
 * true` so the grower still sees the banner until the backend catches up.
 */
export function trialBannerState(
  subscription: TrialBannerSubscription | null | undefined,
  now: Date
): TrialBannerState {
  if (!subscription || subscription.subscriptionStatus !== 'trialing') {
    return HIDDEN;
  }

  const rawExpiry = subscription.proExpiresAt;
  if (!rawExpiry) {
    return HIDDEN;
  }

  const expiryMs = Date.parse(rawExpiry);
  const nowMs = now.getTime();
  if (Number.isNaN(expiryMs) || Number.isNaN(nowMs)) {
    return HIDDEN;
  }

  const diffMs = expiryMs - nowMs;
  if (diffMs <= 0) {
    return { visible: true, daysLeft: 0, warning: true, expired: true };
  }

  const daysLeft = Math.ceil(diffMs / DAY_MS);
  return { visible: true, daysLeft, warning: daysLeft <= 3, expired: false };
}
