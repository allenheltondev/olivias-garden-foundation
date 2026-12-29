import { Link } from 'react-router-dom';
import { formatPlanDate } from '../../billing/planDate';
import { trialBannerState } from '../../billing/trialStatus';
import type { SubscriptionMetadata } from '../../types/user';

export interface TrialBannerProps {
  subscription?: SubscriptionMetadata | null;
}

/** Counts down a Pro trial and links to where it is managed. Nothing outside a trial. */
export function TrialBanner({ subscription }: TrialBannerProps) {
  const { visible, daysLeft, warning, expired } = trialBannerState(subscription, new Date());
  if (!visible) return null;

  const endDate = formatPlanDate(subscription?.proExpiresAt);

  return (
    <div
      className={`grn-today-notice ${warning ? 'grn-today-notice--warning' : ''}`.trim()}
      role={warning ? 'alert' : 'status'}
    >
      <span>
        {expired
          ? `Your Pro trial ended on ${endDate}.`
          : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in your Pro trial. It ends on ${endDate}.`}
      </span>
      <Link className="og-button og-button--ghost og-button--sm" to="/settings#membership">
        Manage subscription
      </Link>
    </div>
  );
}

export default TrialBanner;
