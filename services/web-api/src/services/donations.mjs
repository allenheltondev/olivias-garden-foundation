import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { createDbClient } from '../../scripts/db-client.mjs';
import { resolveOptionalAuthContext } from './auth.mjs';
import {
  SEED_REQUEST_REF_PATTERN_SOURCE,
  getSeedRequestRefKey,
  isWellFormedSeedRequestRef,
  verifySeedRequestRef
} from './seed-request-ref.mjs';
import {
  persistWorkshopCheckoutCompletion,
  persistWorkshopCheckoutExpiry,
  persistWorkshopRefund
} from './workshops.mjs';

const eventBridge = new EventBridgeClient({});

export const STANDARD_MINIMUM_CENTS = 500;
export const PAY_IT_FORWARD_MINIMUM_CENTS = 300;
const DONATION_KINDS = ['standard', 'pay_it_forward', 'sponsorship'];

// Seed program sponsorships (#456) are one-time gifts through the same
// checkout and settlement as every other donation, tagged with
// donation_kind = 'sponsorship' so reports can tell them apart. The tag is
// attribution only: it creates no restricted fund and no entitlement. Seeds
// stay free, and a sponsorship has no bearing on who can request seeds or on
// the order requests are filled.
const SPONSOR_TYPES = ['individual', 'organization'];
export const SPONSORSHIP_ORGANIZATION_NAME_MAX = 120;

// seedRequestRef is the signed donationRef okra-api returns to the person who
// just submitted a seed request (never the request id); see
// seed-request-ref.mjs. It tags the gift for reporting, reads nothing back and
// grants nothing beyond the pay-it-forward minimum for that one gift.
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_:-]{8,128}$/;

// Stripe reports these when a completed session's money is in hand.
const SETTLED_CHECKOUT_PAYMENT_STATUSES = new Set(['paid', 'no_payment_required']);

export const donationCheckoutSessionSchema = {
  type: 'object',
  required: ['mode', 'amountCents', 'returnUrl'],
  additionalProperties: false,
  properties: {
    mode: {
      type: 'string',
      enum: ['one_time', 'recurring']
    },
    // The floor here is the lowest any kind allows; validateCheckoutPayload
    // applies each kind's own minimum (standard 500, pay_it_forward 300).
    amountCents: {
      type: 'integer',
      minimum: PAY_IT_FORWARD_MINIMUM_CENTS
    },
    kind: {
      type: 'string',
      enum: ['standard', 'pay_it_forward', 'sponsorship']
    },
    sponsorType: {
      type: 'string',
      enum: ['individual', 'organization']
    },
    organizationName: {
      type: 'string'
    },
    // Separate, explicit consent to be named publicly. Never implied by
    // giving, by choosing organization, or by any other field.
    publicRecognitionConsent: {
      type: 'boolean'
    },
    seedRequestRef: {
      type: 'string',
      pattern: SEED_REQUEST_REF_PATTERN_SOURCE
    },
    returnUrl: {
      type: 'string',
      minLength: 1
    },
    anonymousDonation: {
      type: 'boolean'
    },
    donorName: {
      type: 'string'
    },
    donorEmail: {
      type: 'string'
    },
    dedicationName: {
      type: 'string'
    },
    tShirtPreference: {
      type: 'string'
    }
  }
};

const productionAllowedReturnOrigins = [
  'https://oliviasgarden.org',
  'https://www.oliviasgarden.org'
];

const localDevAllowedReturnOrigins = [
  'http://localhost:4173',
  'http://localhost:4174',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:4174'
];

function getDefaultAllowedReturnOrigins() {
  if (process.env.FOUNDATION_ENVIRONMENT === 'prod') {
    return productionAllowedReturnOrigins;
  }
  return [...productionAllowedReturnOrigins, ...localDevAllowedReturnOrigins];
}

function requiredEnvVar(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`${name} is not configured`);
  }

  return value.trim();
}

function normalizeMode(mode) {
  if (mode === 'one_time' || mode === 'recurring') {
    return mode;
  }

  throw new Error('mode must be one of: one_time, recurring');
}

function parseOptionalUuid(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }

  return value.trim();
}

function readMetadata(metadata, key) {
  const value = metadata?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function extractMode(metadata) {
  return readMetadata(metadata, 'donation_mode');
}

function extractDonationKind(metadata) {
  const kind = readMetadata(metadata, 'donation_kind');
  return DONATION_KINDS.includes(kind) ? kind : 'standard';
}

function extractSponsorType(metadata) {
  const type = readMetadata(metadata, 'sponsor_type');
  return SPONSOR_TYPES.includes(type) ? type : 'individual';
}

function extractAnonymousDonation(metadata) {
  return readMetadata(metadata, 'anonymous_donation') === 'true';
}

function getAllowedReturnOrigins() {
  const configuredOrigins = (process.env.ALLOWED_RETURN_URL_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return new Set([...getDefaultAllowedReturnOrigins(), ...configuredOrigins]);
}

function parseAndValidateReturnUrl(returnUrl) {
  if (typeof returnUrl !== 'string' || !returnUrl.trim()) {
    throw new Error('returnUrl is required');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(returnUrl);
  } catch {
    throw new Error('returnUrl must be a valid absolute URL');
  }

  if (!getAllowedReturnOrigins().has(parsedUrl.origin)) {
    throw new Error('returnUrl origin is not allowed');
  }

  return parsedUrl;
}

async function publishDonationCompletedEvent(donation, correlationId) {
  try {
    const result = await eventBridge.send(new PutEventsCommand({
      Entries: [
        {
          Source: 'ogf.donations',
          DetailType: 'donation.completed',
          Detail: JSON.stringify({
            mode: donation.mode,
            kind: donation.kind ?? 'standard',
            sponsorType: donation.sponsorType ?? null,
            organizationName: donation.organizationName ?? null,
            publicRecognitionConsent: donation.kind === 'sponsorship' ? Boolean(donation.publicRecognitionConsent) : null,
            amountCents: donation.amountCents,
            currency: donation.currency,
            donorName: donation.donorName ?? null,
            donorEmail: donation.donorEmail ?? null,
            dedicationName: donation.dedicationName ?? null,
            tShirtPreference: donation.tShirtPreference ?? null,
            anonymous: Boolean(donation.anonymous),
            stripeCheckoutSessionId: donation.stripeCheckoutSessionId ?? null,
            stripeInvoiceId: donation.stripeInvoiceId ?? null,
            correlationId
          })
        }
      ]
    }));

    if ((result?.FailedEntryCount ?? 0) > 0) {
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        message: 'Donation EventBridge publish reported failed entries',
        failedEntryCount: result.FailedEntryCount
      }));
    }
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      correlationId,
      message: 'Failed to publish donation completed event',
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}

function normalizeKind(kind) {
  if (kind === undefined || kind === null) {
    return 'standard';
  }
  if (DONATION_KINDS.includes(kind)) {
    return kind;
  }

  throw new Error('kind must be one of: standard, pay_it_forward, sponsorship');
}

function validateSponsorshipPayload(payload, mode) {
  if (mode !== 'one_time') {
    throw new Error('Sponsorships must be one-time');
  }
  if (!SPONSOR_TYPES.includes(payload?.sponsorType)) {
    throw new Error('sponsorType must be one of: individual, organization');
  }
  const organizationName = typeof payload.organizationName === 'string' ? payload.organizationName.trim() : '';
  if (payload.organizationName !== undefined && typeof payload.organizationName !== 'string') {
    throw new Error('organizationName must be a string');
  }
  if (organizationName && payload.sponsorType !== 'organization') {
    throw new Error('organizationName is only accepted for organization sponsors');
  }
  if (organizationName.length > SPONSORSHIP_ORGANIZATION_NAME_MAX) {
    throw new Error(`organizationName must be at most ${SPONSORSHIP_ORGANIZATION_NAME_MAX} characters`);
  }
  if (payload.dedicationName !== undefined || payload.tShirtPreference !== undefined) {
    throw new Error('dedicationName and tShirtPreference are not accepted for sponsorships');
  }
  if (isAnonymousDonation(payload)) {
    // Anonymous means nothing about the sponsor is kept or shown.
    if (organizationName || payload.publicRecognitionConsent === true) {
      throw new Error('Anonymous sponsorships cannot include an organization name or public recognition');
    }
  }
}

