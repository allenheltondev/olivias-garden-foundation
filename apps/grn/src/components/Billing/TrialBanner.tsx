import { Link } from 'react-router-dom';
import type { SubscriptionMetadata } from '../../types/user';
import { trialBannerState } from '../../billing/trialStatus';
import './TrialBanner.css';

export interface TrialBannerProps {
  subscription: SubscriptionMetadata;
  /** Injectable clock for tests; defaults to the current time. */
  now?: Date;
}

function daysLeftCopy(daysLeft: number): string {
  return `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`;
}

/**
 * Dashboard countdown for a Pro trial. Renders nothing unless the
 * subscription is trialing with a parseable expiry; inside the last three
 * days it switches to a warning treatment, and once the expiry has passed it
 * says the trial ended rather than vanishing.
 */
export function TrialBanner({ subscription, now }: TrialBannerProps) {
  const state = trialBannerState(subscription, now ?? new Date());
  if (!state.visible) return null;

  const copy = state.expired
    ? 'Your Pro trial has ended.'
    : state.warning
      ? `Your Pro trial ends soon — ${daysLeftCopy(state.daysLeft)}.`
      : `${daysLeftCopy(state.daysLeft)} in your Pro trial.`;

  return (
    <div
      className={`grn-trial-banner${state.warning ? ' grn-trial-banner--warning' : ''}`}
      role={state.warning ? 'alert' : 'status'}
    >
      <p className="grn-trial-banner__copy">{copy}</p>
      <Link className="grn-trial-banner__link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}

export default TrialBanner;
