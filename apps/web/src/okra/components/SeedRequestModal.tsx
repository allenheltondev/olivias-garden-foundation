import { useWaitlist, waitlistNotice } from '../waitlist';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AuthSession } from '../../auth/session';
import { trackEvent } from '../../observability/analytics';
import { getVisitSource } from '../../observability/visit-source';
import { createCorrelationId, createOkraHeaders, okraApiUrl } from '../api';
import { PayItForward, trackPayItForwardDismissed, type PayItForwardStage } from './PayItForward';
import '../buttons.css';
import './SubmissionModal.css';
import './SeedRequestModal.css';

export interface SeedRequestModalProps {
  open: boolean;
  onClose: () => void;
  authEnabled?: boolean;
  authSession?: AuthSession | null;
  onLogin?: () => void;
  onSignup?: () => void;
}

type FulfillmentMethod = 'mail' | 'in_person';
type Country = 'US' | 'CA';

const FOCUSABLE_SELECTOR =
  'a[href], iframe, button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const HEARD_ABOUT_US_OPTIONS = [
  { value: 'search', label: 'Online search' },
  { value: 'social_media', label: 'Social media' },
  { value: 'friend_or_family', label: 'Friend or family' },
  { value: 'news_or_blog', label: 'News article or blog' },
  { value: 'event', label: 'Event or farmers market' },
  { value: 'school_or_community_group', label: 'School or community group' },
  { value: 'other', label: 'Other' },
] as const;

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

interface FormState {
  name: string;
  email: string;
  fulfillmentMethod: FulfillmentMethod;
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  country: Country;
  visitDate: string;
  visitNotes: string;
  message: string;
  heardAboutUs: string;
  /** Opt-in to showing the first name on the "seeds sent" pin. Starts unchecked. */
  showOnMap: boolean;
}

function initialState(authSession: AuthSession | null | undefined): FormState {
  return {
    name: authSession?.user.name ?? '',
    email: authSession?.user.email ?? '',
    fulfillmentMethod: 'mail',
    line1: '',
    line2: '',
    city: '',
    region: '',
    postalCode: '',
    country: 'US',
    visitDate: '',
    visitNotes: '',
    message: '',
    heardAboutUs: '',
    showOnMap: false,
  };
}

