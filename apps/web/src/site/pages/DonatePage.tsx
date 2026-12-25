import { Showcase } from './Stories';
import { useEffect, useRef, useState } from 'react';
import type { StripeEmbeddedCheckout } from '@stripe/stripe-js';
import { Button, FormFeedback } from '@olivias/ui';
import type { AuthSession } from '../../auth/session';
import { trackEvent, trackEventOnce } from '../../observability/analytics';
import { CtaButton, PageHero } from '../chrome';
import { NewsletterSignup } from '../components/NewsletterSignup';
import { foundationOrganization } from '../organization';
import { ResponsiveImage } from '../responsive-images';
import {
  createDonationCheckoutSession,
  donationEventParams,
  getDonationCheckoutSessionStatus,
  getStripe,
  readPendingDonation,
  rememberPendingDonation,
  type DonationCheckoutSessionStatus,
  type DonationKind,
  type DonationMode,
} from '../../donations/checkout';

/**
 * What kind of gift a returned checkout was. The API reads it back from the
 * Stripe session itself; the browser's pending record is only a fallback for
 * an older API that does not send it.
 */
function completedDonationKind(status: DonationCheckoutSessionStatus): DonationKind | undefined {
  return status.donationKind ?? readPendingDonation(status.sessionId)?.kind;
}

