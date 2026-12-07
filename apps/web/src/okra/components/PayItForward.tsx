import { useEffect, useId, useRef, useState } from 'react';
import type { StripeEmbeddedCheckout } from '@stripe/stripe-js';
import type { AuthSession } from '../../auth/session';
import {
  PAY_IT_FORWARD_MINIMUM_CENTS,
  createCorrelationId,
  createDonationCheckoutSession,
  getStripe,
  parseDollarAmount,
  rememberPendingDonation,
} from '../../donations/checkout';
import { trackEvent, trackEventOnce } from '../../observability/analytics';

/** Preset gifts in cents. None is preselected (#454). */
export const PAY_IT_FORWARD_PRESETS = [300, 500, 1000, 2500] as const;

export type PayItForwardStage = 'prompt' | 'checkout';

type AmountChoice = number | 'custom' | null;

export interface PayItForwardProps {
  /** The random ref okra-api returned for this seed request. */
  donationRef: string;
  donorName: string;
  donorEmail: string;
  fulfillmentMethod: 'mail' | 'in_person';
  authSession: AuthSession | null;
  onStageChange: (stage: PayItForwardStage) => void;
  onDecline: () => void;
}

// GA4 events carry amounts and the stage only: never the ref, a name or an
// email. Exposure and dismissal are counted once per seed request.
export function trackPayItForwardDismissed(donationRef: string, stage: PayItForwardStage) {
  trackEventOnce(`pay_it_forward_dismissed:${donationRef}`, 'pay_it_forward_dismissed', { stage });
}