function validateCheckoutPayload(payload) {
  const mode = normalizeMode(payload?.mode);
  const kind = normalizeKind(payload?.kind);
  const minimum = kind === 'pay_it_forward' ? PAY_IT_FORWARD_MINIMUM_CENTS : STANDARD_MINIMUM_CENTS;

  if (!Number.isInteger(payload?.amountCents) || payload.amountCents < minimum) {
    throw new Error(`amountCents must be at least ${minimum}`);
  }

  if (kind === 'pay_it_forward') {
    if (mode !== 'one_time') {
      throw new Error('Pay-it-forward gifts must be one-time');
    }
    if (!isWellFormedSeedRequestRef(payload.seedRequestRef)) {
      throw new Error('seedRequestRef is required for pay-it-forward gifts and must be the ref from the seed request');
    }
  } else if (payload?.seedRequestRef !== undefined) {
    throw new Error('seedRequestRef is only accepted for pay-it-forward gifts');
  }

  if (kind === 'sponsorship') {
    validateSponsorshipPayload(payload, mode);
  } else if (
    payload?.sponsorType !== undefined
    || payload?.organizationName !== undefined
    || payload?.publicRecognitionConsent !== undefined
  ) {
    throw new Error('sponsorType, organizationName and publicRecognitionConsent are only accepted for sponsorships');
  }

  parseAndValidateReturnUrl(payload?.returnUrl);
  return { mode, kind };
}

/**
 * The client's Idempotency-Key for one checkout attempt, or null when none was
 * sent. Stripe replays the same session for a repeated key, so a double click
 * or a retried request cannot open two checkouts for one attempt.
 */
export function parseIdempotencyKey(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new Error('Idempotency-Key must be 8-128 letters, digits, dashes, underscores or colons');
  }

  return value;
}

function isAnonymousDonation(payload) {
  return payload?.anonymousDonation === true;
}

function buildCheckoutDescription(mode, dedicationName, kind = 'standard') {
  if (kind === 'sponsorship') {
    return 'Sponsorship of the free seed program: general support that helps cover the cost of mailing free okra seed packets.';
  }
  const baseDescription = mode === 'recurring'
    ? 'Monthly Garden Club membership with a permanent bee in the garden and a free t-shirt.'
    : kind === 'pay_it_forward'
      ? 'Pay-it-forward gift that helps mail free okra seeds to the next grower, with a permanent acrylic bee placed in the garden.'
      : 'One-time gift with a permanent acrylic bee placed in the garden.';

  if (!dedicationName) {
    return baseDescription;
  }

  return `${baseDescription} Bee dedication: ${dedicationName}.`;
}

function stripeHeaders(stripeSecretKey, idempotencyKey) {
  return {
    authorization: `Basic ${Buffer.from(`${stripeSecretKey}:`).toString('base64')}`,
    'content-type': 'application/x-www-form-urlencoded',
    ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {})
  };
}

async function createStripeCustomer(stripeSecretKey, donorName, donorEmail, dedicationName, authContext, correlationId) {
  if (!donorEmail) {
    return null;
  }

  const params = new URLSearchParams();
  params.set('email', donorEmail);

  if (donorName) {
    params.set('name', donorName);
  }
  if (dedicationName) {
    params.set('metadata[dedication_name]', dedicationName);
  }
  if (authContext?.userId) {
    params.set('metadata[user_id]', authContext.userId);
  }

  try {
    const response = await fetch('https://api.stripe.com/v1/customers', {
      method: 'POST',
      headers: stripeHeaders(stripeSecretKey),
      body: params
    });

    if (!response.ok) {
      console.warn(JSON.stringify({
        level: 'warn',
        correlationId,
        status: response.status,
        message: 'Stripe customer prefill creation failed'
      }));
      return null;
    }

    const payload = await response.json();
    return typeof payload.id === 'string' && payload.id ? payload.id : null;
  } catch (error) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      message: 'Stripe customer prefill request failed',
      error: error instanceof Error ? error.message : String(error)
    }));
    return null;
  }
}

function buildCheckoutForm(payload, authContext, customerId = null) {
  const mode = normalizeMode(payload.mode);
  const kind = normalizeKind(payload.kind);
  const returnUrl = parseAndValidateReturnUrl(payload.returnUrl);
  const anonymousDonation = isAnonymousDonation(payload);
  const donorName = anonymousDonation ? undefined : (payload.donorName?.trim() || authContext?.name || undefined);
  const donorEmail = anonymousDonation ? undefined : (payload.donorEmail?.trim() || authContext?.email || undefined);
  const dedicationName = payload.dedicationName?.trim() || undefined;
  const tShirtPreference = payload.tShirtPreference?.trim() || undefined;
  const sponsorOrganization = kind === 'sponsorship' && payload.sponsorType === 'organization' && !anonymousDonation
    ? (payload.organizationName?.trim() || undefined)
    : undefined;

  const params = new URLSearchParams();
  params.set('ui_mode', 'embedded_page');
  params.set('mode', mode === 'recurring' ? 'subscription' : 'payment');
  params.set('return_url', returnUrl.toString());
  params.set('redirect_on_completion', 'always');
  params.set('billing_address_collection', 'auto');
  params.set('submit_type', 'donate');
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', 'usd');
  params.set(
    'line_items[0][price_data][product_data][name]',
    mode === 'recurring'
      ? "Olivia's Garden Garden Club"
      : kind === 'sponsorship' ? "Olivia's Garden Seed Program Sponsorship" : "Olivia's Garden Donation"
  );
  params.set(
    'line_items[0][price_data][product_data][description]',
    buildCheckoutDescription(mode, dedicationName, kind)
  );
  params.set('line_items[0][price_data][unit_amount]', String(payload.amountCents));
  params.set('metadata[donation_mode]', mode);
  params.set('metadata[anonymous_donation]', anonymousDonation ? 'true' : 'false');
  params.set('metadata[donation_kind]', kind);
  if (kind === 'pay_it_forward') {
    params.set('metadata[seed_request_ref]', payload.seedRequestRef);
  }
  if (kind === 'sponsorship') {
    params.set('metadata[sponsor_type]', payload.sponsorType);
    params.set('metadata[public_recognition_consent]', payload.publicRecognitionConsent === true ? 'true' : 'false');
    if (sponsorOrganization) {
      params.set('metadata[sponsor_organization]', sponsorOrganization);
    }
  }

  if (mode === 'recurring') {
    params.set('line_items[0][price_data][recurring][interval]', 'month');
  } else if (!customerId) {
    params.set('customer_creation', 'always');
  }
  if (authContext?.userId) {
    params.set('metadata[user_id]', authContext.userId);
  }
  if (customerId) {
    params.set('customer', customerId);
  }
  if (donorName) {
    params.set('metadata[donor_name]', donorName);
  }
  if (!customerId && donorEmail) {
    params.set('customer_email', donorEmail);
  }
  if (donorEmail) {
    params.set('metadata[donor_email]', donorEmail);
  }
  if (dedicationName) {
    params.set('metadata[dedication_name]', dedicationName);
  }
  if (tShirtPreference) {
    params.set('metadata[t_shirt_preference]', tShirtPreference);
  }

  return params;
}

