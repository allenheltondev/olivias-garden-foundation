import { Link } from 'react-router-dom';
import { trialBannerState } from '../../billing/trialStatus';
import type { TrialBannerSubscription } from '../../billing/trialStatus';
import './TrialBanner.css';

export interface TrialBannerProps {
  subscription: TrialBannerSubscription | null | undefined;
  /** Injectable clock for deterministic tests; defaults to the current time. */
  now?: Date;
}

function daysLeftCopy(daysLeft: number, expired: boolean): string {
  if (expired) {
    return 'Your Pro trial has ended.';
  }
  if (daysLeft === 1) {
    return 'Your Pro trial ends in 1 day.';
  }
  return `Your Pro trial ends in ${daysLeft} days.`;
}

/**
 * Countdown banner shown on the dashboard while the signed-in user's
 * subscription is trialing. Renders nothing for non-trialing subscriptions
 * or when the expiry is missing or unparseable. The last three days (and an
 * already-past expiry) switch to a warning style and alert role.
 */
export function TrialBanner({ subscription, now }: TrialBannerProps) {
  const state = trialBannerState(subscription, now ?? new Date());
  if (!state.visible) {
    return null;
  }

  return (
    <div
      className={state.warning ? 'grn-trial-banner grn-trial-banner--warning' : 'grn-trial-banner'}
      role={state.warning ? 'alert' : 'status'}
    >
      <span>{daysLeftCopy(state.daysLeft, state.expired)}</span>
      <Link className="grn-trial-banner__link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}

export default TrialBanner;
