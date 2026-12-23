import { useState } from 'react';
import { Button } from '@olivias/ui';
import { cancelSubscription, type CancelSubscriptionResponse } from '../../services/api';

interface CancelSubscriptionProps {
  refreshUser?: () => Promise<void> | void;
}

type Step = 'idle' | 'confirming' | 'submitting' | 'scheduled' | 'error';

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

export function CancelSubscription({ refreshUser }: CancelSubscriptionProps) {
  const [step, setStep] = useState<Step>('idle');
  const [result, setResult] = useState<CancelSubscriptionResponse | null>(null);

  const confirm = async () => {
    setStep('submitting');
    try {
      setResult(await cancelSubscription());
      setStep('scheduled');
      await refreshUser?.();
    } catch {
      setStep('error');
    }
  };

  if (step === 'scheduled') {
    const endDate = formatDate(result?.currentPeriodEnd ?? null);
    return (
      <p role="status">
        Your subscription is scheduled to end
        {endDate ? ` on ${endDate}` : ' at the end of the current period'}. You keep full access
        until then.
      </p>
    );
  }

  if (step === 'idle') {
    return (
      <Button variant="ghost" size="sm" onClick={() => setStep('confirming')}>
        Cancel subscription
      </Button>
    );
  }

  return (
    <div role="group" aria-labelledby="cancel-subscription-title">
      <p id="cancel-subscription-title">
        Cancel your subscription? You keep your membership until the end of the current period.
      </p>
      {step === 'error' ? (
        <p role="alert">We could not cancel your subscription. Please try again.</p>
      ) : null}
      <div className="grn-settings-actions">
        <Button size="sm" onClick={confirm} disabled={step === 'submitting'}>
          {step === 'submitting' ? 'Cancelling…' : 'Yes, cancel subscription'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setStep('idle')}
          disabled={step === 'submitting'}
        >
          Keep subscription
        </Button>
      </div>
    </div>
  );
}