async function applyUserDonationSummary(client, userId, amountCents, mode, customerId, subscriptionId, tShirtPreference) {
  const gardenClubStatus = mode === 'recurring' ? 'active' : null;

  await client.query(
    `
      update users
         set donation_total_cents = donation_total_cents + $2,
             donation_count = donation_count + 1,
             last_donated_at = now(),
             last_donation_mode = $3,
             stripe_donor_customer_id = coalesce($4, stripe_donor_customer_id),
             stripe_garden_club_subscription_id = coalesce($5, stripe_garden_club_subscription_id),
             garden_club_status = coalesce($6, garden_club_status),
             garden_club_t_shirt_preference = coalesce($7, garden_club_t_shirt_preference),
             updated_at = now()
       where id = $1
         and deleted_at is null
    `,
    [userId, amountCents, mode, customerId, subscriptionId, gardenClubStatus, tShirtPreference]
  );
}

async function runInTransaction(client, work) {
  await client.query('BEGIN');

  try {
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function findDonationIdentity(client, subscriptionId) {
  const result = await client.query(
    `
      select donor_name, donor_email, dedication_name, t_shirt_preference, anonymous_donation
        from donation_events
       where stripe_subscription_id = $1
       order by (stripe_checkout_session_id is not null) desc, created_at, id
       limit 1
    `,
    [subscriptionId]
  );

  return result.rows[0] ?? null;
}

function checkoutTargetStatus(eventType, object) {
  if (eventType === 'checkout.session.async_payment_succeeded') {
    return 'paid';
  }
  if (eventType === 'checkout.session.async_payment_failed') {
    return 'failed';
  }

  return SETTLED_CHECKOUT_PAYMENT_STATUSES.has(object.payment_status) ? 'paid' : 'pending';
}

/**
 * Record a donation checkout session, counting it only once it is paid (#424).
 *
 * checkout.session.completed records the gift: 'paid' when Stripe already has
 * the money, otherwise 'pending' (a bank debit or other delayed method).
 * checkout.session.async_payment_succeeded / _failed then move a pending gift
 * to 'paid' or 'failed'. Events can arrive more than once and in any order, so
 * each session is handled under a transaction-scoped advisory lock: at most
 * one row per session, a settled row never changes back, and the donor's
 * totals and the donation.completed event happen only on the move to 'paid'.
 */
async function settleCheckoutSession(client, eventId, eventType, object, correlationId) {
  const metadata = object.metadata ?? null;
  const mode = extractMode(metadata);

  // Donations and the store share the same Stripe partner event bus, so this
  // consumer also sees non-donation checkouts. Donation flows always set
  // metadata.donation_mode; absence of that marker means the event belongs to
  // a different consumer (e.g. the store) and we must not record it as a
  // donation.
  if (!mode) {
    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      eventId,
      eventType,
      message: 'Skipping checkout session event without donation_mode metadata'
    }));
    return;
  }

  const checkoutSessionId = object.id ?? null;
  if (!checkoutSessionId) {
    throw new Error('Stripe checkout session event missing session id');
  }

  const targetStatus = checkoutTargetStatus(eventType, object);
  const anonymousDonation = extractAnonymousDonation(metadata);
  const amountCents = Number(object.amount_total ?? 0);
  const currency = object.currency ?? 'usd';
  const donorName = readMetadata(metadata, 'donor_name');
  const donorEmail = readMetadata(metadata, 'donor_email');
  const dedicationName = readMetadata(metadata, 'dedication_name');
  const tShirtPreference = readMetadata(metadata, 't_shirt_preference');
  const donationKind = extractDonationKind(metadata);
  const sponsorType = donationKind === 'sponsorship' ? extractSponsorType(metadata) : null;
  const sponsorOrganizationName = donationKind === 'sponsorship' && !anonymousDonation
    ? readMetadata(metadata, 'sponsor_organization')
    : null;
  // Recognition is only ever recorded when the sponsor said yes, and never
  // for an anonymous gift. It is a flag for staff to follow up on: nothing is
  // published from it automatically.
  const publicRecognitionConsent = donationKind === 'sponsorship'
    && !anonymousDonation
    && readMetadata(metadata, 'public_recognition_consent') === 'true';
  const seedRequestRef = donationKind === 'pay_it_forward' ? readMetadata(metadata, 'seed_request_ref') : null;
  const userId = parseOptionalUuid(readMetadata(metadata, 'user_id'));
  const paymentIntentId = object.payment_intent ?? null;
  const customerId = object.customer ?? null;
  const subscriptionId = object.subscription ?? null;

  const outcome = await runInTransaction(client, async () => {
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [checkoutSessionId]);

    const existingResult = await client.query(
      `
        select id, payment_status, stripe_payment_intent_id
          from donation_events
         where stripe_checkout_session_id = $1
         order by created_at asc
         limit 1
      `,
      [checkoutSessionId]
    );
    const existing = existingResult.rows?.[0] ?? null;

    // A Garden Club session's payment lives on the subscription's first
    // invoice; if that invoice was seen first, its payment intent is waiting.
    let firstInvoicePaymentIntentId = null;
    if (!paymentIntentId && !existing?.stripe_payment_intent_id && subscriptionId) {
      await lockSubscription(client, subscriptionId);
      firstInvoicePaymentIntentId = await findFirstSubscriptionPaymentIntent(client, subscriptionId);
    }

    // Refunds for this payment are handled under the same lock, so a refund
    // that arrives while this runs is either already stored (and applied
    // below) or waits and then finds the settled gift.
    const lockedPaymentIntentId = paymentIntentId ?? existing?.stripe_payment_intent_id ?? firstInvoicePaymentIntentId;
    if (lockedPaymentIntentId) {
      await lockPaymentIntent(client, lockedPaymentIntentId);
    }

    if (!existing) {
      const insertResult = await client.query(
        `
          insert into donation_events (
            stripe_event_id, stripe_checkout_session_id, stripe_payment_intent_id,
            stripe_customer_id, stripe_subscription_id, user_id, donation_mode, amount_cents,
            currency, donor_name, donor_email, dedication_name, t_shirt_preference,
            payment_status, paid_at, failed_at, donation_kind, seed_request_ref,
            sponsor_type, sponsor_organization_name, public_recognition_consent, anonymous_donation
          )
          values (
            $1, $2, $3, $4, $5, $6::uuid, $7, $8, $9, $10, $11, $12, $13,
            $14, case when $14 = 'paid' then now() end, case when $14 = 'failed' then now() end,
            $15, $16, $17, $18, $19, $20
          )
          on conflict (stripe_event_id) where stripe_event_id is not null do nothing
        `,
        [
          eventId,
          checkoutSessionId,
          lockedPaymentIntentId,
          customerId,
          subscriptionId,
          userId,
          mode,
          amountCents,
          currency,
          donorName,
          donorEmail,
          dedicationName,
          tShirtPreference,
          targetStatus,
          donationKind,
          seedRequestRef,
          sponsorType,
          sponsorOrganizationName,
          publicRecognitionConsent,
          anonymousDonation
        ]
      );

      if (insertResult.rowCount === 0) {
        return { recorded: false, settled: false, previousStatus: null, finalStatus: null };
      }
    } else {
      // Only a pending gift can move, and only to a final state. A replayed
      // completed event, or one that arrives after the async result, changes
      // nothing.
      if (existing.payment_status !== 'pending' || targetStatus === 'pending') {
        return { recorded: false, settled: false, previousStatus: existing.payment_status, finalStatus: existing.payment_status };
      }

      const updateResult = await client.query(
        `
          update donation_events
             set payment_status = $2,
                 paid_at = case when $2 = 'paid' then now() else paid_at end,
                 failed_at = case when $2 = 'failed' then now() else failed_at end,
                 stripe_payment_intent_id = coalesce(stripe_payment_intent_id, $3)
           where id = $1
             and payment_status = 'pending'
        `,
        [existing.id, targetStatus, lockedPaymentIntentId]
      );

      if (updateResult.rowCount === 0) {
        return { recorded: false, settled: false, previousStatus: existing.payment_status, finalStatus: existing.payment_status };
      }
    }

    const settled = targetStatus === 'paid';
    let finalStatus = targetStatus;
    if (settled && userId) {
      await applyUserDonationSummary(
        client,
        userId,
        amountCents,
        mode,
        customerId,
        subscriptionId,
        tShirtPreference
      );
    }
    if (settled && lockedPaymentIntentId) {
      // A refund reported before the money settled is applied now.
      const refund = await reconcileDonationRefund(client, lockedPaymentIntentId);
      finalStatus = refund?.status ?? finalStatus;
    }

    return { recorded: true, settled, previousStatus: existing?.payment_status ?? null, finalStatus, paymentIntentId: lockedPaymentIntentId };
  });

  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    eventId,
    eventType,
    checkoutSessionId,
    donationKind,
    paymentStatus: outcome.finalStatus,
    changed: outcome.recorded,
    message: outcome.recorded ? 'Recorded donation checkout session' : 'Donation checkout session already recorded'
  }));

  await recordSettledSessionStart(client, object, donationKind, seedRequestRef, correlationId);

  // A gift refunded in full before it settled is never announced. The
  // announcement goes first: the fee below is reporting and must never cost
  // a donor their notification.
  if (outcome.settled && outcome.finalStatus === 'paid') {
    await publishDonationCompletedEvent(
      {
        mode,
        kind: donationKind,
        sponsorType,
        organizationName: sponsorOrganizationName,
        publicRecognitionConsent,
        amountCents,
        currency,
        donorName,
        donorEmail,
        dedicationName,
        tShirtPreference,
        anonymous: anonymousDonation,
        stripeCheckoutSessionId: checkoutSessionId
      },
      correlationId
    );
  }

  if (outcome.settled && (donationKind === 'pay_it_forward' || donationKind === 'sponsorship')) {
    await recordStripeFee(client, outcome.paymentIntentId, correlationId);
  }
}

