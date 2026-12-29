import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button, FormFeedback } from '@olivias/ui';
import { cancelSubscription } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';
import { createLogger } from '../../utils/logging';
import './CancelSubscription.css';

const logger = createLogger('cancel-subscription');

export interface CancelSubscriptionProps {
  subscription: SubscriptionMetadata;
  /** The plan as the grower knows it, e.g. "Pro". */
  planName: string;
  /** Reloads the signed-in user so the rest of the app sees the cancellation. */
  refreshUser?: () => Promise<void> | void;
}

function describeEnd(endsAt?: string | null): string {
  const date = new Date(endsAt ?? '');
  if (Number.isNaN(date.getTime())) return 'until the end of the current period';
  return `until ${date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}`;
}

function describeFailure(error: unknown): string {
  return (error as { statusCode?: number }).statusCode === 409
    ? 'This account has no active subscription to cancel.'
    : 'We could not confirm the cancellation, so your plan may still renew. Please try again.';
}

/**
 * Lets a grower on a paid plan stop it from renewing. Cancelling always takes a
 * second, explicit step, and says beforehand how long the plan keeps working.
 */
export function CancelSubscription({
  subscription,
  planName,
  refreshUser,
}: CancelSubscriptionProps) {
  const [step, setStep] = useState<'idle' | 'confirming' | 'kept'>('idle');

  const cancellation = useMutation({
    mutationFn: () => cancelSubscription(),
    // Offline, fail straight away. Pausing would look stuck and then cancel
    // later, when the grower may no longer be looking.
    networkMode: 'always',
    onSuccess: () => {
      logger.info('Subscription cancellation scheduled');
      void refreshUser?.();
    },
    onError: (error) => {
      logger.error('Failed to cancel subscription', error);
    },
  });

  if (subscription.tier === 'free') return null;

  const keepsPlan = `You keep ${planName} ${describeEnd(
    cancellation.data?.currentPeriodEnd ?? subscription.proExpiresAt
  )}`;

  if (cancellation.isSuccess || subscription.cancelAtPeriodEnd) {
    return (
      <div className="grn-cancel-subscription">
        <FormFeedback tone="info">
          Cancellation scheduled. {keepsPlan}, and it will not renew.
        </FormFeedback>
      </div>
    );
  }

  if (step !== 'confirming') {
    return (
      <div className="grn-cancel-subscription">
        <Button
          variant="secondary"
          size="sm"
          // Hands focus back to where the grower was after "Keep subscription".
          autoFocus={step === 'kept'}
          onClick={() => setStep('confirming')}
        >
          Cancel subscription
        </Button>
      </div>
    );
  }

  return (
    <div
      className="grn-cancel-subscription"
      role="group"
      aria-labelledby="cancel-subscription-heading"
      aria-describedby="cancel-subscription-body"
    >
      <h3 id="cancel-subscription-heading">Cancel your {planName} subscription?</h3>
      <p id="cancel-subscription-body" className="grn-cancel-subscription__body">
        {keepsPlan}. Your account then moves to the Free plan instead of renewing.
      </p>

      {cancellation.isError ? (
        <FormFeedback tone="error">{describeFailure(cancellation.error)}</FormFeedback>
      ) : null}

      <div className="grn-cancel-subscription__actions">
        <Button
          variant="secondary"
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
          loading={cancellation.isPending}
          onClick={() => cancellation.mutate()}
        >
          {cancellation.isPending ? 'Cancelling…' : 'Confirm cancellation'}
        </Button>
      </div>
    </div>
  );
}

export default CancelSubscription;
