import { useState } from 'react';
import { Button } from '@olivias/ui';
import { cancelSubscription } from '../../services/api';

type Phase = 'idle' | 'confirming' | 'submitting' | 'scheduled' | 'error';

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

export function CancelSubscription({ onCancelled }: { onCancelled?: () => void }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [periodEnd, setPeriodEnd] = useState<string | null>(null);

  const confirm = async () => {
    setPhase('submitting');
    try {
      const result = await cancelSubscription();
      setPeriodEnd(formatDate(result.currentPeriodEnd));
      setPhase('scheduled');
      onCancelled?.();
    } catch {
      setPhase('error');
    }
  };

  if (phase === 'scheduled') {
    return (
      <p role="status">
        Your membership is set to end{periodEnd ? ` on ${periodEnd}` : ' at the end of the current period'}.
        You keep full access until then.
      </p>
    );
  }

  if (phase === 'confirming' || phase === 'submitting' || phase === 'error') {
    return (
      <div role="alertdialog" aria-labelledby="cancel-subscription-title" className="grn-settings-actions">
        <p id="cancel-subscription-title">
          Cancel your membership? You keep access until the end of the current period.
        </p>
        {phase === 'error' ? (
          <p role="alert">We could not cancel your membership. Please try again.</p>
        ) : null}
        <Button variant="ghost" onClick={() => setPhase('idle')} disabled={phase === 'submitting'}>
          Keep membership
        </Button>
        <Button onClick={() => void confirm()} disabled={phase === 'submitting'}>
          {phase === 'submitting' ? 'Cancelling…' : 'Yes, cancel'}
        </Button>
      </div>
    );
  }

  return (
    <Button variant="ghost" onClick={() => setPhase('confirming')}>
      Cancel subscription
    </Button>
  );
}
