import { Link } from 'react-router-dom';
import { trialBannerState } from '../../billing/trialStatus';
import type { SubscriptionMetadata } from '../../types/user';

interface TrialBannerProps {
  subscription: SubscriptionMetadata;
  /** Injectable for tests; defaults to the current time. */
  now?: Date;
}

function message(daysLeft: number, expired: boolean): string {
  if (expired) return 'Your free trial has ended.';
  if (daysLeft === 1) return '1 day left in your free trial.';
  return `${daysLeft} days left in your free trial.`;
}

export function TrialBanner({ subscription, now }: TrialBannerProps) {
  const state = trialBannerState(subscription, now ?? new Date());
  if (!state.visible) return null;

  return (
    <div
      className={`grn-today-notice${state.warning ? ' grn-today-notice--warning' : ''}`}
      role={state.warning ? 'alert' : 'status'}
      data-testid="trial-banner"
    >
      <span>{message(state.daysLeft, state.expired)}</span>
      <Link className="grn-settings-link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}
