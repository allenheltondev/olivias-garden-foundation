import { useState } from 'react';
import { Button } from '@olivias/ui';
import { cancelSubscription } from '../../services/api';
import type { CancelSubscriptionResponse } from '../../services/api';
import type { UserTier } from '../../types/user';

export interface CancelSubscriptionPanelProps {
  tier: UserTier;
}

type PanelState =
  | { status: 'idle' }
  | { status: 'confirming' }
  | { status: 'pending' }
  | { status: 'scheduled'; result: CancelSubscriptionResponse }
  | { status: 'error'; message: string };

function formatPeriodEnd(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'The cancellation could not be scheduled. Please try again.';
}

/**
 * Cancel flow for the Settings membership card. Paid tiers only: the panel
 * renders nothing for free accounts. Cancellation always happens at period
 * end behind an explicit confirm/keep step, and the API call is idempotent.
 */
export function CancelSubscriptionPanel({ tier }: CancelSubscriptionPanelProps) {
  const [state, setState] = useState<PanelState>({ status: 'idle' });

  if (tier === 'free') {
    return null;
  }

  const scheduleCancellation = async () => {
    setState({ status: 'pending' });
    try {
      const result = await cancelSubscription();
      setState({ status: 'scheduled', result });
    } catch (error) {
      setState({ status: 'error', message: errorMessage(error) });
    }
  };

  if (state.status === 'scheduled') {
    const periodEnd = state.result.currentPeriodEnd;
    return (
      <div className="grn-cancel-panel">
        <p className="grn-cancel-panel__status" role="status">
          Cancellation scheduled. Your membership stays active until the end of
          the current period
          {periodEnd ? `, through ${formatPeriodEnd(periodEnd)}` : ''}.
        </p>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="grn-cancel-panel">
        <p className="grn-cancel-panel__error" role="alert">
          {state.message}
        </p>
        <div className="grn-cancel-panel__actions">
          <Button variant="secondary" size="sm" onClick={() => setState({ status: 'confirming' })}>
            Try again
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setState({ status: 'idle' })}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  if (state.status === 'confirming' || state.status === 'pending') {
    const pending = state.status === 'pending';
    return (
      <div className="grn-cancel-panel">
        <p className="grn-cancel-panel__confirm">
          Cancel your membership? Your plan stays active until the end of the
          current period, then moves to the Free tier.
        </p>
        <div className="grn-cancel-panel__actions">
          <Button
            variant="danger"
            size="sm"
            loading={pending}
            onClick={() => void scheduleCancellation()}
          >
            Confirm cancel
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => setState({ status: 'idle' })}
          >
            Keep membership
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grn-cancel-panel">
      <div className="grn-cancel-panel__actions">
        <Button variant="outline" size="sm" onClick={() => setState({ status: 'confirming' })}>
          Cancel membership
        </Button>
      </div>
    </div>
  );
}