export function SeedRequestModal({
  open,
  onClose,
  authEnabled = false,
  authSession = null,
  onLogin,
  onSignup,
}: SeedRequestModalProps) {
  const enabled = useWaitlist();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<FormState>(() => initialState(authSession));
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  // Returned by okra-api with a new request; links an optional gift to it (#454).
  const [donationRef, setDonationRef] = useState<string | null>(null);
  // okra-api says `waitlisted` when the optional waitlist is on (#455).
  const [requestStatus, setRequestStatus] = useState<'open' | 'waitlisted' | null>(null);
  const [payItForwardStage, setPayItForwardStage] = useState<PayItForwardStage>('prompt');
  const idempotencyKeyRef = useRef<string>('');
  const successHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (open) {
      setForm(initialState(authSession));
      setSubmitError(null);
      setSubmitSuccess(false);
      setDonationRef(null);
      setRequestStatus(null);
      setPayItForwardStage('prompt');
      idempotencyKeyRef.current = createCorrelationId();
    }
  }, [open, authSession]);

  const update = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  }, []);

  const missingFields = useMemo(() => {
    const missing: string[] = [];
    if (!form.name.trim()) missing.push('Your name');
    if (!form.email.trim()) {
      missing.push('Email');
    } else if (!EMAIL_PATTERN.test(form.email.trim())) {
      missing.push('A valid email');
    }
    if (form.fulfillmentMethod === 'mail') {
      if (!form.line1.trim()) missing.push('Street address');
      if (!form.city.trim()) missing.push('City');
      if (!form.region.trim()) missing.push(form.country === 'US' ? 'State' : 'Province');
      const validPostal = form.country === 'US'
        ? /^\d{5}(-\d{4})?$/
        : /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] ?\d[ABCEGHJ-NPRSTV-Z]\d$/i;
      if (!validPostal.test(form.postalCode.trim())) missing.push(form.country === 'US' ? 'Valid ZIP code' : 'Valid postal code');
    }
    return missing;
  }, [form]);

  const joiningWaitlist = enabled && form.fulfillmentMethod === 'mail';
  const canSubmit = missingFields.length === 0 && !isSubmitting;

  const handleClose = useCallback(() => {
    if (isSubmitting) return;
    if (submitSuccess && donationRef) {
      trackPayItForwardDismissed(donationRef, payItForwardStage);
    }
    onClose();
  }, [donationRef, isSubmitting, onClose, payItForwardStage, submitSuccess]);

  // While checkout is open, a stray click outside must not throw away what
  // the person has typed into the payment form; the close button still works.
  const handleBackdropClick = useCallback(() => {
    if (submitSuccess && payItForwardStage === 'checkout') return;
    handleClose();
  }, [handleClose, payItForwardStage, submitSuccess]);

  useEffect(() => {
    if (!open) return;

    const dialogElement = dialogRef.current;
    if (!dialogElement) return;

    const focusable = dialogElement.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (focusable.length > 0) focusable[0].focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
        return;
      }
      if (event.key === 'Tab') {
        const activeDialog = dialogRef.current;
        if (!activeDialog) return;
        const items = activeDialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey) {
          if (document.activeElement === first) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, handleClose]);

  // The confirmation stays until the person closes it, so they can read it
  // and decide about giving at their own pace. Focus moves to it so screen
  // reader and keyboard users land on the result.
  useEffect(() => {
    if (submitSuccess) successHeadingRef.current?.focus();
  }, [submitSuccess]);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return;
    setIsSubmitting(true);
    setSubmitError(null);

    const body: Record<string, unknown> = {
      name: form.name.trim(),
      email: form.email.trim(),
      fulfillmentMethod: form.fulfillmentMethod,
    };
    if (form.fulfillmentMethod === 'mail') {
      body.shippingAddress = {
        line1: form.line1.trim(),
        ...(form.line2.trim() ? { line2: form.line2.trim() } : {}),
        city: form.city.trim(),
        region: form.region.trim(),
        postalCode: form.postalCode.trim(),
        country: form.country,
      };
      body.showOnMap = form.showOnMap;
    } else {
      const visit: Record<string, string> = {};
      if (form.visitDate.trim()) visit.approximateDate = form.visitDate.trim();
      if (form.visitNotes.trim()) visit.notes = form.visitNotes.trim();
      if (Object.keys(visit).length > 0) body.visitDetails = visit;
    }
    if (form.fulfillmentMethod === 'mail' && form.message.trim()) body.message = form.message.trim();
    if (form.heardAboutUs) body.heardAboutUs = form.heardAboutUs;
    body.source = {
      ...(getVisitSource() ?? {}),
      submittedFrom: window.location.pathname.slice(0, 500) || '/',
    };

    try {
      const headers = createOkraHeaders({
        contentType: 'application/json',
        accessToken: authSession?.accessToken ?? null,
      });
      headers.set('Idempotency-Key', idempotencyKeyRef.current);

      const response = await fetch(okraApiUrl('/requests'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        let message = 'Something went wrong. Please try again.';
        try {
          const data = await response.json();
          if (typeof data?.message === 'string') message = data.message;
          const firstIssue = data?.details?.issues?.[0];
          if (typeof firstIssue === 'string') message = firstIssue;
        } catch {
          // ignore
        }
        setSubmitError(message);
        return;
      }

      try {
        const created = await response.json() as { donationRef?: unknown; requestStatus?: unknown };
        if (typeof created?.donationRef === 'string' && created.donationRef) {
          setDonationRef(created.donationRef);
        }
        if (created?.requestStatus === 'waitlisted' || created?.requestStatus === 'open') {
          setRequestStatus(created.requestStatus);
        }
      } catch {
        // The request is in; without a ref the confirmation just skips the ask.
      }

      trackEvent('seed_request_submitted', {
        fulfillment_method: form.fulfillmentMethod,
        country: form.fulfillmentMethod === 'mail' ? form.country : undefined,
      });
      setSubmitSuccess(true);
    } catch {
      setSubmitError('Network error. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }, [authSession, canSubmit, form]);

  if (!open) return null;

  return (
    <div className="submission-modal__backdrop" onClick={handleBackdropClick}>
      <div
        ref={dialogRef}
        className="submission-modal__dialog"
        role="dialog"
        aria-label="Request free okra seeds"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="submission-modal__header">
          <h2 className="submission-modal__title">Request free okra seeds</h2>
          <button
            type="button"
            className="submission-modal__close-btn"
            onClick={handleClose}
            aria-label="Close"
          >
            x
          </button>
        </div>

        <div className="submission-modal__body">
          {submitSuccess ? (
            <div className="seed-request__confirmation">
              <div className="submission-modal__success" role="status">
                <span className="submission-modal__success-icon" aria-hidden="true">OK</span>
                <h3 ref={successHeadingRef} tabIndex={-1} className="seed-request__confirmation-title">
                  Your seed request is in
                </h3>
                {requestStatus === 'waitlisted' ? (
                  <p>
                    You’re on the 2027 waitlist. We’re fulfilling existing requests in the January batch.
                    We don’t have a shipping date for your packet yet. We’ll email you when it’s on the way.
                    Donations don’t change your place in line.
                  </p>
                ) : requestStatus === 'open' ? (
                  <p>Your request is open. {form.fulfillmentMethod === 'mail' ? 'We’ll email you when your seeds are on the way.' : 'We’ll email you about pickup near McKinney.'}</p>
                ) : (
                  <p>Request received. We’ll be in touch by email.</p>
                )}
              </div>
              {authEnabled && !authSession ? (
                <section className="seed-request__account">
                  <p>No account is needed for seed requests or email updates.</p>
                  <details>
                    <summary>Join the garden community</summary>
                    <div className="submission-modal__auth-actions">
                      <button type="button" className="submission-modal__auth-button" onClick={onLogin}>
                        Log in
                      </button>
                      <button
                        type="button"
                        className="submission-modal__auth-button submission-modal__auth-button--primary"
                        onClick={onSignup}
                      >
                        Sign up
                      </button>
                    </div>
                  </details>
                </section>
              ) : null}

              {donationRef ? (
                <PayItForward
                  donationRef={donationRef}
                  donorName={form.name}
                  donorEmail={form.email}
                  fulfillmentMethod={form.fulfillmentMethod}
                  authSession={authSession}
                  onStageChange={setPayItForwardStage}
                  onDecline={handleClose}
                />
              ) : (
                <button type="button" className="ok-btn ok-btn--primary" onClick={handleClose}>
                  Done
                </button>
              )}
            </div>
          ) : (
            <>
              {joiningWaitlist && (
                <div className="seed-request__waitlist" role="note" aria-live="polite">
                  <strong>2027 waitlist for mailed seeds</strong>
                  <p>{waitlistNotice}</p>
                  <p>Local pickup near McKinney, Texas, is still available without joining the waitlist.</p>
                </div>
              )}
              <section className="submission-modal__section">
                <h3 className="submission-modal__section-heading">Your details</h3>
                <p className="seed-request__hint">* Required · No account needed</p>
                <div className="seed-request__grid">
                  <label className="seed-request__field">
                    <span className="seed-request__label">Name</span>
                    <input
                      className="seed-request__input"
                      type="text"
                      required
                      value={form.name}
                      onChange={(e) => update('name', e.target.value)}
                      disabled={isSubmitting}
                      autoComplete="name"
                    />
                  </label>
                  <label className="seed-request__field">
                    <span className="seed-request__label">Email</span>
                    <input
                      className="seed-request__input"
                      type="email"
                      required
                      value={form.email}
                      onChange={(e) => update('email', e.target.value)}
                      disabled={isSubmitting}
                      autoComplete="email"
                    />
                  </label>
                </div>
              </section>

              <section className="submission-modal__section">
                <h3 className="submission-modal__section-heading">How should we get them to you?</h3>
                <p className="seed-request__hint">
                  We can only mail seeds within the United States and Canada. If you&apos;re
                  planning a visit, we offer local pickup near McKinney, Texas.
                </p>
                <div className="seed-request__toggle" role="radiogroup" aria-label="Fulfillment method">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.fulfillmentMethod === 'mail'}
                    className={`seed-request__toggle-btn${form.fulfillmentMethod === 'mail' ? ' seed-request__toggle-btn--active' : ''}`}
                    onClick={() => update('fulfillmentMethod', 'mail')}
                    disabled={isSubmitting}
                  >
                    Mail to me (US / Canada)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.fulfillmentMethod === 'in_person'}
                    className={`seed-request__toggle-btn${form.fulfillmentMethod === 'in_person' ? ' seed-request__toggle-btn--active' : ''}`}
                    onClick={() => update('fulfillmentMethod', 'in_person')}
                    disabled={isSubmitting}
                  >
                    In-person exchange
                  </button>
                </div>

                {form.fulfillmentMethod === 'mail' ? (
                  <div className="seed-request__grid seed-request__grid--address">
                    <label className="seed-request__field seed-request__field--wide">
                      <span className="seed-request__label">Street address</span>
                      <input
                        className="seed-request__input"
                        type="text"
                        required
                        value={form.line1}
                        onChange={(e) => update('line1', e.target.value)}
                        disabled={isSubmitting}
                        autoComplete="address-line1"
                      />
                    </label>
                    <label className="seed-request__field seed-request__field--wide">
                      <span className="seed-request__label">Apartment / suite (optional)</span>
                      <input
                        className="seed-request__input"
                        type="text"
                        value={form.line2}
                        onChange={(e) => update('line2', e.target.value)}
                        disabled={isSubmitting}
                        autoComplete="address-line2"
                      />
                    </label>
                    <label className="seed-request__field">
                      <span className="seed-request__label">City</span>
                      <input
                        className="seed-request__input"
                        type="text"
                        required
                        value={form.city}
                        onChange={(e) => update('city', e.target.value)}
                        disabled={isSubmitting}
                        autoComplete="address-level2"
                      />
                    </label>
                    <label className="seed-request__field">
                      <span className="seed-request__label">Country</span>
                      <select
                        className="seed-request__input"
                        required
                        value={form.country}
                        onChange={(e) => update('country', e.target.value as Country)}
                        disabled={isSubmitting}
                      >
                        <option value="US">United States</option>
                        <option value="CA">Canada</option>
                      </select>
                    </label>
                    <label className="seed-request__field">
                      <span className="seed-request__label">{form.country === 'US' ? 'State' : 'Province'}</span>
                      <input
                        className="seed-request__input"
                        type="text"
                        required
                        placeholder={form.country === 'US' ? 'TX' : 'ON'}
                        value={form.region}
                        onChange={(e) => update('region', e.target.value)}
                        disabled={isSubmitting}
                        autoComplete="address-level1"
                      />
                    </label>
                    <label className="seed-request__field">
                      <span className="seed-request__label">{form.country === 'US' ? 'ZIP code' : 'Postal code'}</span>
                      <input
                        className="seed-request__input"
                        type="text"
                        required
                        placeholder={form.country === 'US' ? '75069 or 75069-1234' : 'K1A 0B1'}
                        value={form.postalCode}
                        onChange={(e) => update('postalCode', e.target.value)}
                        disabled={isSubmitting}
                        autoComplete="postal-code"
                      />
                    </label>
                    <label className="seed-request__consent seed-request__field--wide">
                      <input
                        type="checkbox"
                        checked={form.showOnMap}
                        onChange={(e) => update('showOnMap', e.target.checked)}
                        disabled={isSubmitting}
                      />
                      <span>
                        Show my first name on the map. By default the public pin shows only your city
                        and mailing month &mdash; never your street address or last name.
                      </span>
                    </label>
                  </div>
                ) : (
                  <div className="seed-request__grid">
                    <label className="seed-request__field seed-request__field--wide">
                      <span className="seed-request__label">When do you think you&apos;ll visit?</span>
                      <input
                        className="seed-request__input"
                        type="text"
                        placeholder="e.g. late May or early summer"
                        value={form.visitDate}
                        onChange={(e) => update('visitDate', e.target.value)}
                        disabled={isSubmitting}
                      />
                    </label>
                    <label className="seed-request__field seed-request__field--wide">
                      <span className="seed-request__label">Anything we should know?</span>
                      <textarea
                        className="seed-request__input seed-request__textarea"
                        rows={3}
                        value={form.visitNotes}
                        onChange={(e) => update('visitNotes', e.target.value)}
                        disabled={isSubmitting}
                      />
                    </label>
                  </div>
                )}
              </section>

              <section className="submission-modal__section">
                <h3 className="submission-modal__section-heading">Additional details (optional)</h3>
                <div className="seed-request__grid">
                  {form.fulfillmentMethod === 'mail' && (
                    <label className="seed-request__field seed-request__field--wide">
                      <span className="seed-request__label">Message</span>
                      <textarea
                        className="seed-request__input seed-request__textarea"
                        rows={3}
                        placeholder="Tell us a bit about where these seeds are going."
                        value={form.message}
                        onChange={(e) => update('message', e.target.value)}
                        disabled={isSubmitting}
                      />
                    </label>
                  )}
                  <label className="seed-request__field seed-request__field--wide">
                    <span className="seed-request__label">How did you hear about us? (optional)</span>
                    <select
                      className="seed-request__input"
                      value={form.heardAboutUs}
                      onChange={(e) => update('heardAboutUs', e.target.value)}
                      disabled={isSubmitting}
                    >
                      <option value="">Select one</option>
                      {HEARD_ABOUT_US_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </section>

              <section className="submission-modal__section submission-modal__section--submit">
                {submitError ? (
                  <p className="seed-request__error" role="alert">{submitError}</p>
                ) : null}
                {missingFields.length > 0 ? (
                  <p className="seed-request__hint">Still needed: {missingFields.join(', ')}</p>
                ) : null}
                {form.fulfillmentMethod === 'mail' && (
                  <p className="seed-request__hint" role="status">
                    {enabled ? 'You’re joining the 2027 waitlist. We don’t have a shipping date yet.' : enabled === false
                      ? 'We’ll email you when your seeds are on the way.'
                      : 'We’ll confirm your request status after you submit.'}
                  </p>
                )}
                <button
                  type="button"
                  className="ok-btn ok-btn--primary ok-btn--lg seed-request__submit"
                  onClick={handleSubmit}
                  disabled={!canSubmit}
                >
                  {isSubmitting ? 'Sending…' : joiningWaitlist ? 'Join the 2027 waitlist' : 'Send my request'}
                </button>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
