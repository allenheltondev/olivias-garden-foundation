import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button, Card, FormFeedback } from '@olivias/ui';
import { formatPlanDate } from '../../billing/planDate';
import { cancelSubscription, type ApiError } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';
import { createLogger } from '../../utils/logging';
import './MembershipCard.css';

const logger = createLogger('membership');

const membershipLabels = {
  free: 'Free',
  supporter: 'Supporter',
  pro: 'Pro',
} as const;

export interface MembershipCardProps {
  subscription: SubscriptionMetadata;
  /**
   * Reloads the signed-in user after a cancellation. That remounts this card,
   * which then reads the scheduled state from `cancelAtPeriodEnd`.
   */
  refreshUser: () => Promise<void> | void;
}

function errorCopy(error: Error): string {
  return (error as ApiError).statusCode === 409
    ? 'There is no active subscription on your account, so there is nothing to cancel.'
    : 'We couldn’t confirm the cancellation. Please check your connection and try again.';
}

/** The grower's plan, and for a paid one a way to end it with its current period. */
export function MembershipCard({ subscription, refreshUser }: MembershipCardProps) {
  const [step, setStep] = useState<'closed' | 'confirming' | 'kept'>('closed');

  const cancellation = useMutation({
    mutationFn: () => cancelSubscription(),
    // Offline, fail now. By default the request would wait for a connection and
    // cancel later, when the grower may have changed their mind.
    networkMode: 'always',
    onSuccess: () => {
      logger.info('Subscription cancellation scheduled');
      void refreshUser();
    },
    onError: (error) => {
      logger.error('Failed to cancel subscription', error);
    },
  });

  const plan = membershipLabels[subscription.tier];
  const isTrial = subscription.subscriptionStatus === 'trialing';
  const isScheduled = cancellation.isSuccess || subscription.cancelAtPeriodEnd === true;
  const endDate = formatPlanDate(cancellation.data?.currentPeriodEnd ?? subscription.proExpiresAt);
  const outcome =
    `You keep ${plan} until your ${isTrial ? 'trial' : 'current billing period'} ends` +
    `${endDate ? ` on ${endDate}` : ''}, and ${isTrial ? 'you will not be charged' : 'it will not renew'}.`;

  const keep = () => {
    cancellation.reset();
    setStep('kept');
  };

  const renderCancellation = () => {
    if (isScheduled) {
      return <FormFeedback tone="info">Cancellation scheduled. {outcome}</FormFeedback>;
    }

    if (step !== 'confirming') {
      return (
        <Button
          variant="secondary"
          size="sm"
          // Backing out returns keyboard focus to where it was.
          autoFocus={step === 'kept'}
          onClick={() => setStep('confirming')}
        >
          Cancel subscription
        </Button>
      );
    }

    return (
      <div role="group" aria-labelledby="cancel-subscription-title">
        <h3 id="cancel-subscription-title">Cancel your {plan} subscription?</h3>
        <p>{outcome} Your garden, plants, and journal stay as they are.</p>
        {cancellation.isError ? (
          <FormFeedback tone="error">{errorCopy(cancellation.error)}</FormFeedback>
        ) : null}
        <div className="grn-settings-actions">
          <Button
            variant="secondary"
            size="sm"
            autoFocus
            disabled={cancellation.isPending}
            onClick={keep}
          >
            Keep subscription
          </Button>
          <Button
            variant="danger"
            size="sm"
            loading={cancellation.isPending}
            onClick={() => cancellation.mutate()}
          >
            {cancellation.isPending ? 'Canceling…' : 'Confirm cancellation'}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Card id="membership" padding="6" className="grn-settings-card">
      <h2>Membership</h2>
      <dl className="grn-settings-details">
        <dt>Plan</dt>
        <dd>{plan}</dd>
        <dt>Status</dt>
        <dd>{subscription.subscriptionStatus || 'Active'}</dd>
      </dl>
      {subscription.tier === 'free' ? null : (
        <div className="grn-membership-cancel">{renderCancellation()}</div>
      )}
    </Card>
  );
}

export default MembershipCard;
