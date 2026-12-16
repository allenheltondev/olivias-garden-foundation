// Donation checkout helpers shared by the donate page, the pay-it-forward
// ask after a seed request (#454) and seed program sponsorships (#456). Both use the same web-api endpoint, the
// same Stripe embedded checkout, and return to /donate?session_id=... where
// the completion is confirmed and counted.
// The /pure entry loads Stripe.js only when getStripe() is first called.
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe } from '@stripe/stripe-js';
import type { AuthSession } from '../auth/session';
import { stripePublishableKey, webApiBase } from './config';
import { campaignEventParams } from '../observability/visit-source';

export type DonationMode = 'one_time' | 'recurring';
export type DonationKind = 'standard' | 'pay_it_forward' | 'sponsorship';
export type SponsorType = 'individual' | 'organization';

export const STANDARD_MINIMUM_CENTS = 500;
export const PAY_IT_FORWARD_MINIMUM_CENTS = 300;

export type DonationCheckoutRequest = {
  mode: DonationMode;
  amountCents: number;
  returnUrl: string;
  kind?: DonationKind;
  seedRequestRef?: string;
  /** Sponsorships only (#456). */
  sponsorType?: SponsorType;
  organizationName?: string;
  /** Separate, explicit consent to be named publicly; never implied. */
  publicRecognitionConsent?: boolean;
  anonymousDonation?: boolean;
  donorName?: string;
  donorEmail?: string;
  dedicationName?: string;
  tShirtPreference?: string;
};

export type DonationCheckoutResponse = {
  clientSecret: string;
  checkoutSessionId: string;
};

export type DonationCheckoutSessionStatus = {
  sessionId: string;
  status: string;
  paymentStatus: string | null;
  customerEmail: string | null;
  /** Validated from the Stripe session's metadata; absent from older API versions. */
  donationKind?: DonationKind;
  amountTotalCents?: number | null;
};

let stripePromise: Promise<Stripe | null> | null = null;

/** Stripe.js, loaded on first use so pages that never check out don't fetch it. */
export function getStripe(): Promise<Stripe | null> | null {
  if (!stripePublishableKey) return null;
  stripePromise ??= loadStripe(stripePublishableKey);
  return stripePromise;
}

// Stripe returns to /donate?session_id=... after a full page load, so the gift
// type and amount are stashed per checkout session for the completion event.
// localStorage (not sessionStorage) so the details survive a return in another
// tab; entries expire so abandoned checkouts don't pile up.
const PENDING_DONATION_KEY_PREFIX = 'ogf:pending-donation:';
const PENDING_DONATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type PendingDonation = { mode: DonationMode; amountCents: number; kind?: DonationKind };

function prunePendingDonations(now: number) {
  for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(PENDING_DONATION_KEY_PREFIX)) continue;
    try {
      const { savedAt } = JSON.parse(window.localStorage.getItem(key) ?? '{}') as { savedAt?: number };
      if (typeof savedAt !== 'number' || now - savedAt > PENDING_DONATION_TTL_MS) {
        window.localStorage.removeItem(key);
      }
    } catch {
      window.localStorage.removeItem(key);
    }
  }
}

export function rememberPendingDonation(checkoutSessionId: string, donation: PendingDonation) {
  try {
    const now = Date.now();
    prunePendingDonations(now);
    window.localStorage.setItem(
      `${PENDING_DONATION_KEY_PREFIX}${checkoutSessionId}`,
      JSON.stringify({ ...donation, savedAt: now }),
    );
  } catch {
    // Best-effort only; the completion event falls back to an unknown type.
  }
}

export function readPendingDonation(checkoutSessionId: string): PendingDonation | null {
  try {
    const raw = window.localStorage.getItem(`${PENDING_DONATION_KEY_PREFIX}${checkoutSessionId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingDonation>;
    if ((parsed.mode === 'one_time' || parsed.mode === 'recurring') && typeof parsed.amountCents === 'number') {
      return {
        mode: parsed.mode,
        amountCents: parsed.amountCents,
        kind: parsed.kind === 'pay_it_forward' || parsed.kind === 'sponsorship' ? parsed.kind : 'standard',
      };
    }
  } catch {
    // Ignore unreadable storage.
  }
  return null;
}

export function donationEventParams(donation: PendingDonation | null) {
  return {
    donation_type: donation?.mode ?? 'unknown',
    value: donation ? donation.amountCents / 100 : undefined,
    currency: donation ? 'USD' : undefined,
    ...campaignEventParams(),
  };
}

export function createCorrelationId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }

  return `ogf-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function webApiUrl(path: string) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${webApiBase}${normalizedPath}`;
}

/**
 * Whole cents for a dollar amount typed by a person ("5", "7.50", "$10"), or
 * NaN when it isn't a plain amount with at most two decimals.
 */
export function parseDollarAmount(value: string): number {
  const cleaned = value.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return Number.NaN;
  return Math.round(Number(cleaned) * 100);
}

export async function createDonationCheckoutSession(
  payload: DonationCheckoutRequest,
  authSession: AuthSession | null,
  { idempotencyKey }: { idempotencyKey?: string } = {},
): Promise<DonationCheckoutResponse> {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'X-Correlation-Id': createCorrelationId(),
  });

  if (authSession?.accessToken) {
    headers.set('Authorization', `Bearer ${authSession.accessToken}`);
  }
  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey);
  }

  try {
    const response = await fetch(webApiUrl('/donations/checkout-session'), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let message = 'Unable to start donation checkout right now.';

      try {
        const body = await response.json() as { error?: string };
        if (typeof body.error === 'string' && body.error.trim()) {
          message = body.error;
        }
      } catch {
        // Keep the generic fallback message.
      }

      throw new Error(message);
    }

    return await response.json() as DonationCheckoutResponse;
  } catch (error) {
    if (error instanceof Error && error.message.trim() && error.message !== 'Failed to fetch') {
      throw error;
    }

    throw new Error('Unable to reach secure checkout right now. Please try again in a moment.');
  }
}

export async function getDonationCheckoutSessionStatus(sessionId: string): Promise<DonationCheckoutSessionStatus> {
  try {
    const response = await fetch(`${webApiUrl('/donations/checkout-session-status')}?session_id=${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      headers: {
        'X-Correlation-Id': createCorrelationId(),
      },
    });

    if (!response.ok) {
      let message = 'Unable to confirm donation status right now.';

      try {
        const body = await response.json() as { error?: string };
        if (typeof body.error === 'string' && body.error.trim()) {
          message = body.error;
        }
      } catch {
        // Keep the generic fallback message.
      }

      throw new Error(message);
    }

    return await response.json() as DonationCheckoutSessionStatus;
  } catch (error) {
    if (error instanceof Error && error.message.trim() && error.message !== 'Failed to fetch') {
      throw error;
    }

    throw new Error('We could not confirm your donation status right now. Please refresh or try again shortly.');
  }
}
