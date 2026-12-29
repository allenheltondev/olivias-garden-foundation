import { Link } from 'react-router-dom';
import { trialBannerState } from '../../billing/trialStatus';
import type { SubscriptionMetadata } from '../../types/user';

export interface TrialBannerProps {
  subscription?: SubscriptionMetadata | null;
  now?: Date;
}

/** Counts down a Pro trial on Today, and renders nothing outside a trial. */
export function TrialBanner({ subscription, now = new Date() }: TrialBannerProps) {
  const { visible, daysLeft, warning, expired } = trialBannerState(subscription, now);
  if (!visible) return null;

  return (
    <div
      className={`grn-today-notice ${warning ? 'grn-today-notice--warning' : ''}`.trim()}
      role={warning ? 'alert' : 'status'}
    >
      <span>
        {expired
          ? 'Your Pro trial has ended.'
          : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in your Pro trial.`}
      </span>
      <Link className="grn-today-notice__link" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}

export default TrialBanner;