async function lockPaymentIntent(client, paymentIntentId) {
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`pi:${paymentIntentId}`]);
}

/**
 * Bring a settled donation in line with the refunds stored for its payment
 * intent: record the refunded amount and take the difference off the donor's
 * totals; a full refund marks the gift refunded and no longer counts it.
 * Idempotent: it applies only what has not been applied yet. Call under
 * lockPaymentIntent in a transaction. Returns null when there is no stored
 * refund or no settled gift to apply it to.
 */
async function reconcileDonationRefund(client, paymentIntentId) {
  const refundResult = await client.query(
    `
      select amount_refunded_cents, fully_refunded
        from donation_refunds
       where stripe_payment_intent_id = $1
    `,
    [paymentIntentId]
  );
  const refund = refundResult.rows?.[0] ?? null;
  if (!refund) {
    return null;
  }

  const result = await client.query(
    `
      select id, user_id::text as user_id, amount_cents, refunded_amount_cents, payment_status
        from donation_events
       where stripe_payment_intent_id = $1
         and payment_status in ('paid', 'refunded')
       order by created_at asc
       limit 1
       for update
    `,
    [paymentIntentId]
  );
  const row = result.rows?.[0] ?? null;
  if (!row) {
    return null;
  }

  const amountCents = Number(row.amount_cents ?? 0);
  const priorRefunded = Number(row.refunded_amount_cents ?? 0);
  const nextRefunded = Math.min(amountCents, Math.max(priorRefunded, Number(refund.amount_refunded_cents ?? 0)));
  const nextStatus = refund.fully_refunded === true || nextRefunded >= amountCents ? 'refunded' : 'paid';
  const delta = nextRefunded - priorRefunded;
  const becameRefunded = nextStatus === 'refunded' && row.payment_status !== 'refunded';

  if (delta === 0 && !becameRefunded) {
    return { id: row.id, changed: false, status: row.payment_status };
  }

  await client.query(
    `
      update donation_events
         set refunded_amount_cents = $2,
             payment_status = $3,
             refunded_at = now()
       where id = $1
    `,
    [row.id, nextRefunded, nextStatus]
  );

  if (row.user_id) {
    await client.query(
      `
        update users
           set donation_total_cents = greatest(0, donation_total_cents - $2),
               donation_count = greatest(0, donation_count - $3),
               updated_at = now()
         where id = $1::uuid
           and deleted_at is null
      `,
      [row.user_id, delta, becameRefunded ? 1 : 0]
    );
  }

  return { id: row.id, changed: true, status: nextStatus };
}

/**
 * charge.refunded (not a workshop charge): store the cumulative refund for the
 * payment intent, then apply it if the gift has settled. If it has not (the
 * refund arrived first, or the gift is still pending), settlement applies it
 * later. Stripe reports the running total, so replays change nothing.
 */
async function persistDonationRefund(client, eventId, charge, correlationId) {
  const paymentIntentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : null;
  if (!paymentIntentId) {
    return;
  }

  const refundedCents = Math.max(0, Number(charge.amount_refunded ?? 0));
  const outcome = await runInTransaction(client, async () => {
    await lockPaymentIntent(client, paymentIntentId);
    await client.query(
      `
        insert into donation_refunds (stripe_payment_intent_id, amount_refunded_cents, fully_refunded, last_stripe_event_id)
        values ($1, $2, $3, $4)
        on conflict (stripe_payment_intent_id) do update
           set amount_refunded_cents = greatest(donation_refunds.amount_refunded_cents, excluded.amount_refunded_cents),
               fully_refunded = donation_refunds.fully_refunded or excluded.fully_refunded,
               last_stripe_event_id = excluded.last_stripe_event_id,
               updated_at = now()
      `,
      [paymentIntentId, refundedCents, charge.refunded === true, eventId]
    );
    return reconcileDonationRefund(client, paymentIntentId);
  });

  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    eventId,
    donationEventId: outcome?.id ?? null,
    paymentStatus: outcome?.status ?? null,
    changed: outcome?.changed ?? false,
    message: outcome
      ? 'Recorded donation refund'
      : 'Stored refund with no settled donation yet; it applies if one settles'
  }));
}

async function lockSubscription(client, subscriptionId) {
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`sub:${subscriptionId}`]);
}

async function findFirstSubscriptionPaymentIntent(client, subscriptionId) {
  const result = await client.query(
    `
      select stripe_payment_intent_id
        from donation_subscription_first_payments
       where stripe_subscription_id = $1
    `,
    [subscriptionId]
  );
  return result.rows?.[0]?.stripe_payment_intent_id ?? null;
}

function stripeId(value) {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && typeof value.id === 'string') return value.id;
  return null;
}

// Invoices carry their subscription and payment differently by Stripe API
// version: older versions put `subscription` and `payment_intent` on the
// invoice; newer ones use `parent.subscription_details.subscription` and a
// `payments` list. Read either.
function invoiceSubscriptionId(invoice) {
  return stripeId(invoice.subscription) ?? stripeId(invoice.parent?.subscription_details?.subscription);
}

function invoicePaymentIntentFromPayload(invoice) {
  const direct = stripeId(invoice.payment_intent);
  if (direct) return direct;
  const payments = Array.isArray(invoice.payments?.data) ? invoice.payments.data : [];
  const paid = payments.find((entry) => entry?.payment?.type === 'payment_intent' && entry?.status !== 'canceled');
  return stripeId(paid?.payment?.payment_intent);
}

/**
 * The payment intent that paid an invoice: from the event when it carries
 * one, else from Stripe's invoice payments (newer API versions leave
 * `payments` out of events). Null only when Stripe answered and the invoice
 * has no payment intent (a $0 invoice, or one paid outside Stripe). A failed
 * lookup (network error, 429, 5xx, ...) throws, so the event is retried
 * instead of losing the link its refunds need.
 */
