import { Link } from 'react-router-dom';
import type { SubscriptionMetadata } from '../types/user';
import { trialBannerState } from './trialStatus';

export function TrialBanner({ subscription, now }: { subscription?: SubscriptionMetadata | null; now?: Date }) {
  const state = trialBannerState(subscription, now ?? new Date());
  if (!state.visible) return null;

  const message = state.expired
    ? 'Your Pro trial has ended.'
    : state.daysLeft === 1
      ? 'Your Pro trial ends in 1 day.'
      : `Your Pro trial ends in ${state.daysLeft} days.`;

  return (
    <div
      className={`grn-today-notice${state.warning ? ' grn-today-notice--warning' : ''}`}
      role={state.warning ? 'alert' : 'status'}
      data-testid="trial-banner"
    >
      <span>{message}</span>
      <Link className="grn-settings-link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}
