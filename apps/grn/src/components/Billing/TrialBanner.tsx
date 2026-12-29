import { Link } from 'react-router-dom';
import { formatBillingDate } from '../../billing/formatBillingDate';
import { trialBannerState } from '../../billing/trialStatus';
import type { SubscriptionMetadata } from '../../types/user';

export interface TrialBannerProps {
  subscription?: SubscriptionMetadata | null;
}

/** Countdown to the end of a Pro trial. Renders nothing for everyone else. */
export function TrialBanner({ subscription }: TrialBannerProps) {
  const { visible, daysLeft, warning, expired } = trialBannerState(subscription, new Date());
  if (!visible) return null;

  const endsOn = formatBillingDate(subscription?.proExpiresAt);

  return (
    <div
      className={`grn-today-notice${warning ? ' grn-today-notice--warning' : ''}`}
      role={warning ? 'alert' : 'status'}
    >
      {expired ? (
        <span>Your Pro trial has ended.</span>
      ) : (
        <span>
          <strong>
            {daysLeft} {daysLeft === 1 ? 'day' : 'days'} left in your Pro trial.
          </strong>{' '}
          It ends on {endsOn}
          {subscription?.cancelAtPeriodEnd ? ' and will not renew' : ''}.
        </span>
      )}
      <Link to="/settings#membership">Manage subscription</Link>
    </div>
  );
}

export default TrialBanner;
