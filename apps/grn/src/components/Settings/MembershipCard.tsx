import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Button, Card, FormFeedback } from '@olivias/ui';
import { formatBillingDate } from '../../billing/formatBillingDate';
import { cancelSubscription, type ApiError } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';
import { createLogger } from '../../utils/logging';
import './MembershipCard.css';

const logger = createLogger('membership');

const CARD_ID = 'membership';
const CONTACT_EMAIL = 'allen@oliviasgarden.org';

const membershipLabels = {
  free: 'Free',
  supporter: 'Supporter',
  pro: 'Pro',
} as const;

export interface MembershipCardProps {
  subscription: SubscriptionMetadata;
  /** Reloads the signed-in user so the rest of the app sees the change. */
  refreshUser?: () => Promise<void> | void;
}

/**
 * Focus moves with the view. The card outlives the buttons inside it, so
 * keyboard and screen reader users keep their place when those are replaced.
 */
function showCard() {
  const card = document.getElementById(CARD_ID);
  card?.focus({ preventScroll: true });
  card?.scrollIntoView?.({ block: 'center' });
}

function CancelError({ error }: { error: Error }) {
  return (
    <FormFeedback tone="error">
      {(error as ApiError).statusCode === 409 ? (
        <>
          We could not find an active subscription on this account. If you are still being charged,
          email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </>
      ) : (
        'We could not confirm the cancellation. Please try again.'
      )}
    </FormFeedback>
  );
}

/** The plan the grower is on, and the way to stop a paid one from renewing. */
export function MembershipCard({ subscription, refreshUser }: MembershipCardProps) {
  const { hash } = useLocation();
  const [step, setStep] = useState<'idle' | 'confirming' | 'kept'>('idle');

  const cancellation = useMutation({
    mutationFn: () => cancelSubscription(),
    onSuccess: () => {
      logger.info('Subscription cancellation scheduled');
      showCard();
      void refreshUser?.();
    },
    onError: (error) => {
      logger.error('Failed to cancel subscription', error);
    },
  });

  // On a phone the card sits below the profile, out of sight of anyone who
  // followed a link to it.
  useEffect(() => {
    if (hash === `#${CARD_ID}`) showCard();
  }, [hash]);

  const plan = membershipLabels[subscription.tier];
  const isPaid = subscription.tier !== 'free';
  const isEnding = isPaid && (subscription.cancelAtPeriodEnd || cancellation.isSuccess);
  const canCancel = isPaid && !isEnding;
  const endsOn = formatBillingDate(
    cancellation.data?.currentPeriodEnd ?? subscription.proExpiresAt
  );
  const keepsUntil = `You keep ${plan} until ${endsOn ?? 'the end of your current billing period'}.`;

  return (
    <Card id={CARD_ID} padding="6" className="grn-settings-card grn-membership" tabIndex={-1}>
      <h2>Membership</h2>
      <dl className="grn-settings-details">
        <dt>Plan</dt>
        <dd>{plan}</dd>
        <dt>Status</dt>
        <dd>{subscription.subscriptionStatus || 'Active'}</dd>
      </dl>

      {isEnding ? (
        <FormFeedback tone="info">Cancellation scheduled. {keepsUntil}</FormFeedback>
      ) : null}

      {canCancel && step !== 'confirming' ? (
        <Button
          variant="secondary"
          size="sm"
          autoFocus={step === 'kept'}
          onClick={() => setStep('confirming')}
        >
          Cancel subscription
        </Button>
      ) : null}

      {canCancel && step === 'confirming' ? (
        <div
          className="grn-membership__confirm"
          role="group"
          aria-labelledby="membership-confirm-title"
          aria-describedby="membership-confirm-body"
        >
          <h3 id="membership-confirm-title">Cancel your {plan} subscription?</h3>
          <p id="membership-confirm-body">
            {keepsUntil} After that your account moves to the Free plan.
          </p>
          {cancellation.isError ? <CancelError error={cancellation.error} /> : null}
          <div className="grn-membership__actions">
            <Button
              variant="secondary"
              size="sm"
              autoFocus
              disabled={cancellation.isPending}
              onClick={() => {
                cancellation.reset();
                setStep('kept');
              }}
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
      ) : null}
    </Card>
  );
}

export default MembershipCard;
