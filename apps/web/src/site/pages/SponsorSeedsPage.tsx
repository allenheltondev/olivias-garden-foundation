import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { StripeEmbeddedCheckout } from '@stripe/stripe-js';
import { Button, FormFeedback } from '@olivias/ui';
import type { AuthSession } from '../../auth/session';
import {
  createCorrelationId,
  createDonationCheckoutSession,
  getStripe,
  rememberPendingDonation,
  type SponsorType,
} from '../../donations/checkout';
import {
  SPONSORSHIP_MINIMUM_CENTS,
  SPONSORSHIP_ORGANIZATION_NAME_MAX,
  SPONSORSHIP_PRESETS,
  describeEstimate,
  fetchSponsorshipImpact,
  formatDollars,
  parseSponsorshipAmount,
  type SponsorshipImpact,
} from '../../donations/sponsorship';
import { trackEvent } from '../../observability/analytics';
import { PageHero, Section } from '../chrome';
import { foundationOrganization } from '../organization';

type AmountChoice = number | 'custom' | null;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Seed program sponsorships (#456). Same Stripe checkout and settlement as any
 * one-time donation, tagged as a sponsorship. Seeds stay free; a sponsorship
 * never affects who can request seeds or the order they are filled in. Nothing
 * about a sponsor is published without their separate, explicit consent.
 */
export function SponsorSeedsPage({
  onNavigate,
  authSession,
}: {
  onNavigate: (path: string) => void;
  authSession: AuthSession | null;
}) {
  const idBase = useId();
  const [choice, setChoice] = useState<AmountChoice>(null);
  const [customAmount, setCustomAmount] = useState('');
  const [sponsorType, setSponsorType] = useState<SponsorType>('individual');
  const [organizationName, setOrganizationName] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [recognition, setRecognition] = useState(false);
  const [name, setName] = useState(authSession?.user.name ?? '');
  const [email, setEmail] = useState(authSession?.user.email ?? '');
  const [impact, setImpact] = useState<SponsorshipImpact | null>(null);
  const [customImpact, setCustomImpact] = useState<SponsorshipImpact | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const checkoutContainerRef = useRef<HTMLDivElement | null>(null);
  const embeddedCheckoutRef = useRef<StripeEmbeddedCheckout | null>(null);
  const errorRef = useRef<HTMLParagraphElement | null>(null);
  // One Idempotency-Key per checkout attempt: a retry of the same sponsorship
  // reuses it, any change to what is sent starts a new attempt.
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const amountCents = choice === 'custom'
    ? parseSponsorshipAmount(customAmount)
    : choice;
  const customInvalid = choice === 'custom' && customAmount.trim() !== '' && parseSponsorshipAmount(customAmount) === null;

  useEffect(() => {
    trackEvent('sponsorship_page_viewed');
  }, []);

  // Impact estimates come from the server, so they follow the cost admins set.
  useEffect(() => {
    const controller = new AbortController();
    fetchSponsorshipImpact({ signal: controller.signal })
      .then(setImpact)
      .catch(() => {
        // No estimate is shown rather than a guessed one.
        if (!controller.signal.aborted) setImpact({ available: false, presets: [] });
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setCustomImpact(null);
    const cents = choice === 'custom' ? parseSponsorshipAmount(customAmount) : null;
    if (cents === null) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSponsorshipImpact({ amountCents: cents, signal: controller.signal })
        .then(setCustomImpact)
        .catch(() => {});
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [choice, customAmount]);

  useEffect(() => {
    if (anonymous) {
      setRecognition(false);
    }
  }, [anonymous]);

  useEffect(() => {
    if (!clientSecret || !checkoutContainerRef.current) return;

    const stripePromise = getStripe();
    if (!stripePromise) {
      setError('Secure checkout is not available right now.');
      setClientSecret(null);
      setIsStarting(false);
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
  }, [clientSecret]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const selectPreset = (cents: number) => {
    setChoice(cents);
    setError(null);
    trackEvent('sponsorship_amount_selected', { value: cents / 100, currency: 'USD', amount_choice: 'preset' });
  };

  const commitCustomAmount = () => {
    if (choice !== 'custom') return;
    const cents = parseSponsorshipAmount(customAmount);
    if (cents !== null) {
      trackEvent('sponsorship_amount_selected', { value: cents / 100, currency: 'USD', amount_choice: 'custom' });
    }
  };

  const backToDetails = () => {
    embeddedCheckoutRef.current?.destroy();
    embeddedCheckoutRef.current = null;
    setClientSecret(null);
    setIsStarting(false);
    // The session that was open is abandoned; a new try is a new attempt.
    attemptRef.current = null;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isStarting) return;

    if (typeof amountCents !== 'number' || !Number.isInteger(amountCents)) {
      setError(choice === 'custom'
        ? `Enter an amount of at least ${formatDollars(SPONSORSHIP_MINIMUM_CENTS)}, like 150 or 1,200.`
        : 'Please choose a sponsorship amount.');
      return;
    }
    const trimmedEmail = email.trim();
    if (!anonymous && trimmedEmail && !EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Please enter a valid email address, or leave it blank and use the email on your receipt.');
      return;
    }

    const trimmedOrganization = sponsorType === 'organization' && !anonymous ? organizationName.trim() : '';
    const request = {
      amountCents,
      sponsorType,
      organizationName: trimmedOrganization || undefined,
      anonymousDonation: anonymous,
      publicRecognitionConsent: !anonymous && recognition,
      donorName: anonymous ? undefined : (name.trim() || undefined),
      donorEmail: anonymous ? undefined : (trimmedEmail || undefined),
    };
    const signature = JSON.stringify(request);
    if (attemptRef.current?.signature !== signature) {
      attemptRef.current = { signature, key: createCorrelationId() };
    }

    setError(null);
    setIsStarting(true);
    trackEvent('sponsorship_checkout_started', {
      value: amountCents / 100,
      currency: 'USD',
      sponsor_type: sponsorType,
      anonymous,
    });

    try {
      const { clientSecret: secret, checkoutSessionId } = await createDonationCheckoutSession(
        {
          mode: 'one_time',
          kind: 'sponsorship',
          returnUrl: `${window.location.origin}/donate?session_id={CHECKOUT_SESSION_ID}`,
          ...request,
        },
        authSession,
        { idempotencyKey: attemptRef.current.key },
      );
      rememberPendingDonation(checkoutSessionId, { mode: 'one_time', amountCents, kind: 'sponsorship' });
      setClientSecret(secret);
    } catch (checkoutError) {
      setError(checkoutError instanceof Error ? checkoutError.message : 'Unable to start checkout.');
      setIsStarting(false);
    }
  };

  const estimateFor = (cents: number) => describeEstimate(impact?.presets.find((preset) => preset.amountCents === cents));
  const customEstimate = describeEstimate(customImpact?.custom);
  const estimatesUnavailable = impact !== null && !impact.available;

  return (
    <div className="sponsor-seeds-page">
      <PageHero
        title="Help Olivia's garden reach more people"
        titleClassName="sponsor-seeds-hero__title"
        body="Your sponsorship helps us provide free seeds to people who want to grow something meaningful and spread kindness in Olivia's memory. Individuals and businesses are welcome."
      />

      <Section
        title="Choose a sponsorship"
        intro="The seeds stay free for everyone who asks. Sponsoring never changes who can request seeds or the order requests are filled."
      >
        {clientSecret ? (
          <div className="sponsor-seeds-checkout" aria-live="polite">
            <h3>Secure checkout for your {typeof amountCents === 'number' ? formatDollars(amountCents) : ''} sponsorship</h3>
            {isStarting ? <p>Opening secure checkout…</p> : null}
            <div ref={checkoutContainerRef} className="sponsor-seeds-checkout__mount" />
            <Button variant="secondary" onClick={backToDetails}>Back</Button>
          </div>
        ) : (
          <form className="sponsor-seeds-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <fieldset className="sponsor-seeds-fieldset">
              <legend>Sponsorship amount</legend>
              <div className="sponsor-seeds-amounts">
                {SPONSORSHIP_PRESETS.map((cents) => {
                  const estimate = estimateFor(cents);
                  return (
                    <label key={cents} className="sponsor-seeds-amount">
                      <input
                        type="radio"
                        name={`${idBase}-amount`}
                        checked={choice === cents}
                        onChange={() => selectPreset(cents)}
                        disabled={isStarting}
                      />
                      <span className="sponsor-seeds-amount__card">
                        <span className="sponsor-seeds-amount__value">{formatDollars(cents)}</span>
                        {estimate ? <span className="sponsor-seeds-amount__estimate">{estimate}</span> : null}
                      </span>
                    </label>
                  );
                })}
                <label className="sponsor-seeds-amount">
                  <input
                    type="radio"
                    name={`${idBase}-amount`}
                    checked={choice === 'custom'}
                    onChange={() => { setChoice('custom'); setError(null); }}
                    disabled={isStarting}
                  />
                  <span className="sponsor-seeds-amount__card">
                    <span className="sponsor-seeds-amount__value">Other amount</span>
                  </span>
                </label>
              </div>
              {choice === 'custom' ? (
                <div className="sponsor-seeds-field">
                  <label htmlFor={`${idBase}-custom`}>Amount in dollars</label>
                  <input
                    id={`${idBase}-custom`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="150"
                    value={customAmount}
                    onChange={(event) => setCustomAmount(event.target.value)}
                    onBlur={commitCustomAmount}
                    aria-invalid={customInvalid}
                    aria-describedby={`${idBase}-custom-hint`}
                    disabled={isStarting}
                  />
                  <p id={`${idBase}-custom-hint`} className="sponsor-seeds-hint">
                    {customInvalid
                      ? `Enter at least ${formatDollars(SPONSORSHIP_MINIMUM_CENTS)}, like 150 or 1,200.`
                      : `${formatDollars(SPONSORSHIP_MINIMUM_CENTS)} minimum.`}
                    {customEstimate ? ` ${customEstimate}.` : ''}
                  </p>
                </div>
              ) : null}
              <p className="sponsor-seeds-hint" id={`${idBase}-estimate-note`}>
                {estimatesUnavailable
                  ? 'Packet estimates are not available right now. Your sponsorship still helps cover the cost of mailing free seeds.'
                  : 'Packet estimates are rough: they use our current estimated cost per packet and card processing fees, and round down. They are not a promise of packets sent, and not a count of people or families helped.'}
              </p>
            </fieldset>

            <fieldset className="sponsor-seeds-fieldset">
              <legend>Who is sponsoring?</legend>
              <div className="sponsor-seeds-choices">
                <label className="sponsor-seeds-choice">
                  <input
                    type="radio"
                    name={`${idBase}-type`}
                    checked={sponsorType === 'individual'}
                    onChange={() => setSponsorType('individual')}
                    disabled={isStarting}
                  />
                  <span>An individual</span>
                </label>
                <label className="sponsor-seeds-choice">
                  <input
                    type="radio"
                    name={`${idBase}-type`}
                    checked={sponsorType === 'organization'}
                    onChange={() => setSponsorType('organization')}
                    disabled={isStarting}
                  />
                  <span>A business or organization</span>
                </label>
              </div>

              {sponsorType === 'organization' && !anonymous ? (
                <div className="sponsor-seeds-field">
                  <label htmlFor={`${idBase}-org`}>Organization name (optional)</label>
                  <input
                    id={`${idBase}-org`}
                    value={organizationName}
                    maxLength={SPONSORSHIP_ORGANIZATION_NAME_MAX}
                    autoComplete="organization"
                    onChange={(event) => setOrganizationName(event.target.value)}
                    disabled={isStarting}
                  />
                </div>
              ) : null}

              <label className="sponsor-seeds-check">
                <input
                  type="checkbox"
                  checked={anonymous}
                  onChange={(event) => setAnonymous(event.target.checked)}
                  disabled={isStarting}
                />
                <span>Give anonymously. We won&apos;t record your name or organization with this gift. Stripe still collects what it needs for your receipt.</span>
              </label>

              {!anonymous ? (
                <div className="sponsor-seeds-row">
                  <div className="sponsor-seeds-field">
                    <label htmlFor={`${idBase}-name`}>Your name (optional)</label>
                    <input
                      id={`${idBase}-name`}
                      value={name}
                      autoComplete="name"
                      maxLength={200}
                      onChange={(event) => setName(event.target.value)}
                      disabled={isStarting}
                    />
                  </div>
                  <div className="sponsor-seeds-field">
                    <label htmlFor={`${idBase}-email`}>Email for your receipt (optional)</label>
                    <input
                      id={`${idBase}-email`}
                      type="email"
                      value={email}
                      autoComplete="email"
                      maxLength={320}
                      onChange={(event) => setEmail(event.target.value)}
                      disabled={isStarting}
                    />
                  </div>
                </div>
              ) : null}
            </fieldset>

            <fieldset className="sponsor-seeds-fieldset">
              <legend>Public recognition</legend>
              <label className="sponsor-seeds-check">
                <input
                  type="checkbox"
                  checked={recognition}
                  onChange={(event) => setRecognition(event.target.checked)}
                  disabled={isStarting || anonymous}
                  aria-describedby={`${idBase}-recognition-hint`}
                />
                <span>Yes, you may publicly thank me or my organization as a seed program sponsor.</span>
              </label>
              <p id={`${idBase}-recognition-hint`} className="sponsor-seeds-hint">
                {anonymous
                  ? 'Not available for anonymous gifts.'
                  : 'Optional and separate from your gift. We never publish sponsor details without this, and we will confirm the wording with you first.'}
              </p>
            </fieldset>

            {error ? (
              <p ref={errorRef} tabIndex={-1} role="alert" className="sponsor-seeds-error">{error}</p>
            ) : null}

            <Button type="submit" loading={isStarting} disabled={isStarting}>
              {isStarting ? 'Opening checkout…' : 'Continue to secure checkout'}
            </Button>
            <p className="sponsor-seeds-hint">
              Payment runs through Stripe, which emails your receipt. Your sponsorship is a general gift to{' '}
              {foundationOrganization.legalName} (EIN {foundationOrganization.ein}), tracked as support for the free
              seed program. It helps cover seed mailing costs, but it is not held as a restricted fund. Gifts are
              tax-deductible to the extent permitted by law.
            </p>
          </form>
        )}
        <FormFeedback tone="info" className="sponsor-seeds-note">
          Prefer to give another way, or want to talk about a bigger partnership? See{' '}
          <a
            href="/partners"
            onClick={(event) => { event.preventDefault(); onNavigate('/partners'); }}
          >
            partner with us
          </a>
          {' '}or the{' '}
          <a
            href="/donate"
            onClick={(event) => { event.preventDefault(); onNavigate('/donate'); }}
          >
            main donation page
          </a>.
        </FormFeedback>
      </Section>
    </div>
  );
}