async function resolveInvoicePaymentIntent(invoice) {
  const fromPayload = invoicePaymentIntentFromPayload(invoice);
  if (fromPayload || !invoice.id || Number(invoice.amount_paid ?? 0) === 0) {
    return fromPayload;
  }

  const stripeSecretKey = requiredEnvVar('STRIPE_SECRET_KEY');
  let response;
  try {
    response = await fetch(
      `https://api.stripe.com/v1/invoice_payments?invoice=${encodeURIComponent(invoice.id)}&limit=10`,
      { headers: stripeHeaders(stripeSecretKey) }
    );
  } catch (error) {
    throw new Error(`Stripe invoice payments lookup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    throw new Error(`Stripe invoice payments lookup failed (${response.status})`);
  }
  const body = await response.json();
  const payments = Array.isArray(body?.data) ? body.data : [];
  const paid = payments.find((entry) => entry?.status === 'paid' && entry?.payment?.type === 'payment_intent')
    ?? payments.find((entry) => entry?.payment?.type === 'payment_intent');
  return stripeId(paid?.payment?.payment_intent);
}

/**
 * invoice.paid for a subscription's first invoice. The Garden Club checkout
 * already records that first gift (the invoice adds no second row), but the
 * payment, and so any refund of it, belongs to this invoice. Link the
 * invoice's payment intent to the checkout donation, or keep it until the
 * checkout event arrives, then apply any refund already reported. Both paths
 * take the subscription lock, so whichever comes second finds the other.
 */
async function linkFirstSubscriptionPayment(client, eventId, invoice, correlationId) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  // Throws when Stripe can't be reached: the event is retried, and this
  // handler records nothing until the link is known.
  const paymentIntentId = subscriptionId ? await resolveInvoicePaymentIntent(invoice) : null;
  if (!subscriptionId || !paymentIntentId) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      eventId,
      invoiceId: invoice.id ?? null,
      hasSubscription: Boolean(subscriptionId),
      message: 'First subscription invoice has no subscription or payment intent to link; its refunds cannot be matched'
    }));
    return;
  }

  const outcome = await runInTransaction(client, async () => {
    await lockSubscription(client, subscriptionId);
    await lockPaymentIntent(client, paymentIntentId);
    await client.query(
      `
        insert into donation_subscription_first_payments (stripe_subscription_id, stripe_payment_intent_id, stripe_invoice_id)
        values ($1, $2, $3)
        on conflict (stripe_subscription_id) do nothing
      `,
      [subscriptionId, paymentIntentId, invoice.id ?? null]
    );
    const linked = await client.query(
      `
        update donation_events
           set stripe_payment_intent_id = $2
         where stripe_subscription_id = $1
           and stripe_checkout_session_id is not null
           and stripe_payment_intent_id is null
      `,
      [subscriptionId, paymentIntentId]
    );
    const refund = await reconcileDonationRefund(client, paymentIntentId);
    return { linked: linked.rowCount ?? 0, status: refund?.status ?? null };
  });

  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    eventId,
    subscriptionId,
    linkedDonations: outcome.linked,
    paymentStatus: outcome.status,
    message: 'Linked first subscription invoice payment to its Garden Club donation'
  }));
}

async function persistInvoicePaid(client, eventId, object, correlationId) {
  if (object.billing_reason === 'subscription_create') {
    await linkFirstSubscriptionPayment(client, eventId, object, correlationId);
    return;
  }

  const subscriptionId = invoiceSubscriptionId(object);
  if (!subscriptionId) {
    return;
  }

  const invoiceId = object.id ?? null;
  const customerId = object.customer ?? null;
  const amountCents = Number(object.amount_paid ?? 0);
  const currency = object.currency ?? 'usd';
  const priorIdentity = await findDonationIdentity(client, subscriptionId);

  const userResult = await client.query(
    `
      select id, email::text as email, garden_club_t_shirt_preference
        from users
       where stripe_garden_club_subscription_id = $1
         and deleted_at is null
    `,
    [subscriptionId]
  );

  const user = userResult.rows[0] ?? null;
  const anonymous = priorIdentity?.anonymous_donation === true;
  const donorName = anonymous ? null : priorIdentity?.donor_name ?? null;
  const donorEmail = anonymous ? null : object.customer_email ?? user?.email ?? priorIdentity?.donor_email ?? null;
  const dedicationName = priorIdentity?.dedication_name ?? null;
  const tShirtPreference = user?.garden_club_t_shirt_preference ?? priorIdentity?.t_shirt_preference ?? null;

  // A renewal is a gift whether or not Stripe can say right now which
  // payment intent paid it, so a failed lookup still records and announces
  // it, then fails the event once that is done. The retry finds the row and
  // fills in the payment intent (applying any refund already reported)
  // without counting or announcing the gift again.
  let invoicePaymentIntentId = null;
  let lookupError = null;
  try {
    invoicePaymentIntentId = await resolveInvoicePaymentIntent(object);
  } catch (error) {
    lookupError = error;
  }

  const inserted = await runInTransaction(client, async () => {
    if (invoicePaymentIntentId) {
      await lockPaymentIntent(client, invoicePaymentIntentId);
    }
    const insertResult = await client.query(
      `
        insert into donation_events (
          stripe_event_id, stripe_invoice_id, stripe_customer_id, stripe_subscription_id,
          user_id, donation_mode, amount_cents, currency, donor_name, donor_email,
          dedication_name, t_shirt_preference, stripe_payment_intent_id, payment_status, paid_at, anonymous_donation
        )
        values ($1, $2, $3, $4, $5::uuid, 'recurring', $6, $7, $8, $9, $10, $11, $12, 'paid', now(), $13)
        on conflict (stripe_invoice_id) where stripe_invoice_id is not null do nothing
      `,
      [
        eventId,
        invoiceId,
        customerId,
        subscriptionId,
        user?.id ?? null,
        amountCents,
        currency,
        donorName,
        donorEmail,
        dedicationName,
        tShirtPreference,
        invoicePaymentIntentId,
        anonymous
      ]
    );

    if (insertResult.rowCount === 0) {
      // Already recorded. An earlier attempt that couldn't look up the
      // payment intent left it empty: fill it in now.
      if (invoicePaymentIntentId && invoiceId) {
        const repaired = await client.query(
          `
            update donation_events
               set stripe_payment_intent_id = $2
             where stripe_invoice_id = $1
               and stripe_payment_intent_id is null
          `,
          [invoiceId, invoicePaymentIntentId]
        );
        if ((repaired.rowCount ?? 0) > 0) {
          await reconcileDonationRefund(client, invoicePaymentIntentId);
          console.info(JSON.stringify({
            level: 'info',
            correlationId,
            eventId,
            invoiceId,
            message: 'Linked a recorded renewal to its payment intent'
          }));
        }
      }
      return false;
    }

    if (user?.id) {
      await applyUserDonationSummary(
        client,
        user.id,
        amountCents,
        'recurring',
        customerId,
        subscriptionId,
        tShirtPreference
      );
    }

    if (invoicePaymentIntentId) {
      const refund = await reconcileDonationRefund(client, invoicePaymentIntentId);
      if (refund?.status === 'refunded') {
        return false;
      }
    }

    return true;
  });

  // Not announced when already recorded, or refunded in full before it arrived.
  if (inserted) {
    await publishDonationCompletedEvent(
      {
        mode: 'recurring',
        amountCents,
        currency,
        donorName,
        donorEmail,
        dedicationName,
        tShirtPreference,
        anonymous,
        stripeInvoiceId: invoiceId
      },
      correlationId
    );
  }

  if (lookupError) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      eventId,
      invoiceId,
      message: 'Recorded a renewal but could not look up its payment intent; failing the event so it is retried',
      error: lookupError instanceof Error ? lookupError.message : String(lookupError)
    }));
    throw lookupError;
  }
}

async function setGardenClubStatusBySubscription(client, subscriptionId, nextStatus, cancelAt = null) {
  if (!subscriptionId) {
    return null;
  }

  const result = await client.query(
    `
      update users
         set garden_club_status = $2,
             garden_club_cancel_at = $3,
             updated_at = now()
       where stripe_garden_club_subscription_id = $1
         and deleted_at is null
       returning id::text as id, email::text as email, garden_club_cancel_at
    `,
    [subscriptionId, nextStatus, cancelAt]
  );

  return result.rows[0] ?? null;
}

async function persistInvoicePaymentFailed(client, object, correlationId) {
  const subscriptionId = object.subscription ?? null;
  if (!subscriptionId) {
    return;
  }

  await setGardenClubStatusBySubscription(client, subscriptionId, 'past_due');

  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    subscriptionId,
    message: 'Marked Garden Club subscription as past_due after invoice.payment_failed'
  }));
}

function epochSecondsToIsoString(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(value * 1000).toISOString();
}

async function persistSubscriptionUpdated(client, object, correlationId) {
  const subscriptionId = object.id ?? null;
  if (!subscriptionId) {
    return;
  }

  const cancelAtPeriodEnd = object.cancel_at_period_end === true;
  const stripeStatus = typeof object.status === 'string' ? object.status : null;

  // Stripe sends `customer.subscription.updated` for many reasons: price changes,
  // metadata edits, status transitions, etc. We only react to the cancel-at-
  // period-end toggle and to past_due/active flips. Everything else we ignore so
  // we don't accidentally overwrite local state.
  if (cancelAtPeriodEnd) {
    const cancelAtIso = epochSecondsToIsoString(object.cancel_at)
      ?? epochSecondsToIsoString(object.current_period_end);
    const updated = await setGardenClubStatusBySubscription(client, subscriptionId, 'canceling', cancelAtIso);

    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      subscriptionId,
      cancelAt: cancelAtIso,
      message: 'Marked Garden Club subscription as canceling after customer.subscription.updated'
    }));

    if (updated) {
      await publishGardenClubLifecycleEvent('garden-club.cancellation_scheduled', {
        userId: updated.id,
        donorEmail: updated.email,
        stripeSubscriptionId: subscriptionId,
        cancelAt: cancelAtIso
      }, correlationId);
    }
    return;
  }

  // cancel_at_period_end is false. Either the donor never asked to cancel, or
  // they reversed a pending cancellation. Re-active only when Stripe also says
  // the subscription is active, otherwise leave whatever local status (e.g.
  // past_due) alone.
  if (stripeStatus === 'active') {
    const updated = await setGardenClubStatusBySubscription(client, subscriptionId, 'active', null);
    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      subscriptionId,
      message: 'Reverted Garden Club subscription to active after customer.subscription.updated'
    }));

    if (updated) {
      await publishGardenClubLifecycleEvent('garden-club.cancellation_reverted', {
        userId: updated.id,
        donorEmail: updated.email,
        stripeSubscriptionId: subscriptionId
      }, correlationId);
    }
  }
}

async function persistSubscriptionDeleted(client, object, correlationId) {
  const subscriptionId = object.id ?? null;
  if (!subscriptionId) {
    return;
  }

  const updated = await setGardenClubStatusBySubscription(client, subscriptionId, 'canceled', null);

  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    subscriptionId,
    message: 'Marked Garden Club subscription as canceled after customer.subscription.deleted'
  }));

  if (updated) {
    await publishGardenClubLifecycleEvent('garden-club.canceled', {
      userId: updated.id,
      donorEmail: updated.email,
      stripeSubscriptionId: subscriptionId
    }, correlationId);
  }
}

async function publishGardenClubLifecycleEvent(detailType, detail, correlationId) {
  try {
    const result = await eventBridge.send(new PutEventsCommand({
      Entries: [
        {
          Source: 'ogf.donations',
          DetailType: detailType,
          Detail: JSON.stringify({ ...detail, correlationId })
        }
      ]
    }));

    if ((result?.FailedEntryCount ?? 0) > 0) {
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        detailType,
        message: 'Garden Club lifecycle event publish reported failed entries',
        failedEntryCount: result.FailedEntryCount
      }));
    }
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      correlationId,
      detailType,
      message: 'Failed to publish Garden Club lifecycle event',
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}

async function processStripeEvent(event, correlationId) {
  const stripeEvent = event.detail ?? event;
  const eventId = stripeEvent.id;
  if (!eventId) {
    throw new Error('Stripe event missing id');
  }

  const eventType = stripeEvent.type ?? event['detail-type'] ?? '';
  const object = stripeEvent.data?.object;
  if (!object) {
    throw new Error('Stripe event missing data.object');
  }

  const client = await createDbClient();
  await client.connect();

  try {
    // Workshops, donations, and the store all share the same Stripe partner
    // event bus. Route by metadata before falling through to the donation
    // path: workshop sessions carry metadata.workshop_id (set in
    // workshops.mjs createWorkshopCheckoutSession), donations carry
    // metadata.donation_mode (set in donations.mjs buildCheckoutForm), and
    // store sessions have neither. Each handler is idempotent.
    const isWorkshopSession =
      typeof object?.metadata?.workshop_id === 'string'
      && object.metadata.workshop_id.length > 0;

    if (isWorkshopSession) {
      if (eventType === 'checkout.session.completed') {
        await persistWorkshopCheckoutCompletion(client, eventId, object, correlationId);
        return;
      }
      if (eventType === 'checkout.session.expired') {
        await persistWorkshopCheckoutExpiry(client, eventId, object, correlationId);
        return;
      }
      if (eventType === 'charge.refunded') {
        // charge.refunded carries metadata on the charge that we mirrored
        // from the PaymentIntent (set via payment_intent_data.metadata at
        // checkout creation). The handler keys off payment_intent_id, not
        // metadata, so the metadata check above is just for routing.
        await persistWorkshopRefund(client, eventId, object, correlationId);
        return;
      }
      // Other event types on a workshop session (e.g. payment_intent.*)
      // aren't actionable for us yet — log and move on.
      console.info(JSON.stringify({
        level: 'info',
        correlationId,
        eventId,
        eventType,
        message: 'Ignoring non-actionable workshop Stripe event'
      }));
      return;
    }

    if (
      eventType === 'checkout.session.completed'
      || eventType === 'checkout.session.async_payment_succeeded'
      || eventType === 'checkout.session.async_payment_failed'
    ) {
      await settleCheckoutSession(client, eventId, eventType, object, correlationId);
      return;
    }

    if (eventType === 'checkout.session.expired') {
      await persistCheckoutSessionExpired(client, eventId, object, correlationId);
      return;
    }

    if (eventType === 'charge.refunded') {
      await persistDonationRefund(client, eventId, object, correlationId);
      return;
    }

    if (eventType === 'invoice.paid') {
      await persistInvoicePaid(client, eventId, object, correlationId);
      return;
    }

    if (eventType === 'invoice.payment_failed') {
      await persistInvoicePaymentFailed(client, object, correlationId);
      return;
    }

    if (eventType === 'customer.subscription.updated') {
      await persistSubscriptionUpdated(client, object, correlationId);
      return;
    }

    if (eventType === 'customer.subscription.deleted') {
      await persistSubscriptionDeleted(client, object, correlationId);
      return;
    }

    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      eventType,
      message: 'Ignoring unsupported Stripe EventBridge event'
    }));
  } finally {
    await client.end();
  }
}

// Reporting writes (#454) share a request with work a donor is waiting on, so
// each gets a hard deadline well inside the 10-second Lambda timeout: a
// stalled database or Stripe call is abandoned, logged and left to the
// report's fallbacks.
export const REPORTING_DEADLINES = {
  checkoutRecordMs: 1500,
  // Checkout reporting also leaves this much of the invocation for sending
  // the response, and is skipped when less than the minimum would be left.
  responseMarginMs: 1000,
  minCheckoutRecordMs: 200,
  feeLookupMs: 2000,
  feeUpdateMs: 1500
};

/** Rejects if `promise` hasn't settled within `ms`; calls `onTimeout` (e.g. abort) first. */
function withDeadline(promise, ms, label, onTimeout) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Notes a pay-it-forward checkout session as started, for checkout-completion
 * reporting (#454). Reporting only: it never fails or holds up the checkout.
 * The connection and insert together get REPORTING_DEADLINES.checkoutRecordMs;
 * past that, or on any error, it logs and the donor gets their checkout.
 * checkout.session.expired records the session again later, and a completed
 * session is in donation_events.
 */
async function recordCheckoutSessionStarted(
  { checkoutSessionId, kind, seedRequestRef, amountCents },
  correlationId,
  getRemainingTimeMs
) {
  // Capped by what's left of the invocation (less a margin for the
  // response), so slow work before this can't push the donor's checkout past
  // the Lambda timeout.
  const remaining = typeof getRemainingTimeMs === 'function' ? Number(getRemainingTimeMs()) : Number.POSITIVE_INFINITY;
  const ms = Math.min(REPORTING_DEADLINES.checkoutRecordMs, remaining - REPORTING_DEADLINES.responseMarginMs);
  if (!(ms >= REPORTING_DEADLINES.minCheckoutRecordMs)) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      checkoutSessionId,
      remainingMs: remaining,
      message: 'Skipped recording a started pay-it-forward checkout session: too little time left in the request'
    }));
    return;
  }
  let client = null;
  const work = (async () => {
    client = await createDbClient({ connectionTimeoutMillis: ms, query_timeout: ms });
    await client.connect();
    await client.query(
      `
        insert into donation_checkout_sessions (stripe_checkout_session_id, donation_kind, seed_request_ref, amount_cents)
        values ($1, $2, $3, $4)
        on conflict (stripe_checkout_session_id) do nothing
      `,
      [checkoutSessionId, kind, seedRequestRef ?? null, amountCents ?? null]
    );
  })();
  try {
    await withDeadline(work, ms, 'Recording the checkout session');
  } catch (error) {
    // The abandoned attempt may still settle later; keep it from surfacing.
    work.catch(() => {});
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      checkoutSessionId,
      message: 'Could not record a started pay-it-forward checkout session',
      error: error instanceof Error ? error.message : String(error)
    }));
  } finally {
    // Not awaited: closing a stalled connection must not hold up the checkout.
    void Promise.resolve(client?.end()).catch(() => {});
  }
}

/**
 * Backstop start record for a reported checkout session (pay it forward or
 * sponsorship), dated by Stripe's own session creation time, so reports can
 * put a completed or pending session in the cohort it was started in even
 * when the record made at checkout creation was lost. Runs after the gift is
 * committed and never throws: reporting must not hold up settlement.
 */
async function recordSettledSessionStart(client, object, donationKind, seedRequestRef, correlationId) {
  if ((donationKind !== 'pay_it_forward' && donationKind !== 'sponsorship') || !object?.id) return;
  const createdSeconds = Number(object.created);
  if (!Number.isFinite(createdSeconds) || createdSeconds <= 0) return;
  try {
    await client.query({
      text: `
        insert into donation_checkout_sessions (stripe_checkout_session_id, donation_kind, seed_request_ref, amount_cents, created_at)
        values ($1, $2, $3, $4, to_timestamp($5))
        on conflict (stripe_checkout_session_id) do nothing
      `,
      values: [
        object.id,
        donationKind,
        donationKind === 'pay_it_forward' ? seedRequestRef ?? null : null,
        Number.isFinite(Number(object.amount_total)) ? Number(object.amount_total) : null,
        createdSeconds
      ],
      query_timeout: REPORTING_DEADLINES.feeUpdateMs
    });
  } catch (error) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      checkoutSessionId: object.id,
      message: 'Could not backfill the checkout session start record',
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}

/** checkout.session.expired for a donation: the backstop record of a started pay-it-forward session. */
async function persistCheckoutSessionExpired(client, eventId, object, correlationId) {
  const metadata = object.metadata ?? null;
  const expiredKind = extractDonationKind(metadata);
  if (!extractMode(metadata) || (expiredKind !== 'pay_it_forward' && expiredKind !== 'sponsorship') || !object.id) {
    return;
  }
  const amountCents = Number.isFinite(Number(object.amount_total)) ? Number(object.amount_total) : null;
  await client.query(
    `
      insert into donation_checkout_sessions (
        stripe_checkout_session_id, donation_kind, seed_request_ref, amount_cents, created_at, expired_at
      )
      values ($1, $5, $2, $3, coalesce(to_timestamp($4), now()), now())
      on conflict (stripe_checkout_session_id) do update
        set expired_at = coalesce(donation_checkout_sessions.expired_at, excluded.expired_at)
    `,
    [
      object.id,
      expiredKind === 'pay_it_forward' ? readMetadata(metadata, 'seed_request_ref') : null,
      amountCents,
      Number(object.created) || null,
      expiredKind
    ]
  );
  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    eventId,
    checkoutSessionId: object.id,
    message: 'Recorded an expired pay-it-forward checkout session'
  }));
}

/**
 * Stripe's fee for a settled gift, from the charge's balance transaction.
 * Reporting only (#454): it runs after the gift is recorded and announced,
 * each step has a deadline, and on any failure or timeout the fee stays null
 * and reports show an estimate labelled as one. It never fails the event.
 */
async function recordStripeFee(client, paymentIntentId, correlationId) {
  const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (!stripeSecretKey || !paymentIntentId) return;
  try {
    const controller = new AbortController();
    const body = await withDeadline(
      (async () => {
        const response = await fetch(
          `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(paymentIntentId)}?expand[]=latest_charge.balance_transaction`,
          { headers: stripeHeaders(stripeSecretKey), signal: controller.signal }
        );
        if (!response.ok) {
          throw new Error(`Stripe payment intent lookup failed (${response.status})`);
        }
        return response.json();
      })(),
      REPORTING_DEADLINES.feeLookupMs,
      'Stripe fee lookup',
      () => controller.abort()
    );
    const fee = body?.latest_charge?.balance_transaction?.fee;
    if (!Number.isInteger(fee) || fee < 0) return;
    await withDeadline(
      client.query({
        text: `
          update donation_events
             set stripe_fee_cents = $2
           where stripe_payment_intent_id = $1
             and stripe_fee_cents is null
        `,
        values: [paymentIntentId, fee],
        query_timeout: REPORTING_DEADLINES.feeUpdateMs
      }),
      REPORTING_DEADLINES.feeUpdateMs,
      'Recording the Stripe fee'
    );
  } catch (error) {
    console.warn(JSON.stringify({
      level: 'warn',
      correlationId,
      paymentIntentId,
      message: 'Could not record the Stripe fee for a settled gift; reports will estimate it',
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}

/**
 * @param {{ idempotencyKey?: string|null, getRemainingTimeMs?: () => number }} [options]
 *   getRemainingTimeMs: the Lambda context's getRemainingTimeInMillis, which
 *   bounds best-effort work after Stripe answers
 */
export async function createDonationCheckoutSession(
  payload,
  event,
  correlationId,
  { idempotencyKey = null, getRemainingTimeMs = null } = {}
) {
  const authContext = await resolveOptionalAuthContext(event);
  const { kind } = validateCheckoutPayload(payload);
  const attemptKey = parseIdempotencyKey(idempotencyKey);
  if (kind === 'pay_it_forward') {
    // Checked before any Stripe call: only a ref okra-api issued counts.
    const refKey = await getSeedRequestRefKey();
    if (!verifySeedRequestRef(payload.seedRequestRef, refKey)) {
      console.warn(JSON.stringify({
        level: 'warn',
        correlationId,
        message: 'Rejected pay-it-forward checkout with a seedRequestRef okra-api did not issue'
      }));
      throw new Error('seedRequestRef was not issued for a seed request');
    }
  }

  const stripeSecretKey = requiredEnvVar('STRIPE_SECRET_KEY');
  const anonymousDonation = isAnonymousDonation(payload);
  // Customer prefill is best-effort, so whether it succeeds can differ between
  // a first try and a retry. Under an Idempotency-Key the form sent to Stripe
  // must be identical on every retry, so keyed attempts skip it and let
  // Checkout create the customer from customer_email instead.
  const customerId = attemptKey ? null : await createStripeCustomer(
    stripeSecretKey,
    anonymousDonation ? undefined : (payload.donorName?.trim() || authContext?.name || undefined),
    anonymousDonation ? undefined : (payload.donorEmail?.trim() || authContext?.email || undefined),
    payload.dedicationName?.trim() || undefined,
    authContext,
    correlationId
  );
  const form = buildCheckoutForm(payload, authContext, customerId);
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: stripeHeaders(stripeSecretKey, attemptKey ? `donation-checkout:${attemptKey}` : null),
    body: form
  });

  if (!response.ok) {
    throw new Error(`Stripe checkout creation failed (${response.status}): ${await response.text()}`);
  }

  const stripePayload = await response.json();
  if (!stripePayload.client_secret) {
    throw new Error('Stripe checkout client secret missing');
  }
  if (!stripePayload.id) {
    throw new Error('Stripe checkout id missing');
  }

  console.info(JSON.stringify({
    level: 'info',
    correlationId,
    checkoutSessionId: stripePayload.id,
    authenticated: Boolean(authContext),
    donationKind: kind,
    idempotent: Boolean(attemptKey),
    message: 'Created Stripe donation checkout session'
  }));

  if (kind === 'pay_it_forward' || kind === 'sponsorship') {
    await recordCheckoutSessionStarted(
      { checkoutSessionId: stripePayload.id, kind, seedRequestRef: payload.seedRequestRef, amountCents: payload.amountCents },
      correlationId,
      getRemainingTimeMs
    );
  }

  return {
    clientSecret: stripePayload.client_secret,
    checkoutSessionId: stripePayload.id
  };
}

export async function handleEventBridgeEvent(event) {
  const correlationId = event?.id ?? event?.detail?.id ?? crypto.randomUUID();
  await processStripeEvent(event, correlationId);
}

export async function retrieveCheckoutSessionStatus(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new Error('sessionId is required');
  }

  const stripeSecretKey = requiredEnvVar('STRIPE_SECRET_KEY');
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'GET',
    headers: {
      authorization: `Basic ${Buffer.from(`${stripeSecretKey}:`).toString('base64')}`
    }
  });

  if (!response.ok) {
    throw new Error(`Stripe checkout session lookup failed (${response.status}): ${await response.text()}`);
  }

  const stripePayload = await response.json();
  return {
    sessionId: stripePayload.id,
    status: stripePayload.status,
    paymentStatus: stripePayload.payment_status ?? null,
    customerEmail: stripePayload.customer_details?.email ?? stripePayload.customer_email ?? null,
    // The kind the checkout was created as, read back from the session's own
    // metadata and validated, so the return page does not depend on browser
    // storage to know a sponsorship from an ordinary gift.
    donationKind: extractDonationKind(stripePayload.metadata),
    amountTotalCents: Number.isInteger(stripePayload.amount_total) ? stripePayload.amount_total : null
  };
}

class GardenClubMembershipNotFoundError extends Error {
  constructor() {
    super('No active Garden Club membership for this account');
    this.code = 'GardenClubMembershipNotFound';
  }
}

class GardenClubAlreadyActiveError extends Error {
  constructor() {
    super('Garden Club membership is already active');
    this.code = 'GardenClubAlreadyActive';
  }
}

async function fetchGardenClubMembership(client, userId) {
  const result = await client.query(
    `
      select id::text as id,
             email::text as email,
             stripe_garden_club_subscription_id,
             garden_club_status,
             garden_club_cancel_at
        from users
       where id = $1::uuid
         and deleted_at is null
    `,
    [userId]
  );

  return result.rows[0] ?? null;
}

async function updateStripeSubscriptionCancelAtPeriodEnd(stripeSecretKey, subscriptionId, cancelAtPeriodEnd) {
  const params = new URLSearchParams();
  params.set('cancel_at_period_end', cancelAtPeriodEnd ? 'true' : 'false');

  const response = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${stripeSecretKey}:`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: params
  });

  if (!response.ok) {
    throw new Error(`Stripe subscription update failed (${response.status}): ${await response.text()}`);
  }

  return response.json();
}