export function DonatePage({
  onNavigate,
  authSession,
}: {
  onNavigate: (path: string) => void;
  authSession: AuthSession | null;
}) {
  const initialReturnedSessionId = typeof window === 'undefined'
    ? null
    : new URLSearchParams(window.location.search).get('session_id');
  const [selectedMode, setSelectedMode] = useState<DonationMode>('one_time');
  const [selectedAmount, setSelectedAmount] = useState(2500);
  const [customAmount, setCustomAmount] = useState('');
  const [anonymousDonation, setAnonymousDonation] = useState(false);
  const [donorName, setDonorName] = useState(authSession?.user.name ?? '');
  const [donorEmail, setDonorEmail] = useState(authSession?.user.email ?? '');
  const [dedicationName, setDedicationName] = useState('');
  const [tShirtPreference, setTShirtPreference] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(Boolean(initialReturnedSessionId));
  const [error, setError] = useState<string | null>(null);
  const [checkoutClientSecret, setCheckoutClientSecret] = useState<string | null>(null);
  const [returnedSessionId, setReturnedSessionId] = useState(initialReturnedSessionId);
  const [checkoutStatus, setCheckoutStatus] = useState<DonationCheckoutSessionStatus | null>(null);
  const checkoutContainerRef = useRef<HTMLDivElement | null>(null);
  const embeddedCheckoutRef = useRef<StripeEmbeddedCheckout | null>(null);

  useEffect(() => {
    if (authSession?.user.name) {
      setDonorName((current) => current || authSession.user.name || '');
    }
    if (authSession?.user.email) {
      setDonorEmail((current) => current || authSession.user.email || '');
    }
  }, [authSession?.user.email, authSession?.user.name]);

  useEffect(() => {
    if (anonymousDonation) {
      setDonorName('');
      setDonorEmail('');
      return;
    }

    if (authSession?.user.name) {
      setDonorName((current) => current || authSession.user.name || '');
    }
    if (authSession?.user.email) {
      setDonorEmail((current) => current || authSession.user.email || '');
    }
  }, [anonymousDonation, authSession?.user.email, authSession?.user.name]);

  const effectiveAmount = customAmount.trim()
    ? Math.round(Number(customAmount) * 100)
    : selectedAmount;
  const trimmedDonorName = donorName.trim();
  const trimmedDonorEmail = donorEmail.trim();
  const trimmedDedicationName = dedicationName.trim();
  const trimmedTShirtPreference = tShirtPreference.trim();
  const hasValidAmount = Number.isFinite(effectiveAmount) && effectiveAmount >= 500;
  const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedDonorEmail);
  const hasRequiredDonationFields = Boolean(
    (anonymousDonation || trimmedDonorName)
      && (anonymousDonation || hasValidEmail)
      && (anonymousDonation || trimmedDedicationName)
      && (selectedMode === 'one_time' || trimmedTShirtPreference),
  );

  useEffect(() => {
    if (!returnedSessionId) {
      setCheckoutStatus(null);
      setIsCheckingStatus(false);
      return;
    }

    let active = true;
    setIsCheckingStatus(true);
    setError(null);

    void getDonationCheckoutSessionStatus(returnedSessionId)
      .then((status) => {
        if (!active) {
          return;
        }

        setCheckoutStatus(status);
        // Stripe can report a session as `complete` while payment is still
        // pending (delayed methods). Only a paid session counts as a donation;
        // delayed successes are still recorded server-side in admin.
        if (status.status === 'complete' && status.paymentStatus === 'paid') {
          const pending = readPendingDonation(status.sessionId);
          const kind = completedDonationKind(status);
          const valueCents = typeof status.amountTotalCents === 'number'
            ? status.amountTotalCents
            : pending?.amountCents;
          trackEventOnce(
            `donation_completed:${status.sessionId}`,
            'donation_completed',
            donationEventParams(pending),
          );
          // A seed program sponsorship (#456). Browser analytics only: the
          // backend's settled gifts are the authority for what was given.
          if (kind === 'sponsorship' && typeof valueCents === 'number') {
            trackEventOnce(
              `sponsorship_checkout_completed:${status.sessionId}`,
              'sponsorship_checkout_completed',
              { value: valueCents / 100, currency: 'USD' },
            );
          }
          // A gift made from the seed request confirmation (#454).
          if (kind === 'pay_it_forward' && typeof valueCents === 'number') {
            trackEventOnce(
              `pay_it_forward_checkout_completed:${status.sessionId}`,
              'pay_it_forward_checkout_completed',
              { value: valueCents / 100, currency: 'USD' },
            );
          }
        }
      })
      .catch((statusError) => {
        if (!active) {
          return;
        }

        setError(statusError instanceof Error ? statusError.message : 'Unable to confirm donation status.');
      })
      .finally(() => {
        if (active) {
          setIsCheckingStatus(false);
        }
      });

    return () => {
      active = false;
    };
  }, [returnedSessionId]);

  useEffect(() => {
    if (!checkoutClientSecret || !checkoutContainerRef.current) {
      return;
    }

    const stripePromise = getStripe();
    if (!stripePromise) {
      setError('Secure checkout is not configured for this environment yet.');
      setCheckoutClientSecret(null);
      setIsSubmitting(false);
      return;
    }

    let active = true;
    let mountedCheckout: StripeEmbeddedCheckout | null = null;

    void stripePromise
      .then(async (stripe) => {
        if (!stripe) {
          throw new Error('Secure checkout is unavailable right now.');
        }

        const checkoutContainer = checkoutContainerRef.current;
        if (!checkoutContainer) {
          throw new Error('Secure checkout is unavailable right now.');
        }

        mountedCheckout = await stripe.initEmbeddedCheckout({
          fetchClientSecret: async () => checkoutClientSecret,
        });

        if (!active) {
          mountedCheckout.destroy();
          return;
        }

        embeddedCheckoutRef.current = mountedCheckout;
        mountedCheckout.mount(checkoutContainer);
        setIsSubmitting(false);
      })
      .catch((checkoutError) => {
        if (!active) {
          return;
        }

        setError(checkoutError instanceof Error ? checkoutError.message : 'Unable to open secure checkout.');
        setCheckoutClientSecret(null);
        setIsSubmitting(false);
      });

    return () => {
      active = false;
      if (embeddedCheckoutRef.current) {
        embeddedCheckoutRef.current.destroy();
        embeddedCheckoutRef.current = null;
      } else if (mountedCheckout) {
        mountedCheckout.destroy();
      }
    };
  }, [checkoutClientSecret]);

  const resetCheckoutExperience = () => {
    embeddedCheckoutRef.current?.destroy();
    embeddedCheckoutRef.current = null;
    setCheckoutClientSecret(null);
    setCheckoutStatus(null);
    setReturnedSessionId(null);
    setIsCheckingStatus(false);
    setIsSubmitting(false);
    setError(null);

    if (typeof window !== 'undefined') {
      window.history.replaceState({}, '', window.location.pathname);
    }
  };

  const startCheckout = async (mode: DonationMode) => {
    setError(null);

    if (!hasValidAmount) {
      setError('Please choose or enter a donation of at least $5.');
      return;
    }
    if (!anonymousDonation && !trimmedDonorName) {
      setError('Please enter the donor name before continuing.');
      return;
    }
    if (!anonymousDonation && !hasValidEmail) {
      setError('Please enter a valid email address before continuing.');
      return;
    }
    if (!anonymousDonation && !trimmedDedicationName) {
      setError('Please choose who the bee should be named after before continuing.');
      return;
    }
    if (mode === 'recurring' && !trimmedTShirtPreference) {
      setError('Please add a t-shirt preference before starting Garden Club checkout.');
      return;
    }

    setIsSubmitting(true);

    try {
      const { clientSecret, checkoutSessionId } = await createDonationCheckoutSession(
        {
          mode,
          amountCents: effectiveAmount,
          returnUrl: `${window.location.origin}/donate?session_id={CHECKOUT_SESSION_ID}`,
          anonymousDonation,
          donorName: anonymousDonation ? undefined : (trimmedDonorName || undefined),
          donorEmail: anonymousDonation ? undefined : (trimmedDonorEmail || undefined),
          dedicationName: trimmedDedicationName || undefined,
          tShirtPreference: mode === 'recurring' ? (trimmedTShirtPreference || undefined) : undefined,
        },
        authSession,
      );

      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', window.location.pathname);
      }

      const pendingDonation = { mode, amountCents: effectiveAmount };
      rememberPendingDonation(checkoutSessionId, pendingDonation);
      trackEvent('donation_checkout_started', donationEventParams(pendingDonation));

      setReturnedSessionId(null);
      setCheckoutStatus(null);
      setCheckoutClientSecret(clientSecret);
    } catch (checkoutError) {
      setError(checkoutError instanceof Error ? checkoutError.message : 'Unable to start checkout.');
      setIsSubmitting(false);
    }
  };

  const completedKind = checkoutStatus ? completedDonationKind(checkoutStatus) : undefined;

  return (
    <>
      <PageHero
        title="Plant something permanent in Olivia's Garden."
        body="Help keep seeds, tools, animal care, and hands-on learning growing. Every donor receives a permanent named marker in the memorial garden."
        className="donate-hero"
        titleClassName="donate-hero__title"
        actions={checkoutStatus?.status === 'complete' ? undefined : (
          <CtaButton href="#donate-options">Choose your gift</CtaButton>
        )}
        aside={(
          <div className="donate-hero__aside-card">
            <p className="donate-hero__eyebrow">This year&apos;s garden marker</p>
            <div className="donate-hero__bee">
              <ResponsiveImage
                className="donate-hero__bee-image"
                src="/images/donate/bee-example.png"
                alt="This year's bee garden marker."
                sizes="(max-width: 900px) 100vw, 18rem"
              />
            </div>
            <p className="donate-hero__aside-title">A named bee joins the garden for every donor.</p>
            <p className="page-text">
              Garden Club members also receive a free t-shirt when they begin their monthly support.
            </p>
          </div>
        )}
      />

      <section className="donate-checkout" id="donate-options" aria-label="Donation options">
        {isCheckingStatus ? (
          <div className="donate-status-card donate-status-card--neutral">
            <p className="donate-status-card__eyebrow">Checking donation</p>
            <h3>We&apos;re confirming your checkout session.</h3>
            <p>Give us a moment to read the latest payment status.</p>
          </div>
        ) : null}

        {checkoutStatus?.status === 'complete' && checkoutStatus.paymentStatus !== 'paid' && checkoutStatus.paymentStatus !== 'no_payment_required' ? (
          <div className="donate-status-card donate-status-card--neutral">
            <p className="donate-status-card__eyebrow">Payment processing</p>
            <h3>Thank you. Your payment is still processing.</h3>
            <p>
              Some payment methods, like bank transfers, take a few business days to clear. If you
              have questions about your gift, email{' '}
              <a href={`mailto:${foundationOrganization.contactEmail}`}>{foundationOrganization.contactEmail}</a>.
            </p>
            <div className="donate-status-card__actions">
              <Button className="site-cta" variant="secondary" onClick={resetCheckoutExperience}>Back to donation options</Button>
            </div>
          </div>
        ) : null}

        {checkoutStatus?.status === 'complete' && (checkoutStatus.paymentStatus === 'paid' || checkoutStatus.paymentStatus === 'no_payment_required') ? (
          <div className="donate-status-card donate-status-card--success">
            <p className="donate-status-card__eyebrow">Donation complete</p>
            <h3>Your gift is in.</h3>
            {completedKind === 'sponsorship' ? (
              <p>
                Thank you for sponsoring free seeds. We won&apos;t publish your name or organization
                unless you said we could, and we&apos;ll check with you first.
              </p>
            ) : (
              <p>
                Your donation was marked complete, and we&apos;ll use the details from checkout
                to add the donor&apos;s permanent bee to the garden.
              </p>
            )}
            {checkoutStatus.customerEmail ? (
              <p>
                A tax-deductible receipt has been emailed to {checkoutStatus.customerEmail}.{' '}
                {foundationOrganization.legalName}, EIN {foundationOrganization.ein}.
              </p>
            ) : (
              <p>
                A tax-deductible receipt is on its way. {foundationOrganization.legalName},
                EIN {foundationOrganization.ein}.
              </p>
            )}
            <div className="donate-status-card__actions">
              <Button className="site-cta" variant="secondary" onClick={resetCheckoutExperience}>Make another gift</Button>
              <CtaButton
                href="/impact"
                onClick={(event) => {
                  event.preventDefault();
                  onNavigate('/impact');
                }}
                variant="secondary"
              >
                See the impact
              </CtaButton>
            </div>
            <NewsletterSignup
              source="donate"
              heading="Want updates on your gift’s impact?"
              description="We’ll send the occasional note about the garden, workshops, and how donations are put to work. Unsubscribe anytime."
              className="donate-status-card__newsletter"
            />
          </div>
        ) : null}

        {checkoutStatus && checkoutStatus.status !== 'complete' ? (
          <div className="donate-status-card donate-status-card--warning">
            <p className="donate-status-card__eyebrow">Checkout still open</p>
            <h3>Your checkout was not completed yet.</h3>
            <p>
              You can review your donation details below and start a fresh secure checkout when
              you&apos;re ready.
            </p>
            <div className="donate-status-card__actions">
              <Button className="site-cta" variant="secondary" onClick={resetCheckoutExperience}>Start a new checkout</Button>
            </div>
          </div>
        ) : null}

        {checkoutStatus?.status === 'complete' ? null : (
          <div className="donate-form-card">
            <h2 className="donate-form-card__title">Choose your gift</h2>
            {checkoutClientSecret ? (
              <div className="donate-embedded-checkout">
                <div className="donate-embedded-checkout__header">
                  <div>
                    <p className="donate-embedded-checkout__eyebrow">Secure payment</p>
                    <h3>Secure checkout is ready below.</h3>
                    <p>Complete the payment here without leaving the donate page.</p>
                  </div>
                  <Button className="site-cta" variant="secondary" onClick={resetCheckoutExperience}>
                    Go back
                  </Button>
                </div>
                <div className="donate-embedded-checkout__mount" ref={checkoutContainerRef} />
              </div>
            ) : (
              <>
                <div className="donate-mode-toggle" role="group" aria-label="Donation frequency">
                  <button
                    type="button"
                    className={`donate-mode-toggle__button ${selectedMode === 'one_time' ? 'donate-mode-toggle__button--active' : ''}`.trim()}
                    aria-pressed={selectedMode === 'one_time'}
                    onClick={() => setSelectedMode('one_time')}
                  >
                    One-time gift
                  </button>
                  <button
                    type="button"
                    className={`donate-mode-toggle__button ${selectedMode === 'recurring' ? 'donate-mode-toggle__button--active' : ''}`.trim()}
                    aria-pressed={selectedMode === 'recurring'}
                    onClick={() => setSelectedMode('recurring')}
                  >
                    Monthly Garden Club
                  </button>
                </div>

                <div className="donate-amounts" role="group" aria-label="Donation amount">
                  {[1500, 2500, 5000, 10000].map((amount) => (
                    <button
                      key={amount}
                      type="button"
                      className={`donate-amounts__chip ${!customAmount && selectedAmount === amount ? 'donate-amounts__chip--active' : ''}`.trim()}
                      aria-pressed={!customAmount && selectedAmount === amount}
                      onClick={() => {
                        setSelectedAmount(amount);
                        setCustomAmount('');
                      }}
                    >
                      ${amount / 100}
                    </button>
                  ))}
                  <label className="donate-amounts__custom">
                    <span>Custom</span>
                    <input
                      type="number"
                      min="5"
                      step="1"
                      inputMode="numeric"
                      placeholder="Other amount"
                      value={customAmount}
                      onChange={(event) => setCustomAmount(event.target.value)}
                    />
                  </label>
                </div>

                <div className="donate-form-grid">
                  <p className="donate-form-grid__required-note">
                    {anonymousDonation
                      ? 'Your details stay private. Any dedication you enter will appear on your bee in the garden.'
                      : 'Fields marked * are required to make a donation.'}
                  </p>
                  <label>
                    <span>Name {!anonymousDonation ? <span className="donate-form-grid__required-mark" aria-hidden="true">*</span> : null}</span>
                    <input
                      type="text"
                      value={donorName}
                      onChange={(event) => setDonorName(event.target.value)}
                      placeholder={anonymousDonation ? '' : 'Your name'}
                      required={!anonymousDonation}
                      disabled={anonymousDonation}
                    />
                  </label>
                  <label>
                    <span>Email {!anonymousDonation ? <span className="donate-form-grid__required-mark" aria-hidden="true">*</span> : null}</span>
                    <input
                      type="email"
                      value={donorEmail}
                      onChange={(event) => setDonorEmail(event.target.value)}
                      placeholder={anonymousDonation ? '' : 'you@example.com'}
                      required={!anonymousDonation}
                      disabled={anonymousDonation}
                    />
                  </label>
                  <label className="donate-form-grid__dedication">
                    <span className="donate-form-grid__dedication-label">
                      Who should we name your bee after? {!anonymousDonation ? <span className="donate-form-grid__required-mark" aria-hidden="true">*</span> : null}
                    </span>
                    <small className="donate-form-grid__dedication-note">
                      {anonymousDonation
                        ? 'Leave this blank and we’ll give your bee a playful name like “Anonymous • Bumble McShy”.'
                        : 'Use your name, your family name, or honor someone you love.'}
                    </small>
                    <input
                      type="text"
                      value={dedicationName}
                      onChange={(event) => setDedicationName(event.target.value)}
                      placeholder={anonymousDonation ? 'Optional dedication' : 'Your name, family name, or in honor of someone'}
                      required={!anonymousDonation}
                    />
                  </label>
                  <label className="donate-form-grid__anonymous-toggle">
                    <input
                      type="checkbox"
                      checked={anonymousDonation}
                      onChange={(event) => setAnonymousDonation(event.target.checked)}
                    />
                    <span className="donate-form-grid__anonymous-toggle-label">Keep this donation anonymous</span>
                  </label>
                  {selectedMode === 'recurring' ? (
                    <label>
                      <span>T-shirt choice <span className="donate-form-grid__required-mark" aria-hidden="true">*</span></span>
                      <input
                        type="text"
                        value={tShirtPreference}
                        onChange={(event) => setTShirtPreference(event.target.value)}
                        placeholder="Size, color, or style preference"
                        required
                      />
                    </label>
                  ) : null}
                </div>

                <div className="donate-form-card__footer">
                  <div className="donate-form-card__summary-block">
                    <p className="donate-form-card__summary-eyebrow">Gift summary</p>
                    <p className="donate-form-card__summary">
                      {selectedMode === 'recurring' ? 'Garden Club' : 'One-time donation'}: ${(effectiveAmount / 100).toFixed(2)}
                    </p>
                    <p className="donate-form-card__legal-note">
                      {foundationOrganization.legalName} is a 501(c)(3) nonprofit (EIN {foundationOrganization.ein}).
                      Donations are tax-deductible to the extent permitted by law.
                    </p>
                    <p className="page-text">
                      {selectedMode === 'recurring'
                        ? 'Begins monthly support and includes your free t-shirt at signup.'
                        : 'Includes a permanent bee placed in the memorial garden in your honor, no matter the amount.'}
                    </p>
                    {selectedMode === 'recurring' ? (
                      <p className="page-text donate-form-card__cancel-note">
                        Cancel anytime from{' '}
                        <a
                          href="/profile"
                          onClick={(event) => {
                            event.preventDefault();
                            onNavigate('/profile');
                          }}
                        >
                          your profile
                        </a>
                        .
                      </p>
                    ) : null}
                  </div>
                  <div className="donate-form-card__cta-group">
                    <Button
                      className="site-cta donate-form-card__cta"
                      onClick={() => void startCheckout(selectedMode)}
                      disabled={isSubmitting || !hasValidAmount || !hasRequiredDonationFields}
                    >
                      {isSubmitting ? 'Opening secure checkout...' : selectedMode === 'recurring' ? 'Become a monthly member' : 'Make donation'}
                    </Button>
                    <p className="donate-form-card__checkout-note">
                      Secure checkout. No account required.
                    </p>
                  </div>
                </div>

                {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}
              </>
            )}
          </div>
        )}

        <aside className="donate-alternate">
          <p className="donate-alternate__eyebrow">Other ways to help</p>
          <h3>Support can also look like time, supplies, seeds, or a larger sponsorship conversation.</h3>
          <p>
            If donating today is not the right fit, we can still point you toward the best next
            step.
          </p>
          <div className="donate-alternate__actions">
            <CtaButton
              href="/get-involved"
              onClick={(event) => {
                event.preventDefault();
                onNavigate('/get-involved');
              }}
              variant="secondary"
            >
              Get involved
            </CtaButton>
            <CtaButton
              href="/contact"
              onClick={(event) => {
                event.preventDefault();
                onNavigate('/contact');
              }}
              variant="secondary"
            >
              Contact us directly
            </CtaButton>
          </div>
        </aside>
      </section>

      <section className="donate-story-band">
        <div className="donate-story-band__copy">
          <h2>A donation should feel like belonging, not just a transaction.</h2>
          <div className="donate-story-band__body">
            <p className="page-text">
              Support goes into seeds, animal care, tools, educational materials, and the practical
              work of keeping the foundation active for families who want to learn how to grow,
              tend, and share food.
            </p>
            <p className="page-text">
              We tell that story in the memorial garden itself. Every donor has a permanent acrylic
              marker placed there in their honor, regardless of donation size. The animal changes each
              year so the installation keeps growing while still marking a moment in the life of
              the garden.
            </p>
          </div>
        </div>

        <figure className="donate-story-band__photo">
          <ResponsiveImage
            src="/images/about/monarchs.jpg"
            alt="Butterflies and garden plants on the foundation grounds."
            sizes="(max-width: 900px) 100vw, 38vw"
          />
          <figcaption>
            The marker changes each year, but the idea stays the same: your gift becomes part of
            the living story of the garden.
          </figcaption>
        </figure>
      </section>

      <section className="page-section donate-other-ways" aria-label="Other ways to give">
        <h2>Other ways to give</h2>
        <p className="page-text">
          Larger gifts often come through other channels. However you give, make checks and
          transfers out to {foundationOrganization.legalName}, EIN {foundationOrganization.ein}.
        </p>
        <ul className="donate-other-ways__list">
          <li className="donate-other-ways__item">
            <h3>Donor-advised funds (DAF)</h3>
            <p>
              Recommend a grant through Fidelity Charitable, Schwab Charitable, or your DAF sponsor
              to {foundationOrganization.legalName}, EIN {foundationOrganization.ein}, at the mailing
              address below.
            </p>
          </li>
          <li className="donate-other-ways__item">
            <h3>Stock and securities</h3>
            <p>
              Gifts of appreciated stock can be tax-advantaged. Email{' '}
              <a href={`mailto:${foundationOrganization.contactEmail}`}>{foundationOrganization.contactEmail}</a>{' '}
              for transfer instructions.
            </p>
          </li>
          <li className="donate-other-ways__item">
            <h3>Employer matching gifts</h3>
            <p>
              Many employers match charitable donations. Ask your HR team for our legal name,{' '}
              {foundationOrganization.legalName}, and EIN {foundationOrganization.ein}.
            </p>
          </li>
          <li className="donate-other-ways__item">
            <h3>Mailed checks</h3>
            <p>
              Make checks payable to {foundationOrganization.legalName} and mail to{' '}
              {foundationOrganization.mailingAddress.line1}, {foundationOrganization.mailingAddress.city},{' '}
              {foundationOrganization.mailingAddress.region} {foundationOrganization.mailingAddress.postalCode}.
            </p>
          </li>
          <li className="donate-other-ways__item">
            <h3>Sponsor free seeds</h3>
            <p>
              Individuals and businesses can sponsor the free seed program with a larger gift.{' '}
              <a
                href="/sponsor-seeds"
                onClick={(event) => {
                  event.preventDefault();
                  onNavigate('/sponsor-seeds');
                }}
              >
                Learn about sponsorships
              </a>
              .
            </p>
          </li>
          <li className="donate-other-ways__item">
            <h3>In-kind donations</h3>
            <p>
              Seeds, tools, supplies, and time all help. Reach out through our{' '}
              <a
                href="/contact"
                onClick={(event) => {
                  event.preventDefault();
                  onNavigate('/contact');
                }}
              >
                contact page
              </a>{' '}
              to coordinate.
            </p>
          </li>
        </ul>
        <p className="donate-form-card__legal-note">
          {foundationOrganization.legalName} is a 501(c)(3) nonprofit (EIN {foundationOrganization.ein}).
          Donations are tax-deductible to the extent permitted by law.
        </p>
      </section>
      <Showcase slug="amanda" />
    </>
  );
}
