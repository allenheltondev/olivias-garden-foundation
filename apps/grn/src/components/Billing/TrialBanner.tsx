import { Link } from 'react-router-dom';
import { trialBannerState } from '../../billing/trialStatus';
import type { SubscriptionMetadata } from '../../types/user';

export interface TrialBannerProps {
  subscription: SubscriptionMetadata | null | undefined;
  /** Injectable clock for tests; defaults to the current time. */
  now?: Date;
}

function daysLeftCopy(daysLeft: number): string {
  return daysLeft === 1 ? '1 day' : `${daysLeft} days`;
}

/**
 * Dashboard banner counting down a Pro trial. Renders nothing unless the
 * subscription is trialing with a parseable expiry; switches to the warning
 * style (role="alert") in the last 3 days and once the trial has expired.
 */
export function TrialBanner({ subscription, now }: TrialBannerProps) {
  const state = trialBannerState(subscription, now ?? new Date());
  if (!state.visible) {
    return null;
  }

  const message = state.expired
    ? 'Your Pro trial has ended. Manage your membership to choose a plan.'
    : `Your Pro trial ends in ${daysLeftCopy(state.daysLeft)}.`;

  return (
    <div
      className={state.warning ? 'grn-trial-banner grn-trial-banner--warning' : 'grn-trial-banner'}
      role={state.warning ? 'alert' : 'status'}
    >
      <p className="grn-trial-banner__message">{message}</p>
      <Link className="grn-trial-banner__link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}