export async function cancelGardenClubSubscription(event, correlationId) {
  const authContext = await resolveOptionalAuthContext(event);
  if (!authContext?.userId) {
    throw new Error('Authorization token is required');
  }

  const stripeSecretKey = requiredEnvVar('STRIPE_SECRET_KEY');
  const client = await createDbClient();
  await client.connect();

  try {
    const membership = await fetchGardenClubMembership(client, authContext.userId);
    if (!membership?.stripe_garden_club_subscription_id) {
      throw new GardenClubMembershipNotFoundError();
    }

    const stripeSubscription = await updateStripeSubscriptionCancelAtPeriodEnd(
      stripeSecretKey,
      membership.stripe_garden_club_subscription_id,
      true
    );

    const cancelAtIso = epochSecondsToIsoString(stripeSubscription.cancel_at)
      ?? epochSecondsToIsoString(stripeSubscription.current_period_end);

    const updated = await setGardenClubStatusBySubscription(
      client,
      membership.stripe_garden_club_subscription_id,
      'canceling',
      cancelAtIso
    );

    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      userId: authContext.userId,
      subscriptionId: membership.stripe_garden_club_subscription_id,
      cancelAt: cancelAtIso,
      message: 'Scheduled Garden Club cancellation at period end'
    }));

    if (updated) {
      await publishGardenClubLifecycleEvent('garden-club.cancellation_scheduled', {
        userId: updated.id,
        donorEmail: updated.email,
        stripeSubscriptionId: membership.stripe_garden_club_subscription_id,
        cancelAt: cancelAtIso
      }, correlationId);
    }

    return {
      gardenClubStatus: 'canceling',
      gardenClubCancelAt: cancelAtIso
    };
  } finally {
    await client.end();
  }
}

