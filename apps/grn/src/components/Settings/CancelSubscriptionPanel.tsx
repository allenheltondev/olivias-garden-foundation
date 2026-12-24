import { useState } from 'react';
import { Button } from '@olivias/ui';
import { cancelSubscription } from '../../services/api';
import type { SubscriptionMetadata } from '../../types/user';

export interface CancelSubscriptionPanelProps {
  subscription: SubscriptionMetadata;
}

type CancelState = 'idle' | 'confirming' | 'submitting' | 'scheduled' | 'error';

function formatPeriodEnd(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * Cancel flow for the Settings membership card. Paid tiers get a cancel
 * button behind an explicit confirm/keep step; the actual cancellation is
 * scheduled at period end by the API, so access continues until then.
 * Free-tier members see nothing here.
 */
export function CancelSubscriptionPanel({ subscription }: CancelSubscriptionPanelProps) {
  const [state, setState] = useState<CancelState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [periodEnd, setPeriodEnd] = useState<string | null>(null);

  if (subscription.tier === 'free') return null;

  const confirm = async () => {
    setState('submitting');
    setErrorMessage(null);
    try {
      const result = await cancelSubscription();
      setPeriodEnd(result.currentPeriodEnd ?? null);
      setState('scheduled');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unexpected error');
      setState('error');
    }
  };

  if (state === 'scheduled') {
    const periodEndLabel = formatPeriodEnd(periodEnd);
    return (
      <div className="grn-cancel-subscription">
        <p role="status">
          Cancellation scheduled{periodEndLabel ? ` for ${periodEndLabel}` : ''}. You keep
          access until the end of the current period.
        </p>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="grn-cancel-subscription">
        <p role="alert">Couldn’t schedule the cancellation{errorMessage ? `: ${errorMessage}` : '.'}</p>
        <Button variant="secondary" size="sm" onClick={() => setState('confirming')}>
          Try again
        </Button>
      </div>
    );
  }

  if (state === 'confirming' || state === 'submitting') {
    return (
      <div className="grn-cancel-subscription" role="group" aria-label="Confirm cancellation">
        <p>
          Cancel your {subscription.tier} membership? It stays active until the end of the
          current period, then moves to the free plan.
        </p>
        <div className="grn-cancel-subscription__actions">
          <Button
            variant="danger"
            size="sm"
            loading={state === 'submitting'}
            onClick={() => void confirm()}
          >
            Confirm cancel
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={state === 'submitting'}
            onClick={() => setState('idle')}
          >
            Keep subscription
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grn-cancel-subscription">
      <Button variant="ghost" size="sm" onClick={() => setState('confirming')}>
        Cancel subscription
      </Button>
    </div>
  );
}

export default CancelSubscriptionPanel;
