import { useState } from 'react';
import { Button } from '@olivias/ui';
import { cancelSubscription } from '../../services/api';

type Step = 'idle' | 'confirming' | 'saving' | 'scheduled' | 'error';

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

export function CancelSubscription() {
  const [step, setStep] = useState<Step>('idle');
  const [periodEnd, setPeriodEnd] = useState<string | null>(null);

  const confirm = async () => {
    setStep('saving');
    try {
      const result = await cancelSubscription();
      setPeriodEnd(formatDate(result.currentPeriodEnd));
      setStep('scheduled');
    } catch {
      setStep('error');
    }
  };

  if (step === 'scheduled') {
    return (
      <p role="status">
        Your subscription is scheduled to cancel
        {periodEnd ? ` on ${periodEnd}` : ' at the end of the current period'}. You keep full
        access until then.
      </p>
    );
  }

  if (step === 'confirming' || step === 'saving' || step === 'error') {
    return (
      <div role="group" aria-label="Cancel subscription confirmation">
        <p>
          Cancel your subscription? You keep access until the end of the current period, and
          it will not renew.
        </p>
        {step === 'error' ? (
          <p role="alert">We could not cancel your subscription. Please try again.</p>
        ) : null}
        <div className="grn-settings-actions">
          <Button variant="danger" onClick={confirm} disabled={step === 'saving'}>
            {step === 'saving' ? 'Cancelling…' : 'Yes, cancel subscription'}
          </Button>
          <Button variant="ghost" onClick={() => setStep('idle')} disabled={step === 'saving'}>
            Keep subscription
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Button variant="ghost" onClick={() => setStep('confirming')}>
      Cancel subscription
    </Button>
  );
}