export async function resumeGardenClubSubscription(event, correlationId) {
  const authContext = await resolveOptionalAuthContext(event);
  if (!authContext?.userId) {
    throw new Error('Authorization token is required');
  }

  const stripeSecretKey = requiredEnvVar('STRIPE_SECRET_KEY');
  const client = await createDbClient();
  await client.connect();

  try {
    const membership = await fetchGardenClubMembership(client, authContext.userId);
    if (!membership?.stripe_garden_club_subscription_id) {
      throw new GardenClubMembershipNotFoundError();
    }

    if (membership.garden_club_status === 'active') {
      throw new GardenClubAlreadyActiveError();
    }

    if (membership.garden_club_status !== 'canceling') {
      // Only `canceling` is reversible from the donor side. `canceled` means
      // Stripe already deleted the subscription and they would need to start
      // a new Garden Club from the donate page.
      throw new GardenClubMembershipNotFoundError();
    }

    await updateStripeSubscriptionCancelAtPeriodEnd(
      stripeSecretKey,
      membership.stripe_garden_club_subscription_id,
      false
    );

    const updated = await setGardenClubStatusBySubscription(
      client,
      membership.stripe_garden_club_subscription_id,
      'active',
      null
    );

    console.info(JSON.stringify({
      level: 'info',
      correlationId,
      userId: authContext.userId,
      subscriptionId: membership.stripe_garden_club_subscription_id,
      message: 'Reverted scheduled Garden Club cancellation'
    }));

    if (updated) {
      await publishGardenClubLifecycleEvent('garden-club.cancellation_reverted', {
        userId: updated.id,
        donorEmail: updated.email,
        stripeSubscriptionId: membership.stripe_garden_club_subscription_id
      }, correlationId);
    }

    return {
      gardenClubStatus: 'active',
      gardenClubCancelAt: null
    };
  } finally {
    await client.end();
  }
}

export { GardenClubMembershipNotFoundError, GardenClubAlreadyActiveError };
