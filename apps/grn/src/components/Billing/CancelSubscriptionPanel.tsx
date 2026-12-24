import { useState } from 'react';
import { Button } from '@olivias/ui';
import { cancelSubscription } from '../../services/api';
import { createLogger } from '../../utils/logging';
import type { SubscriptionMetadata } from '../../types/user';
import './CancelSubscriptionPanel.css';

const logger = createLogger('billing');

type CancelPhase = 'idle' | 'confirming' | 'submitting' | 'scheduled' | 'error';

export interface CancelSubscriptionPanelProps {
  subscription: SubscriptionMetadata;
  /** Called after a successful cancellation so the page can reload the profile. */
  onCancelled?: () => void;
}

function formatPeriodEnd(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString();
}

/**
 * Cancel control for the Settings membership card. Paid tiers only: the
 * cancel offer stays behind an explicit confirmation step (confirm/keep),
 * then calls the billing API, which schedules the Stripe subscription to
 * cancel at period end. Access is not removed before the period ends.
 */
export function CancelSubscriptionPanel({ subscription, onCancelled }: CancelSubscriptionPanelProps) {
  const [phase, setPhase] = useState<CancelPhase>('idle');
  const [currentPeriodEnd, setCurrentPeriodEnd] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>('');

  // Free tier has nothing to cancel; paid tiers (supporter, pro) see the offer.
  if (subscription.tier === 'free') {
    return null;
  }

  const confirmCancel = async () => {
    setPhase('submitting');
    setErrorMessage('');
    try {
      const result = await cancelSubscription();
      setCurrentPeriodEnd(result.currentPeriodEnd);
      setPhase('scheduled');
      logger.info('Subscription cancellation scheduled', {
        cancelAtPeriodEnd: result.cancelAtPeriodEnd,
        currentPeriodEnd: result.currentPeriodEnd,
      });
      onCancelled?.();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected error';
      logger.error('Subscription cancellation failed', error as Error);
      setErrorMessage(message);
      setPhase('error');
    }
  };

  if (phase === 'scheduled') {
    const periodEnd = formatPeriodEnd(currentPeriodEnd);
    return (
      <div className="grn-cancel-panel">
        <p className="grn-cancel-panel__status" role="status">
          Cancellation scheduled. Your plan stays active until{' '}
          {periodEnd ? periodEnd : 'the end of the current billing period'}.
        </p>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="grn-cancel-panel">
        <p className="grn-cancel-panel__error" role="alert">
          We could not cancel your subscription. {errorMessage}
        </p>
        <div className="grn-cancel-panel__actions">
          <Button variant="secondary" size="sm" onClick={() => setPhase('confirming')}>
            Try again
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setPhase('idle')}>
            Keep my plan
          </Button>
        </div>
      </div>
    );
  }

  if (phase === 'confirming' || phase === 'submitting') {
    return (
      <div className="grn-cancel-panel">
        <p className="grn-cancel-panel__copy">
          Cancel your subscription? You keep access until the end of the current billing
          period, and nothing renews after that.
        </p>
        <div className="grn-cancel-panel__actions">
          <Button
            variant="danger"
            size="sm"
            loading={phase === 'submitting'}
            onClick={() => void confirmCancel()}
          >
            Confirm cancellation
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={phase === 'submitting'}
            onClick={() => setPhase('idle')}
          >
            Keep my plan
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grn-cancel-panel">
      <div className="grn-cancel-panel__actions">
        <Button variant="ghost" size="sm" onClick={() => setPhase('confirming')}>
          Cancel subscription
        </Button>
      </div>
    </div>
  );
}

export default CancelSubscriptionPanel;
