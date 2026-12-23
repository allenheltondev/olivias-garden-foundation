import { Link } from 'react-router-dom';
import type { SubscriptionMetadata } from '../types/user';
import { trialBannerState } from './trialStatus';

interface TrialBannerProps {
  subscription?: SubscriptionMetadata | null;
  now?: Date;
}

export function TrialBanner({ subscription, now }: TrialBannerProps) {
  const state = trialBannerState(subscription, now ?? new Date());
  if (!state.visible) return null;

  const copy = state.expired
    ? 'Your free trial has ended.'
    : `${state.daysLeft} ${state.daysLeft === 1 ? 'day' : 'days'} left in your free trial.`;

  return (
    <div
      className={`grn-today-notice${state.warning ? ' grn-today-notice--warning' : ''}`}
      role={state.warning ? 'alert' : 'status'}
      data-testid="trial-banner"
    >
      <span>{copy}</span>
      <Link className="grn-settings-link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}