function dollars(cents: number) {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

function firstName(name: string) {
  return name.trim().split(/\s+/)[0] ?? '';
}

export function PayItForward({
  donationRef,
  donorName,
  donorEmail,
  fulfillmentMethod,
  authSession,
  onStageChange,
  onDecline,
}: PayItForwardProps) {
  const idBase = useId();
  const [choice, setChoice] = useState<AmountChoice>(null);
  const [customAmount, setCustomAmount] = useState('');
  const [beeName, setBeeName] = useState(() => firstName(donorName));
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const checkoutContainerRef = useRef<HTMLDivElement | null>(null);
  const embeddedCheckoutRef = useRef<StripeEmbeddedCheckout | null>(null);
  // One Idempotency-Key per checkout attempt: a retry of the same gift reuses
  // it, a different amount or bee name starts a new attempt.
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const amountCents = choice === 'custom' ? parseDollarAmount(customAmount) : choice;
  const hasValidAmount = typeof amountCents === 'number'
    && Number.isInteger(amountCents)
    && amountCents >= PAY_IT_FORWARD_MINIMUM_CENTS;
  const customInvalid = choice === 'custom' && customAmount.trim() !== '' && !hasValidAmount;

  useEffect(() => {
    trackEventOnce(`pay_it_forward_prompt_viewed:${donationRef}`, 'pay_it_forward_prompt_viewed', {
      fulfillment_method: fulfillmentMethod,
    });
  }, [donationRef, fulfillmentMethod]);

  useEffect(() => {
    if (!clientSecret || !checkoutContainerRef.current) return;

    const stripePromise = getStripe();
    if (!stripePromise) {
      setError('Secure checkout is not available right now.');
      setClientSecret(null);
      setIsStarting(false);
      onStageChange('prompt');
      return;
    }

    let active = true;
    let mounted: StripeEmbeddedCheckout | null = null;

    void stripePromise
      .then(async (stripe) => {
        const container = checkoutContainerRef.current;
        if (!stripe || !container) throw new Error('Secure checkout is unavailable right now.');
        mounted = await stripe.initEmbeddedCheckout({ fetchClientSecret: async () => clientSecret });
        if (!active) {
          mounted.destroy();
          return;
        }
        embeddedCheckoutRef.current = mounted;
        mounted.mount(container);
        setIsStarting(false);
      })
      .catch((checkoutError) => {
        if (!active) return;
        setError(checkoutError instanceof Error ? checkoutError.message : 'Unable to open secure checkout.');
        setClientSecret(null);
        setIsStarting(false);
        onStageChange('prompt');
      });

    return () => {
      active = false;
      if (embeddedCheckoutRef.current) {
        embeddedCheckoutRef.current.destroy();
        embeddedCheckoutRef.current = null;
      } else if (mounted) {
        mounted.destroy();
      }
    };
  }, [clientSecret, onStageChange]);

  const selectPreset = (cents: number) => {
    setChoice(cents);
    setError(null);
    trackEvent('pay_it_forward_amount_selected', { value: cents / 100, currency: 'USD', amount_choice: 'preset' });
  };

  const commitCustomAmount = () => {
    if (choice !== 'custom') return;
    const cents = parseDollarAmount(customAmount);
    if (Number.isInteger(cents) && cents >= PAY_IT_FORWARD_MINIMUM_CENTS) {
      trackEvent('pay_it_forward_amount_selected', { value: cents / 100, currency: 'USD', amount_choice: 'custom' });
    }
  };

  const startCheckout = async () => {
    if (isStarting) return;
    if (!hasValidAmount || typeof amountCents !== 'number') {
      setError(`Please choose an amount of at least ${dollars(PAY_IT_FORWARD_MINIMUM_CENTS)}.`);
      return;
    }

    const dedicationName = beeName.trim() || firstName(donorName) || 'A friend of the garden';
    const signature = `${amountCents}|${dedicationName}`;
    if (attemptRef.current?.signature !== signature) {
      attemptRef.current = { signature, key: createCorrelationId() };
    }

    setError(null);
    setIsStarting(true);
    trackEvent('pay_it_forward_checkout_started', { value: amountCents / 100, currency: 'USD' });

    try {
      const { clientSecret: secret, checkoutSessionId } = await createDonationCheckoutSession(
        {
          mode: 'one_time',
          kind: 'pay_it_forward',
          seedRequestRef: donationRef,
          amountCents,
          returnUrl: `${window.location.origin}/donate?session_id={CHECKOUT_SESSION_ID}`,
          donorName: donorName.trim() || undefined,
          donorEmail: donorEmail.trim() || undefined,
          dedicationName,
        },
        authSession,
        { idempotencyKey: attemptRef.current.key },
      );
      rememberPendingDonation(checkoutSessionId, { mode: 'one_time', amountCents, kind: 'pay_it_forward' });
      setClientSecret(secret);
      onStageChange('checkout');
    } catch (checkoutError) {
      setError(checkoutError instanceof Error ? checkoutError.message : 'Unable to start checkout.');
      setIsStarting(false);
    }
  };

  const backToAmounts = () => {
    embeddedCheckoutRef.current?.destroy();
    embeddedCheckoutRef.current = null;
    setClientSecret(null);
    setIsStarting(false);
    // The session that was open is abandoned; a new try is a new attempt.
    attemptRef.current = null;
    onStageChange('prompt');
  };

  if (clientSecret) {
    return (
      <section className="pay-it-forward" aria-labelledby={`${idBase}-checkout-title`}>
        <h3 id={`${idBase}-checkout-title`} className="pay-it-forward__title">
          Secure checkout for your {typeof amountCents === 'number' ? dollars(amountCents) : ''} gift
        </h3>
        {isStarting ? <p className="pay-it-forward__text">Opening secure checkout…</p> : null}
        <div ref={checkoutContainerRef} className="pay-it-forward__checkout" />
        <button type="button" className="ok-btn ok-btn--ghost" onClick={backToAmounts}>
          Back
        </button>
      </section>
    );
  }

  return (
    <section className="pay-it-forward" aria-labelledby={`${idBase}-title`}>
      <h3 id={`${idBase}-title`} className="pay-it-forward__title">Help mail the next packet</h3>
      <p className="pay-it-forward__text">
        The seeds are free, saved from Olivia&apos;s garden. Postage is what it costs us to send them.
        If you&apos;d like, a small gift covers stamps for the next few growers and places a permanent
        acrylic bee in the garden with your name on it.
      </p>
      <p className="pay-it-forward__text pay-it-forward__text--muted">
        This is optional. Your seeds are on their way either way.
      </p>

      <fieldset className="pay-it-forward__amounts">
        <legend className="seed-request__label">Gift amount</legend>
        <div className="pay-it-forward__chips">
          {PAY_IT_FORWARD_PRESETS.map((cents) => (
            <label key={cents} className="pay-it-forward__chip">
              <input
                type="radio"
                name={`${idBase}-amount`}
                checked={choice === cents}
                onChange={() => selectPreset(cents)}
                disabled={isStarting}
              />
              <span>{dollars(cents)}</span>
            </label>
          ))}
          <label className="pay-it-forward__chip">
            <input
              type="radio"
              name={`${idBase}-amount`}
              checked={choice === 'custom'}
              onChange={() => {
                setChoice('custom');
                setError(null);
              }}
              disabled={isStarting}
            />
            <span>Other</span>
          </label>
        </div>
        {choice === 'custom' ? (
          <label className="seed-request__field pay-it-forward__custom">
            <span className="seed-request__label">Other amount in dollars</span>
            <input
              className="seed-request__input"
              inputMode="decimal"
              autoComplete="off"
              placeholder="3.00"
              value={customAmount}
              onChange={(event) => setCustomAmount(event.target.value)}
              onBlur={commitCustomAmount}
              aria-invalid={customInvalid}
              aria-describedby={`${idBase}-custom-hint`}
              disabled={isStarting}
            />
            <span id={`${idBase}-custom-hint`} className="pay-it-forward__hint">
              {customInvalid
                ? `Enter at least ${dollars(PAY_IT_FORWARD_MINIMUM_CENTS)}, like 3 or 7.50.`
                : `${dollars(PAY_IT_FORWARD_MINIMUM_CENTS)} minimum.`}
            </span>
          </label>
        ) : null}
      </fieldset>

      <label className="seed-request__field">
        <span className="seed-request__label">Name for the bee</span>
        <input
          className="seed-request__input"
          value={beeName}
          maxLength={80}
          onChange={(event) => setBeeName(event.target.value)}
          disabled={isStarting}
        />
      </label>

      {error ? <p className="seed-request__error" role="alert">{error}</p> : null}

      <div className="pay-it-forward__actions">
        <button
          type="button"
          className="ok-btn ok-btn--primary"
          onClick={() => void startCheckout()}
          disabled={!hasValidAmount || isStarting}
        >
          {isStarting ? 'Opening checkout…' : 'Pay it forward'}
        </button>
        <button type="button" className="ok-btn ok-btn--ghost" onClick={onDecline} disabled={isStarting}>
          No thanks, I&apos;m all set
        </button>
      </div>
      <p className="pay-it-forward__hint">
        Gifts to Olivia&apos;s Garden Foundation are tax-deductible. Stripe handles payment and emails your receipt.
      </p>
    </section>
  );
}
