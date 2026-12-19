import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resolveOptionalAuthContextMock = vi.fn();
const createDbClientMock = vi.fn();
const eventBridgeSendMock = vi.fn();

vi.mock('../src/services/auth.mjs', () => ({
  resolveOptionalAuthContext: resolveOptionalAuthContextMock,
}));

vi.mock('../scripts/db-client.mjs', () => ({
  createDbClient: createDbClientMock,
}));

vi.mock('@aws-sdk/client-eventbridge', async () => {
  const actual = await vi.importActual('@aws-sdk/client-eventbridge');
  return {
    ...actual,
    EventBridgeClient: class {
      send = eventBridgeSendMock;
    },
  };
});

const {
  REPORTING_DEADLINES,
  createDonationCheckoutSession,
  handleEventBridgeEvent,
  parseIdempotencyKey,
} = await import('../src/services/donations.mjs');
const {
  getSeedRequestRefKey,
  resetSeedRequestRefKeyCache,
  verifySeedRequestRef,
} = await import('../src/services/seed-request-ref.mjs');

const USER_ID = 'cf399090-0f65-4d15-bd10-50944ce0ff9b';
// Signed under 'test-signing-key'; the same vector okra-api's tests check.
const SIGNING_KEY = 'test-signing-key';
const SEED_REQUEST_REF = 'sr_AAAAAAAAAAAAAAAAAAAAAAAA.BK_TaqMINTaDiG8OPPeltB';
const FORGED_REF = 'sr_AAAAAAAAAAAAAAAAAAAAAAAB.BK_TaqMINTaDiG8OPPeltB';

/**
 * A small stand-in for the donation_events and users tables: enough SQL
 * matching to replay Stripe events against real state, so ordering and
 * duplicate delivery can be tested end to end through processStripeEvent.
 */
function createFakeDb() {
  const rows = [];
  const refunds = new Map();
  const firstPayments = new Map();
  const checkoutSessions = new Map();
  const user = { id: USER_ID, donation_total_cents: 0, donation_count: 0 };
  let nextId = 1;

  const query = vi.fn(async (sqlOrConfig, maybeParams = []) => {
    const sql = typeof sqlOrConfig === 'string' ? sqlOrConfig : sqlOrConfig.text;
    const params = typeof sqlOrConfig === 'string' ? maybeParams : sqlOrConfig.values;
    if (sql.includes('insert into donation_checkout_sessions')) {
      const prior = checkoutSessions.get(params[0]);
      if (sql.includes('expired_at')) {
        checkoutSessions.set(params[0], {
          ...(prior ?? { donation_kind: params[4] ?? 'pay_it_forward', seed_request_ref: params[1], amount_cents: params[2] }),
          expired_at: prior?.expired_at ?? 'now',
        });
      } else if (!prior) {
        checkoutSessions.set(params[0], { donation_kind: params[1], seed_request_ref: params[2], amount_cents: params[3], expired_at: null, ...(params[4] !== undefined ? { created_at: params[4] } : {}) });
      }
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('set stripe_fee_cents = $2')) {
      const matched = rows.filter((r) => r.stripe_payment_intent_id === params[0] && r.stripe_fee_cents == null);
      for (const row of matched) row.stripe_fee_cents = params[1];
      return { rowCount: matched.length, rows: [] };
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rowCount: null, rows: [] };
    }
    if (sql.includes('pg_advisory_xact_lock')) {
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('insert into donation_subscription_first_payments')) {
      if (!firstPayments.has(params[0])) firstPayments.set(params[0], params[1]);
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('from donation_subscription_first_payments')) {
      const found = firstPayments.get(params[0]);
      return { rowCount: found ? 1 : 0, rows: found ? [{ stripe_payment_intent_id: found }] : [] };
    }
    if (sql.includes('set stripe_payment_intent_id = $2') && sql.includes('where stripe_invoice_id = $1')) {
      const matched = rows.filter((r) => r.stripe_invoice_id === params[0] && !r.stripe_payment_intent_id);
      for (const row of matched) row.stripe_payment_intent_id = params[1];
      return { rowCount: matched.length, rows: [] };
    }
    if (sql.includes('from users') && sql.includes('stripe_garden_club_subscription_id = $1')) {
      return { rowCount: 1, rows: [{ id: USER_ID, email: 'pat@example.com', garden_club_t_shirt_preference: 'M' }] };
    }
    if (sql.includes('select donor_name, donor_email, dedication_name, t_shirt_preference')) {
      const prior = rows.find((row) => row.stripe_subscription_id === params[0]);
      return { rowCount: prior ? 1 : 0, rows: prior ? [prior] : [] };
    }
    if (sql.includes('insert into donation_events') && sql.includes('stripe_invoice_id') && !sql.includes('stripe_checkout_session_id')) {
      if (rows.some((row) => row.stripe_invoice_id === params[1])) {
        return { rowCount: 0, rows: [] };
      }
      rows.push({
        id: String(nextId++),
        stripe_event_id: params[0],
        stripe_invoice_id: params[1],
        stripe_subscription_id: params[3],
        user_id: params[4],
        donation_mode: 'recurring',
        amount_cents: params[5],
        donor_email: params[8],
        dedication_name: params[9],
        anonymous_donation: params[12],
        stripe_payment_intent_id: params[11],
        payment_status: 'paid',
        donation_kind: 'standard',
        refunded_amount_cents: 0,
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('set stripe_payment_intent_id = $2')) {
      const matched = rows.filter((r) => r.stripe_subscription_id === params[0] && r.stripe_checkout_session_id && !r.stripe_payment_intent_id);
      for (const row of matched) row.stripe_payment_intent_id = params[1];
      return { rowCount: matched.length, rows: [] };
    }
    if (sql.includes('insert into donation_refunds')) {
      const prior = refunds.get(params[0]);
      refunds.set(params[0], {
        amount_refunded_cents: Math.max(prior?.amount_refunded_cents ?? 0, params[1]),
        fully_refunded: Boolean(prior?.fully_refunded) || params[2],
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('from donation_refunds')) {
      const found = refunds.get(params[0]);
      return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
    }
    if (sql.includes('where stripe_checkout_session_id = $1')) {
      const found = rows.filter((row) => row.stripe_checkout_session_id === params[0]);
      return { rowCount: found.length, rows: found.slice(0, 1) };
    }
    if (sql.includes('insert into donation_events') && sql.includes('stripe_checkout_session_id')) {
      if (rows.some((row) => row.stripe_event_id === params[0])) {
        return { rowCount: 0, rows: [] };
      }
      rows.push({
        id: String(nextId++),
        stripe_event_id: params[0],
        stripe_checkout_session_id: params[1],
        stripe_payment_intent_id: params[2],
        stripe_subscription_id: params[4],
        user_id: params[5],
        donation_mode: params[6],
        amount_cents: params[7],
        dedication_name: params[11],
        payment_status: params[13],
        donation_kind: params[14],
        seed_request_ref: params[15],
        sponsor_type: params[16],
        sponsor_organization_name: params[17],
        public_recognition_consent: params[18],
        anonymous_donation: params[19],
        refunded_amount_cents: 0,
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('set payment_status = $2')) {
      const row = rows.find((r) => r.id === params[0] && r.payment_status === 'pending');
      if (!row) {
        return { rowCount: 0, rows: [] };
      }
      row.payment_status = params[1];
      row.stripe_payment_intent_id ??= params[2];
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('donation_total_cents = donation_total_cents + $2')) {
      user.donation_total_cents += params[1];
      user.donation_count += 1;
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('where stripe_payment_intent_id = $1')) {
      const found = rows.filter(
        (row) => row.stripe_payment_intent_id === params[0] && ['paid', 'refunded'].includes(row.payment_status),
      );
      return { rowCount: found.length, rows: found.slice(0, 1) };
    }
    if (sql.includes('set refunded_amount_cents = $2')) {
      const row = rows.find((r) => r.id === params[0]);
      row.refunded_amount_cents = params[1];
      row.payment_status = params[2];
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('donation_total_cents = greatest(0, donation_total_cents - $2)')) {
      user.donation_total_cents = Math.max(0, user.donation_total_cents - params[1]);
      user.donation_count = Math.max(0, user.donation_count - params[2]);
      return { rowCount: 1, rows: [] };
    }
    throw new Error(`Unexpected SQL in fake db: ${sql}`);
  });

  return {
    rows,
    refunds,
    checkoutSessions,
    user,
    client: {
      connect: vi.fn().mockResolvedValue(undefined),
      end: vi.fn().mockResolvedValue(undefined),
      query,
    },
  };
}

function sessionEvent(eventId, type, overrides = {}) {
  return {
    id: `bridge-${eventId}`,
    'detail-type': type,
    detail: {
      id: eventId,
      type,
      data: {
        object: {
          id: 'cs_ach',
          payment_intent: 'pi_ach',
          customer: 'cus_1',
          subscription: null,
          amount_total: 500,
          currency: 'usd',
          payment_status: 'unpaid',
          metadata: {
            donation_mode: 'one_time',
            donation_kind: 'pay_it_forward',
            seed_request_ref: SEED_REQUEST_REF,
            user_id: USER_ID,
            donor_name: 'Pat Grower',
            dedication_name: 'Pat',
          },
          ...overrides,
        },
      },
    },
  };
}

function gardenClubCheckout(eventId) {
  return sessionEvent(eventId, 'checkout.session.completed', {
    id: 'cs_club',
    // Subscription-mode sessions carry no payment intent; the first invoice does.
    payment_intent: null,
    subscription: 'sub_club',
    payment_status: 'paid',
    amount_total: 500,
    metadata: { donation_mode: 'recurring', user_id: USER_ID, t_shirt_preference: 'M' },
  });
}

function firstInvoice(eventId, shape = 'legacy') {
  const invoice = shape === 'legacy'
    ? { id: 'in_first', billing_reason: 'subscription_create', subscription: 'sub_club', payment_intent: 'pi_ach', amount_paid: 500 }
    : {
        id: 'in_first',
        billing_reason: 'subscription_create',
        parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_club' } },
        payments: { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_ach' } }] },
        amount_paid: 500,
      };
  return { id: `bridge-${eventId}`, 'detail-type': 'invoice.paid', detail: { id: eventId, type: 'invoice.paid', data: { object: invoice } } };
}

// A renewal invoice in the current API shape, whose event leaves payments
// out: the payment intent has to be looked up in Stripe.
function renewalInvoice(eventId) {
  const invoice = {
    id: 'in_renew',
    billing_reason: 'subscription_cycle',
    customer: 'cus_1',
    currency: 'usd',
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_club' } },
    amount_paid: 500,
  };
  return { id: `bridge-${eventId}`, 'detail-type': 'invoice.paid', detail: { id: eventId, type: 'invoice.paid', data: { object: invoice } } };
}

function invoicePaymentsResponse(paymentIntentId) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      data: paymentIntentId
        ? [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: paymentIntentId } }]
        : [],
    }),
  };
}

function refundEvent(eventId, amountRefunded, refunded) {
  return {
    id: `bridge-${eventId}`,
    'detail-type': 'charge.refunded',
    detail: {
      id: eventId,
      type: 'charge.refunded',
      data: {
        object: {
          id: 'ch_1',
          payment_intent: 'pi_ach',
          amount: 500,
          amount_refunded: amountRefunded,
          refunded,
        },
      },
    },
  };
}

function publishedDetailTypes() {
  return eventBridgeSendMock.mock.calls.map((call) => call[0].input.Entries[0].DetailType);
}

describe('paid-only donation settlement', () => {
  let db;

  beforeEach(() => {
    eventBridgeSendMock.mockReset();
    eventBridgeSendMock.mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
    db = createFakeDb();
    createDbClientMock.mockResolvedValue(db.client);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records an unpaid completed session as pending without counting it or announcing it', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({
      payment_status: 'pending',
      donation_kind: 'pay_it_forward',
      seed_request_ref: SEED_REQUEST_REF,
    });
    expect(db.user.donation_total_cents).toBe(0);
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
  });

  it('counts the gift once when the delayed payment succeeds, however often the events repeat', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));
    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));
    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].payment_status).toBe('paid');
    expect(db.user).toMatchObject({ donation_total_cents: 500, donation_count: 1 });
    expect(publishedDetailTypes()).toEqual(['donation.completed']);
    const detail = JSON.parse(eventBridgeSendMock.mock.calls[0][0].input.Entries[0].Detail);
    expect(detail).toMatchObject({ kind: 'pay_it_forward', amountCents: 500 });
  });

  it('settles correctly when the success event arrives before the completed event', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].payment_status).toBe('paid');
    expect(db.user.donation_count).toBe(1);
    expect(eventBridgeSendMock).toHaveBeenCalledTimes(1);
  });

  it('marks a failed delayed payment failed and never counts it', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));
    await handleEventBridgeEvent(sessionEvent('evt_3', 'checkout.session.async_payment_failed'));
    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));

    expect(db.rows[0].payment_status).toBe('failed');
    expect(db.user.donation_total_cents).toBe(0);
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
  });

  it('counts a card gift that completes already paid', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid', amount_total: 1000 }));

    expect(db.rows[0].payment_status).toBe('paid');
    expect(db.user).toMatchObject({ donation_total_cents: 1000, donation_count: 1 });
    expect(eventBridgeSendMock).toHaveBeenCalledTimes(1);
  });

  it('takes partial and full refunds back off the donor totals once each', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    await handleEventBridgeEvent(refundEvent('evt_r1', 200, false));
    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', refunded_amount_cents: 200 });
    expect(db.user).toMatchObject({ donation_total_cents: 300, donation_count: 1 });

    await handleEventBridgeEvent(refundEvent('evt_r1', 200, false));
    expect(db.user.donation_total_cents).toBe(300);

    await handleEventBridgeEvent(refundEvent('evt_r2', 500, true));
    await handleEventBridgeEvent(refundEvent('evt_r2', 500, true));
    expect(db.rows[0]).toMatchObject({ payment_status: 'refunded', refunded_amount_cents: 500 });
    expect(db.user).toMatchObject({ donation_total_cents: 0, donation_count: 0 });
  });

  it('applies a full refund that arrives before the paid checkout: never counted, never announced', async () => {
    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));
    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ payment_status: 'refunded', refunded_amount_cents: 500 });
    expect(db.user).toMatchObject({ donation_total_cents: 0, donation_count: 0 });
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
  });

  it('applies a full refund that arrives before a delayed payment succeeds', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));
    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));
    expect(db.rows[0]).toMatchObject({ payment_status: 'pending', refunded_amount_cents: 0 });

    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));
    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));
    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));

    expect(db.rows[0]).toMatchObject({ payment_status: 'refunded', refunded_amount_cents: 500 });
    expect(db.user).toMatchObject({ donation_total_cents: 0, donation_count: 0 });
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
  });

  it('applies a partial refund that arrives first, still counting and announcing the rest', async () => {
    await handleEventBridgeEvent(refundEvent('evt_r1', 200, false));
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', refunded_amount_cents: 200 });
    expect(db.user).toMatchObject({ donation_total_cents: 300, donation_count: 1 });
    expect(eventBridgeSendMock).toHaveBeenCalledTimes(1);
  });

  it('stores a refund for an unrelated charge without failing or touching donations', async () => {
    await expect(handleEventBridgeEvent(refundEvent('evt_store', 500, true))).resolves.toBeUndefined();
    expect(db.rows).toHaveLength(0);
    expect(db.refunds.get('pi_ach')).toEqual({ amount_refunded_cents: 500, fully_refunded: true });
  });

  it('ignores a refund for a charge that is not a paid donation', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));
    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));

    expect(db.rows[0]).toMatchObject({ payment_status: 'pending', refunded_amount_cents: 0 });
  });
});

describe('first Garden Club payment refunds', () => {
  let db;

  beforeEach(() => {
    eventBridgeSendMock.mockReset();
    eventBridgeSendMock.mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
    db = createFakeDb();
    createDbClientMock.mockResolvedValue(db.client);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const permutations = [
    ['checkout, first invoice, refund', ['checkout', 'invoice', 'refund'], 1],
    ['first invoice, checkout, refund', ['invoice', 'checkout', 'refund'], 1],
    ['refund, first invoice, checkout', ['refund', 'invoice', 'checkout'], 0],
    ['first invoice, refund, checkout', ['invoice', 'refund', 'checkout'], 0],
    ['checkout, refund, first invoice', ['checkout', 'refund', 'invoice'], 1],
    ['refund, checkout, first invoice', ['refund', 'checkout', 'invoice'], 1],
  ];

  for (const shape of ['legacy', 'current']) {
    for (const [label, order, announcements] of permutations) {
      it(`refunds the first month when events arrive ${label} (${shape} invoice shape), with replays`, async () => {
        const send = {
          checkout: () => handleEventBridgeEvent(gardenClubCheckout('evt_club')),
          invoice: () => handleEventBridgeEvent(firstInvoice('evt_inv', shape)),
          refund: () => handleEventBridgeEvent(refundEvent('evt_r', 500, true)),
        };
        for (const step of [...order, ...order]) await send[step]();

        expect(db.rows).toHaveLength(1);
        expect(db.rows[0]).toMatchObject({
          donation_mode: 'recurring',
          stripe_payment_intent_id: 'pi_ach',
          payment_status: 'refunded',
          refunded_amount_cents: 500,
        });
        expect(db.user).toMatchObject({ donation_total_cents: 0, donation_count: 0 });
        // Announced at most once: only when the checkout settled before the
        // refund could be tied to it.
        expect(publishedDetailTypes()).toEqual(Array(announcements).fill('donation.completed'));
      });
    }
  }

  it('looks the payment up in Stripe when the invoice event leaves payments out', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_ach' } }] }),
    })));
    try {
      const invoice = firstInvoice('evt_inv', 'current');
      delete invoice.detail.data.object.payments;
      await handleEventBridgeEvent(gardenClubCheckout('evt_club'));
      await handleEventBridgeEvent(invoice);
      await handleEventBridgeEvent(refundEvent('evt_r', 500, true));

      expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://api.stripe.com/v1/invoice_payments?invoice=in_first&limit=10');
      expect(db.rows[0]).toMatchObject({ stripe_payment_intent_id: 'pi_ach', payment_status: 'refunded' });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  it('keeps an unrefunded first month paid and counted once', async () => {
    await handleEventBridgeEvent(firstInvoice('evt_inv'));
    await handleEventBridgeEvent(gardenClubCheckout('evt_club'));
    await handleEventBridgeEvent(firstInvoice('evt_inv'));

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', stripe_payment_intent_id: 'pi_ach' });
    expect(db.user).toMatchObject({ donation_total_cents: 500, donation_count: 1 });
    expect(publishedDetailTypes()).toEqual(['donation.completed']);
  });
});

describe('invoice payment lookups that fail', () => {
  let db;

  beforeEach(() => {
    eventBridgeSendMock.mockReset();
    eventBridgeSendMock.mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
    db = createFakeDb();
    createDbClientMock.mockResolvedValue(db.client);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
  });

  function currentFirstInvoice(eventId) {
    const invoice = firstInvoice(eventId, 'current');
    delete invoice.detail.data.object.payments;
    return invoice;
  }

  const failures = [
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a 429', () => Promise.resolve({ ok: false, status: 429, json: async () => ({}) })],
    ['a 503', () => Promise.resolve({ ok: false, status: 503, json: async () => ({}) })],
  ];

  for (const [label, fail] of failures) {
    it(`fails the first invoice on ${label}, then links and refunds it on retry, counting once`, async () => {
      vi.stubGlobal('fetch', vi.fn(fail));
      await handleEventBridgeEvent(gardenClubCheckout('evt_club'));
      await expect(handleEventBridgeEvent(currentFirstInvoice('evt_inv'))).rejects.toThrow(/invoice payments lookup failed/);
      expect(db.rows[0].stripe_payment_intent_id).toBeFalsy();

      await handleEventBridgeEvent(refundEvent('evt_r', 500, true));
      // Not yet linked: the refund is kept, the gift still counts.
      expect(db.user).toMatchObject({ donation_total_cents: 500, donation_count: 1 });

      vi.stubGlobal('fetch', vi.fn(async () => invoicePaymentsResponse('pi_ach')));
      await handleEventBridgeEvent(currentFirstInvoice('evt_inv'));
      await handleEventBridgeEvent(currentFirstInvoice('evt_inv'));
      await handleEventBridgeEvent(refundEvent('evt_r', 500, true));

      expect(db.rows).toHaveLength(1);
      expect(db.rows[0]).toMatchObject({ stripe_payment_intent_id: 'pi_ach', payment_status: 'refunded', refunded_amount_cents: 500 });
      expect(db.user).toMatchObject({ donation_total_cents: 0, donation_count: 0 });
      expect(publishedDetailTypes()).toEqual(['donation.completed']);
    });

    it(`records a renewal on ${label} but fails the event, then links and refunds it on retry, counting once`, async () => {
      vi.stubGlobal('fetch', vi.fn(fail));
      await expect(handleEventBridgeEvent(renewalInvoice('evt_renew'))).rejects.toThrow(/invoice payments lookup failed/);

      // The gift itself is recorded, counted and announced once.
      expect(db.rows).toHaveLength(1);
      expect(db.rows[0]).toMatchObject({ stripe_invoice_id: 'in_renew', payment_status: 'paid' });
      expect(db.rows[0].stripe_payment_intent_id).toBeFalsy();
      expect(db.user).toMatchObject({ donation_total_cents: 500, donation_count: 1 });
      expect(publishedDetailTypes()).toEqual(['donation.completed']);

      await handleEventBridgeEvent(refundEvent('evt_r', 500, true));
      expect(db.user.donation_total_cents).toBe(500);

      vi.stubGlobal('fetch', vi.fn(async () => invoicePaymentsResponse('pi_ach')));
      await handleEventBridgeEvent(renewalInvoice('evt_renew'));
      await handleEventBridgeEvent(renewalInvoice('evt_renew'));
      await handleEventBridgeEvent(refundEvent('evt_r', 500, true));

      expect(db.rows).toHaveLength(1);
      expect(db.rows[0]).toMatchObject({ stripe_payment_intent_id: 'pi_ach', payment_status: 'refunded', refunded_amount_cents: 500 });
      expect(db.user).toMatchObject({ donation_total_cents: 0, donation_count: 0 });
      expect(publishedDetailTypes()).toEqual(['donation.completed']);
    });
  }

  it('fills in a renewal whose refund arrives only after the retry', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    await expect(handleEventBridgeEvent(renewalInvoice('evt_renew'))).rejects.toThrow();

    vi.stubGlobal('fetch', vi.fn(async () => invoicePaymentsResponse('pi_ach')));
    await handleEventBridgeEvent(renewalInvoice('evt_renew'));
    await handleEventBridgeEvent(refundEvent('evt_r', 200, false));

    expect(db.rows[0]).toMatchObject({ stripe_payment_intent_id: 'pi_ach', payment_status: 'paid', refunded_amount_cents: 200 });
    expect(db.user).toMatchObject({ donation_total_cents: 300, donation_count: 1 });
    expect(publishedDetailTypes()).toEqual(['donation.completed']);
  });

  it('treats an invoice Stripe reports with no payment intent as settled, not as a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => invoicePaymentsResponse(null)));

    await handleEventBridgeEvent(gardenClubCheckout('evt_club'));
    await expect(handleEventBridgeEvent(currentFirstInvoice('evt_inv'))).resolves.toBeUndefined();
    await expect(handleEventBridgeEvent(renewalInvoice('evt_renew'))).resolves.toBeUndefined();

    expect(db.rows).toHaveLength(2);
    expect(db.rows.every((row) => !row.stripe_payment_intent_id)).toBe(true);
    expect(db.user).toMatchObject({ donation_total_cents: 1000, donation_count: 2 });
  });

  it('keeps anonymous renewals private and carries the original dedication', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => invoicePaymentsResponse('pi_renew')));
    const checkout = gardenClubCheckout('evt_club');
    Object.assign(checkout.detail.data.object.metadata, {
      anonymous_donation: 'true', dedication_name: 'For June',
    });
    await handleEventBridgeEvent(checkout);
    const invoice = renewalInvoice('evt_renew');
    invoice.detail.data.object.customer_email = 'private@example.org';
    await handleEventBridgeEvent(invoice);
    expect(db.rows[1]).toMatchObject({
      anonymous_donation: true, donor_email: null, dedication_name: 'For June',
    });
    const detail = JSON.parse(eventBridgeSendMock.mock.calls.at(-1)[0].input.Entries[0].Detail);
    expect(detail).toMatchObject({ anonymous: true, donorEmail: null, dedicationName: 'For June' });
  });

  it('does not ask Stripe about a $0 invoice', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const invoice = renewalInvoice('evt_trial');
    invoice.detail.data.object.amount_paid = 0;

    await handleEventBridgeEvent(invoice);

    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('pay-it-forward checkout', () => {
  const returnUrl = 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}';
  const base = {
    mode: 'one_time',
    kind: 'pay_it_forward',
    amountCents: 300,
    returnUrl,
    seedRequestRef: SEED_REQUEST_REF,
    donorName: 'Pat Grower',
    donorEmail: 'pat@example.com',
    dedicationName: 'Pat',
  };

  function stripeFetch({ customer = () => ({ ok: true, json: async () => ({ id: 'cus_1' }) }) } = {}) {
    return vi.fn(async (url) => (
      url.endsWith('/customers')
        ? customer()
        : { ok: true, json: async () => ({ id: 'cs_1', client_secret: 'secret_1' }) }
    ));
  }

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    process.env.SEED_REQUEST_REF_SIGNING_KEY = SIGNING_KEY;
    resolveOptionalAuthContextMock.mockResolvedValue(null);
    vi.stubGlobal('fetch', stripeFetch());
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.SEED_REQUEST_REF_SIGNING_KEY;
  });

  it('accepts $3 with an issued ref, tags the session and keys the Stripe call per attempt', async () => {
    const result = await createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234' });

    expect(result).toEqual({ clientSecret: 'secret_1', checkoutSessionId: 'cs_1' });
    // Keyed attempts skip the best-effort customer prefill: one Stripe call.
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, checkoutOptions] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(checkoutOptions.headers['idempotency-key']).toBe('donation-checkout:attempt-1234');
    const params = checkoutOptions.body;
    expect(params.get('line_items[0][price_data][unit_amount]')).toBe('300');
    expect(params.get('metadata[donation_kind]')).toBe('pay_it_forward');
    expect(params.get('metadata[seed_request_ref]')).toBe(SEED_REQUEST_REF);
    expect(params.get('customer_email')).toBe('pat@example.com');
    expect(params.get('customer_creation')).toBe('always');
    expect(params.get('mode')).toBe('payment');
    expect(params.get('line_items[0][price_data][product_data][description]')).toContain('permanent acrylic bee');
  });

  it('sends Stripe the identical form when a keyed attempt is retried after a lost response', async () => {
    // First try: the customer endpoint would fail transiently and the
    // checkout response is lost on the way back. Neither may change what the
    // retry sends under the same key.
    let checkoutCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (url.endsWith('/customers')) return { ok: false, status: 500, json: async () => ({}) };
      checkoutCalls += 1;
      if (checkoutCalls === 1) throw new TypeError('socket hang up');
      return { ok: true, json: async () => ({ id: 'cs_1', client_secret: 'secret_1' }) };
    }));

    await expect(createDonationCheckoutSession(base, { headers: {} }, 'c', { idempotencyKey: 'attempt-1234' })).rejects.toThrow();
    await createDonationCheckoutSession(base, { headers: {} }, 'c', { idempotencyKey: 'attempt-1234' });

    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.map(([url]) => url)).toEqual([
      'https://api.stripe.com/v1/checkout/sessions',
      'https://api.stripe.com/v1/checkout/sessions',
    ]);
    expect(calls[1][1].body.toString()).toBe(calls[0][1].body.toString());
    expect(calls[1][1].headers['idempotency-key']).toBe(calls[0][1].headers['idempotency-key']);
  });

  it('rejects a well-formed ref okra-api did not issue, before any Stripe call', async () => {
    await expect(createDonationCheckoutSession({ ...base, seedRequestRef: FORGED_REF }, { headers: {} }, 'c'))
      .rejects.toThrow('seedRequestRef was not issued for a seed request');
    process.env.SEED_REQUEST_REF_SIGNING_KEY = 'another-environments-key';
    await expect(createDonationCheckoutSession(base, { headers: {} }, 'c'))
      .rejects.toThrow('seedRequestRef was not issued for a seed request');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses pay-it-forward checkout when the signing key is unavailable', async () => {
    delete process.env.SEED_REQUEST_REF_SIGNING_KEY;
    await expect(createDonationCheckoutSession(base, { headers: {} }, 'c')).rejects.toThrow('is not configured');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the $5 minimum and no ref for standard gifts, and still prefills their customer', async () => {
    await expect(createDonationCheckoutSession({ ...base, kind: undefined, seedRequestRef: undefined }, { headers: {} }, 'c'))
      .rejects.toThrow('amountCents must be at least 500');
    await expect(createDonationCheckoutSession({ ...base, kind: 'standard', amountCents: 500 }, { headers: {} }, 'c'))
      .rejects.toThrow('seedRequestRef is only accepted for pay-it-forward gifts');
    expect(fetch).not.toHaveBeenCalled();

    await createDonationCheckoutSession({ ...base, kind: undefined, seedRequestRef: undefined, amountCents: 500 }, { headers: {} }, 'c');
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://api.stripe.com/v1/customers',
      'https://api.stripe.com/v1/checkout/sessions',
    ]);
    expect(vi.mocked(fetch).mock.calls[1][1].headers).not.toHaveProperty('idempotency-key');
  });

  it('rejects pay-it-forward gifts under $3, monthly, or without a well-formed ref', async () => {
    const cases = [
      [{ amountCents: 299 }, 'amountCents must be at least 300'],
      [{ amountCents: 350.5 }, 'amountCents must be at least 300'],
      [{ mode: 'recurring' }, 'Pay-it-forward gifts must be one-time'],
      [{ seedRequestRef: undefined }, 'seedRequestRef is required'],
      [{ seedRequestRef: 'b3a1c3c2-1d6f-4a1e-9a55-1f1f1f1f1f1f' }, 'seedRequestRef is required'],
    ];
    for (const [change, message] of cases) {
      await expect(createDonationCheckoutSession({ ...base, ...change }, { headers: {} }, 'c')).rejects.toThrow(message);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('pay-it-forward reporting records', () => {
  let db;
  const base = {
    mode: 'one_time',
    kind: 'pay_it_forward',
    amountCents: 500,
    returnUrl: 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}',
    seedRequestRef: SEED_REQUEST_REF,
    donorEmail: 'pat@example.com',
  };

  function paymentIntentResponse(fee) {
    return { ok: true, status: 200, json: async () => ({ id: 'pi_ach', latest_charge: { balance_transaction: { fee } } }) };
  }

  beforeEach(() => {
    eventBridgeSendMock.mockReset();
    eventBridgeSendMock.mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
    db = createFakeDb();
    createDbClientMock.mockResolvedValue(db.client);
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    process.env.SEED_REQUEST_REF_SIGNING_KEY = SIGNING_KEY;
    resolveOptionalAuthContextMock.mockResolvedValue(null);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.SEED_REQUEST_REF_SIGNING_KEY;
  });

  it('records a started pay-it-forward session once, however often the attempt is retried', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) })));

    await createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234' });
    await createDonationCheckoutSession(base, { headers: {} }, 'corr-2', { idempotencyKey: 'attempt-1234' });

    expect([...db.checkoutSessions.entries()]).toEqual([
      ['cs_pif', { donation_kind: 'pay_it_forward', seed_request_ref: SEED_REQUEST_REF, amount_cents: 500, expired_at: null }],
    ]);
  });

  it('still returns the checkout when the session cannot be recorded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) })));
    createDbClientMock.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234' }))
      .resolves.toEqual({ clientSecret: 'secret', checkoutSessionId: 'cs_pif' });
  });

  it('does not record standard checkout sessions', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: true,
      json: async () => (url.endsWith('/customers') ? { id: 'cus_1' } : { id: 'cs_std', client_secret: 'secret' }),
    })));

    await createDonationCheckoutSession(
      { mode: 'one_time', amountCents: 1500, returnUrl: base.returnUrl, donorEmail: 'pat@example.com' },
      { headers: {} },
      'corr-1'
    );

    expect(db.checkoutSessions.size).toBe(0);
  });

  it('records an expired pay-it-forward session, even one never recorded at start, and ignores other expiries', async () => {
    const expired = (id, metadata) => ({
      id: `bridge-${id}`,
      'detail-type': 'checkout.session.expired',
      detail: { id: `evt_${id}`, type: 'checkout.session.expired', data: { object: { id, amount_total: 300, created: 1796000000, metadata } } },
    });

    await handleEventBridgeEvent(expired('cs_gone', { donation_mode: 'one_time', donation_kind: 'pay_it_forward', seed_request_ref: SEED_REQUEST_REF }));
    await handleEventBridgeEvent(expired('cs_gone', { donation_mode: 'one_time', donation_kind: 'pay_it_forward', seed_request_ref: SEED_REQUEST_REF }));
    await handleEventBridgeEvent(expired('cs_std', { donation_mode: 'one_time' }));
    await handleEventBridgeEvent(expired('cs_store', {}));

    expect([...db.checkoutSessions.keys()]).toEqual(['cs_gone']);
    expect(db.checkoutSessions.get('cs_gone')).toMatchObject({ seed_request_ref: SEED_REQUEST_REF, amount_cents: 300, expired_at: 'now' });
    expect(db.rows).toHaveLength(0);
  });

  it('stores the Stripe fee when a pay-it-forward gift settles', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => paymentIntentResponse(39)));

    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    expect(vi.mocked(fetch).mock.calls[0][0])
      .toBe('https://api.stripe.com/v1/payment_intents/pi_ach?expand[]=latest_charge.balance_transaction');
    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', stripe_fee_cents: 39 });
  });

  it('reads the fee when a delayed payment settles, not while it is pending', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => paymentIntentResponse(80)));

    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));
    expect(fetch).not.toHaveBeenCalled();
    await handleEventBridgeEvent(sessionEvent('evt_2', 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }));

    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', stripe_fee_cents: 80 });
  });

  it('settles and announces the gift when the fee lookup fails, leaving the fee unknown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));

    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    expect(db.rows[0].payment_status).toBe('paid');
    expect(db.rows[0].stripe_fee_cents).toBeUndefined();
    expect(publishedDetailTypes()).toEqual(['donation.completed']);
  });

  // fetch that never answers on its own, but rejects once aborted, as real fetch does.
  function stalledFetch() {
    return vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
  }

  it('announces the gift before it asks Stripe for the fee', async () => {
    const order = [];
    eventBridgeSendMock.mockImplementation(async () => { order.push('announce'); return { FailedEntryCount: 0 }; });
    vi.stubGlobal('fetch', vi.fn(async () => { order.push('fee lookup'); return paymentIntentResponse(39); }));

    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    expect(order).toEqual(['announce', 'fee lookup']);
    const feeUpdate = db.client.query.mock.calls.find(([q]) => typeof q === 'object');
    expect(feeUpdate[0].query_timeout).toBe(REPORTING_DEADLINES.feeUpdateMs);
  });

  it('gives up on a stalled fee lookup within its deadline, after the gift is announced', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('fetch', stalledFetch());
      let finished = false;
      const handling = handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }))
        .then(() => { finished = true; });

      await vi.advanceTimersByTimeAsync(REPORTING_DEADLINES.feeLookupMs - 1);
      expect(publishedDetailTypes()).toEqual(['donation.completed']);
      expect(finished).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await handling;

      expect(vi.mocked(fetch).mock.calls[0][1].signal.aborted).toBe(true);
      expect(db.rows[0].payment_status).toBe('paid');
      expect(db.rows[0].stripe_fee_cents).toBeUndefined();
      expect(db.client.end).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up on a stalled fee update within its deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('fetch', vi.fn(async () => paymentIntentResponse(39)));
      const original = db.client.query.getMockImplementation();
      db.client.query.mockImplementation((q, params) => (typeof q === 'object' ? new Promise(() => {}) : original(q, params)));

      const handling = handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));
      await vi.advanceTimersByTimeAsync(REPORTING_DEADLINES.feeUpdateMs);
      await handling;

      expect(publishedDetailTypes()).toEqual(['donation.completed']);
      expect(db.rows[0].stripe_fee_cents).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('records the fee of a gift refunded in full before it settled, without announcing it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => paymentIntentResponse(39)));

    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', { payment_status: 'paid' }));

    expect(db.rows[0]).toMatchObject({ payment_status: 'refunded', stripe_fee_cents: 39 });
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
  });

  it('returns the checkout within the deadline when the database connection stalls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) })));
      const stalled = { connect: vi.fn(() => new Promise(() => {})), query: vi.fn(), end: vi.fn(() => new Promise(() => {})) };
      createDbClientMock.mockResolvedValueOnce(stalled);

      let result = null;
      const creating = createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234' })
        .then((value) => { result = value; });
      await vi.advanceTimersByTimeAsync(REPORTING_DEADLINES.checkoutRecordMs - 1);
      expect(result).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await creating;

      expect(result).toEqual({ clientSecret: 'secret', checkoutSessionId: 'cs_pif' });
      expect(createDbClientMock).toHaveBeenLastCalledWith({
        connectionTimeoutMillis: REPORTING_DEADLINES.checkoutRecordMs,
        query_timeout: REPORTING_DEADLINES.checkoutRecordMs,
      });
      expect(stalled.query).not.toHaveBeenCalled();
      // Closing is started but never waited on.
      expect(stalled.end).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps checkout reporting by the time left after a slow but successful Stripe call', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const budgetMs = 10_000;
      const start = Date.now();
      const getRemainingTimeMs = () => budgetMs - (Date.now() - start);
      // Stripe answers after 8.8s, leaving 1.2s: reporting gets 1.2s - 1s margin.
      vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => setTimeout(
        () => resolve({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) }),
        8_800
      ))));
      const stalled = { connect: vi.fn(() => new Promise(() => {})), query: vi.fn(), end: vi.fn(() => new Promise(() => {})) };
      createDbClientMock.mockResolvedValueOnce(stalled);

      let returnedAt = null;
      const creating = createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234', getRemainingTimeMs })
        .then((value) => { returnedAt = Date.now() - start; return value; });
      await vi.advanceTimersByTimeAsync(8_800 + 199);
      expect(returnedAt).toBeNull();
      await vi.advanceTimersByTimeAsync(1);

      await expect(creating).resolves.toEqual({ clientSecret: 'secret', checkoutSessionId: 'cs_pif' });
      expect(returnedAt).toBe(9_000);
      expect(returnedAt).toBeLessThanOrEqual(budgetMs - REPORTING_DEADLINES.responseMarginMs);
      expect(createDbClientMock).toHaveBeenLastCalledWith({ connectionTimeoutMillis: 200, query_timeout: 200 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips checkout reporting when too little time is left', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) })));
    const calls = createDbClientMock.mock.calls.length;

    await expect(createDonationCheckoutSession(base, { headers: {} }, 'corr-1', {
      idempotencyKey: 'attempt-1234',
      getRemainingTimeMs: () => REPORTING_DEADLINES.responseMarginMs + REPORTING_DEADLINES.minCheckoutRecordMs - 1,
    })).resolves.toEqual({ clientSecret: 'secret', checkoutSessionId: 'cs_pif' });

    expect(createDbClientMock.mock.calls.length).toBe(calls);
    expect(db.checkoutSessions.size).toBe(0);
  });

  it('uses the full reporting deadline when plenty of time is left', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) })));

    await createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234', getRemainingTimeMs: () => 9_500 });

    expect(createDbClientMock).toHaveBeenLastCalledWith({
      connectionTimeoutMillis: REPORTING_DEADLINES.checkoutRecordMs,
      query_timeout: REPORTING_DEADLINES.checkoutRecordMs,
    });
    expect(db.checkoutSessions.has('cs_pif')).toBe(true);
  });

  it('returns the checkout within the deadline when the insert stalls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_pif', client_secret: 'secret' }) })));
      const stalled = { connect: vi.fn(async () => {}), query: vi.fn(() => new Promise(() => {})), end: vi.fn(async () => {}) };
      createDbClientMock.mockResolvedValueOnce(stalled);

      const creating = createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234' });
      await vi.advanceTimersByTimeAsync(REPORTING_DEADLINES.checkoutRecordMs);

      await expect(creating).resolves.toEqual({ clientSecret: 'secret', checkoutSessionId: 'cs_pif' });
      expect(stalled.end).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not look up fees for standard gifts', async () => {
    vi.stubGlobal('fetch', vi.fn());

    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed', {
      payment_status: 'paid',
      metadata: { donation_mode: 'one_time', user_id: USER_ID },
    }));

    expect(fetch).not.toHaveBeenCalled();
    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', donation_kind: 'standard' });
  });
});

describe('seed request refs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetSeedRequestRefKeyCache();
  });

  it('verifies only refs signed with the shared key', () => {
    expect(verifySeedRequestRef(SEED_REQUEST_REF, SIGNING_KEY)).toBe(true);
    expect(verifySeedRequestRef(FORGED_REF, SIGNING_KEY)).toBe(false);
    expect(verifySeedRequestRef(SEED_REQUEST_REF, 'other')).toBe(false);
    expect(verifySeedRequestRef('sr_short.x', SIGNING_KEY)).toBe(false);
    expect(verifySeedRequestRef(SEED_REQUEST_REF, undefined)).toBe(false);
  });

  it('reads the shared SSM parameter once per container and fails closed without it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = { send: vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue({ Parameter: { Value: 'k' } }) };
    const env = { SEED_REQUEST_REF_SIGNING_PARAMETER_NAME: '/ogf/okra/staging/seed-request-ref-signing-key' };
    await expect(getSeedRequestRefKey({ env, client })).rejects.toThrow('is not configured');
    expect(await getSeedRequestRefKey({ env, client })).toBe('k');
    expect(await getSeedRequestRefKey({ env, client })).toBe('k');
    expect(client.send).toHaveBeenCalledTimes(2);
    expect(client.send.mock.calls[0][0].input).toEqual({
      Name: env.SEED_REQUEST_REF_SIGNING_PARAMETER_NAME, WithDecryption: true
    });
    await expect(getSeedRequestRefKey({ env: {} })).rejects.toThrow('is not configured');
  });
});

describe('parseIdempotencyKey', () => {
  it('accepts a UUID or similar token and rejects anything else', () => {
    expect(parseIdempotencyKey(undefined)).toBeNull();
    expect(parseIdempotencyKey('')).toBeNull();
    expect(parseIdempotencyKey('0b8e8f5e-2f3a-4c7d-9b1a-123456789abc')).toBe('0b8e8f5e-2f3a-4c7d-9b1a-123456789abc');
    expect(() => parseIdempotencyKey('short')).toThrow('Idempotency-Key must be');
    expect(() => parseIdempotencyKey('has spaces in it')).toThrow('Idempotency-Key must be');
  });
});

describe('seed program sponsorships (#456)', () => {
  const returnUrl = 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}';
  const base = {
    mode: 'one_time',
    kind: 'sponsorship',
    sponsorType: 'organization',
    organizationName: 'Acme Feed & Seed',
    amountCents: 25000,
    returnUrl,
    donorName: 'Sam Sponsor',
    donorEmail: 'sam@example.com',
  };
  let db;

  beforeEach(() => {
    eventBridgeSendMock.mockReset();
    eventBridgeSendMock.mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
    db = createFakeDb();
    createDbClientMock.mockResolvedValue(db.client);
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    resolveOptionalAuthContextMock.mockResolvedValue(null);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'cs_sp', client_secret: 'secret' }) })));
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
  });

  const checkout = (payload, key = 'attempt-1234') =>
    createDonationCheckoutSession(payload, { headers: {} }, 'corr-1', { idempotencyKey: key });

  it('accepts each preset and a custom amount through the standard checkout', async () => {
    for (const amountCents of [10000, 25000, 50000, 100000, 250000, 12345]) {
      await checkout({ ...base, amountCents });
      const params = vi.mocked(fetch).mock.calls.at(-1)[1].body;
      expect(params.get('line_items[0][price_data][unit_amount]')).toBe(String(amountCents));
      expect(params.get('mode')).toBe('payment');
    }
  });

  it('applies the existing checkout minimum to custom amounts', async () => {
    await expect(checkout({ ...base, amountCents: 499 })).rejects.toThrow('amountCents must be at least 500');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tags the session as a sponsorship with sponsor details and no recognition by default', async () => {
    await checkout(base);
    const params = vi.mocked(fetch).mock.calls[0][1].body;
    expect(params.get('metadata[donation_kind]')).toBe('sponsorship');
    expect(params.get('metadata[sponsor_type]')).toBe('organization');
    expect(params.get('metadata[sponsor_organization]')).toBe('Acme Feed & Seed');
    expect(params.get('metadata[public_recognition_consent]')).toBe('false');
    expect(params.get('line_items[0][price_data][product_data][name]')).toBe("Olivia's Garden Seed Program Sponsorship");
    expect(params.get('line_items[0][price_data][product_data][description]')).not.toContain('bee');
  });

  it('records recognition only when it is explicitly given', async () => {
    await checkout({ ...base, publicRecognitionConsent: true });
    expect(vi.mocked(fetch).mock.calls[0][1].body.get('metadata[public_recognition_consent]')).toBe('true');
  });

  it('keeps an anonymous sponsor out of the metadata and refuses name or recognition with it', async () => {
    await checkout({ ...base, sponsorType: 'individual', organizationName: undefined, anonymousDonation: true });
    const params = vi.mocked(fetch).mock.calls[0][1].body;
    expect(params.get('metadata[anonymous_donation]')).toBe('true');
    expect(params.has('metadata[donor_name]')).toBe(false);
    expect(params.has('metadata[donor_email]')).toBe(false);
    expect(params.has('metadata[sponsor_organization]')).toBe(false);
    expect(params.get('metadata[public_recognition_consent]')).toBe('false');

    await expect(checkout({ ...base, anonymousDonation: true })).rejects.toThrow('Anonymous sponsorships cannot');
    await expect(checkout({ ...base, sponsorType: 'individual', organizationName: undefined, anonymousDonation: true, publicRecognitionConsent: true }))
      .rejects.toThrow('Anonymous sponsorships cannot');
  });

  it('rejects invalid sponsor input before calling Stripe', async () => {
    const cases = [
      [{ mode: 'recurring' }, 'Sponsorships must be one-time'],
      [{ sponsorType: undefined }, 'sponsorType must be one of'],
      [{ sponsorType: 'individual' }, 'organizationName is only accepted for organization sponsors'],
      [{ organizationName: 'x'.repeat(121) }, 'organizationName must be at most 120'],
      [{ dedicationName: 'Pat' }, 'not accepted for sponsorships'],
    ];
    for (const [change, message] of cases) {
      await expect(checkout({ ...base, ...change })).rejects.toThrow(message);
    }
    for (const kind of ['standard', 'pay_it_forward']) {
      await expect(checkout({ mode: 'one_time', amountCents: 500, returnUrl, kind, sponsorType: 'individual', ...(kind === 'pay_it_forward' ? { seedRequestRef: SEED_REQUEST_REF } : {}) }))
        .rejects.toThrow('only accepted for sponsorships');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the same form to Stripe under one Idempotency-Key and records the started session once', async () => {
    await checkout(base);
    await checkout(base);

    const [first, second] = vi.mocked(fetch).mock.calls;
    expect(first[1].headers['idempotency-key']).toBe('donation-checkout:attempt-1234');
    expect(second[1].headers['idempotency-key']).toBe(first[1].headers['idempotency-key']);
    expect(second[1].body.toString()).toBe(first[1].body.toString());
    expect([...db.checkoutSessions.entries()]).toEqual([
      ['cs_sp', { donation_kind: 'sponsorship', seed_request_ref: null, amount_cents: 25000, expired_at: null }],
    ]);
  });

  function sponsorshipSession(eventId, type, { payment = 'unpaid', metadata = {} } = {}) {
    return sessionEvent(eventId, type, {
      id: 'cs_sp',
      payment_intent: 'pi_sp',
      amount_total: 25000,
      payment_status: payment,
      metadata: {
        donation_mode: 'one_time',
        donation_kind: 'sponsorship',
        sponsor_type: 'organization',
        sponsor_organization: 'Acme Feed & Seed',
        public_recognition_consent: 'true',
        donor_name: 'Sam Sponsor',
        donor_email: 'sam@example.com',
        ...metadata,
      },
    });
  }

  it('counts a sponsorship only when paid, once, and stores sponsor details and the fee', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ latest_charge: { balance_transaction: { fee: 755 } } }),
    })));

    await handleEventBridgeEvent(sponsorshipSession('evt_1', 'checkout.session.completed'));
    expect(db.rows[0]).toMatchObject({ payment_status: 'pending', donation_kind: 'sponsorship' });
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    await handleEventBridgeEvent(sponsorshipSession('evt_2', 'checkout.session.async_payment_succeeded', { payment: 'paid' }));
    await handleEventBridgeEvent(sponsorshipSession('evt_2', 'checkout.session.async_payment_succeeded', { payment: 'paid' }));
    await handleEventBridgeEvent(sponsorshipSession('evt_1', 'checkout.session.completed'));

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({
      payment_status: 'paid',
      donation_kind: 'sponsorship',
      seed_request_ref: null,
      sponsor_type: 'organization',
      sponsor_organization_name: 'Acme Feed & Seed',
      public_recognition_consent: true,
      stripe_fee_cents: 755,
    });
    expect(publishedDetailTypes()).toEqual(['donation.completed']);
    const detail = JSON.parse(eventBridgeSendMock.mock.calls[0][0].input.Entries[0].Detail);
    expect(detail).toMatchObject({ kind: 'sponsorship', sponsorType: 'organization', publicRecognitionConsent: true, amountCents: 25000 });
  });

  it('never counts a failed delayed sponsorship', async () => {
    await handleEventBridgeEvent(sponsorshipSession('evt_1', 'checkout.session.completed'));
    await handleEventBridgeEvent(sponsorshipSession('evt_3', 'checkout.session.async_payment_failed'));

    expect(db.rows[0].payment_status).toBe('failed');
    expect(db.user.donation_total_cents).toBe(0);
    expect(eventBridgeSendMock).not.toHaveBeenCalled();
  });

  it('drops organization name and recognition from an anonymous gift even if metadata carries them', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    await handleEventBridgeEvent(sponsorshipSession('evt_1', 'checkout.session.completed', {
      payment: 'paid',
      metadata: { anonymous_donation: 'true' },
    }));

    expect(db.rows[0]).toMatchObject({
      sponsor_organization_name: null,
      public_recognition_consent: false,
      anonymous_donation: true,
    });
  });

  it('applies a refund to a sponsorship like any other gift', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    await handleEventBridgeEvent(sponsorshipSession('evt_1', 'checkout.session.completed', { payment: 'paid' }));
    await handleEventBridgeEvent({
      id: 'bridge-evt_r',
      'detail-type': 'charge.refunded',
      detail: { id: 'evt_r', type: 'charge.refunded', data: { object: { id: 'ch_sp', payment_intent: 'pi_sp', amount: 25000, amount_refunded: 25000, refunded: true } } },
    });

    expect(db.rows[0]).toMatchObject({ payment_status: 'refunded', refunded_amount_cents: 25000, donation_kind: 'sponsorship' });
  });

  it('backfills a missing start record from Stripe’s session creation time when a sponsorship settles', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    const event = sponsorshipSession('evt_1', 'checkout.session.completed', { payment: 'paid' });
    event.detail.data.object.created = 1796000000;

    await handleEventBridgeEvent(event);

    expect(db.rows[0]).toMatchObject({ payment_status: 'paid', donation_kind: 'sponsorship' });
    expect(db.checkoutSessions.get('cs_sp')).toMatchObject({ donation_kind: 'sponsorship', seed_request_ref: null, amount_cents: 25000, created_at: 1796000000 });
  });

  it('keeps the start record made at checkout and still settles when the backfill fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    db.checkoutSessions.set('cs_sp', { donation_kind: 'sponsorship', seed_request_ref: null, amount_cents: 25000, expired_at: null, created_at: 'at-checkout' });
    const event = sponsorshipSession('evt_1', 'checkout.session.completed', { payment: 'paid' });
    event.detail.data.object.created = 1796000000;

    await handleEventBridgeEvent(event);
    expect(db.checkoutSessions.get('cs_sp').created_at).toBe('at-checkout');

    const original = db.client.query.getMockImplementation();
    db.client.query.mockImplementation((q, params) => {
      const sql = typeof q === 'string' ? q : q.text;
      if (sql.includes('insert into donation_checkout_sessions')) return Promise.reject(new Error('relation does not exist'));
      return original(q, params);
    });
    const second = sponsorshipSession('evt_2', 'checkout.session.completed', { payment: 'paid' });
    second.detail.data.object.id = 'cs_sp2';
    second.detail.data.object.payment_intent = 'pi_sp2';
    second.detail.data.object.created = 1796000100;
    await expect(handleEventBridgeEvent(second)).resolves.not.toThrow();
    expect(db.rows.find((r) => r.stripe_checkout_session_id === 'cs_sp2')).toMatchObject({ payment_status: 'paid' });
  });

  it('records an expired sponsorship session as a sponsorship', async () => {
    await handleEventBridgeEvent({
      id: 'bridge-x',
      'detail-type': 'checkout.session.expired',
      detail: { id: 'evt_x', type: 'checkout.session.expired', data: { object: { id: 'cs_gone', amount_total: 10000, created: 1796000000, metadata: { donation_mode: 'one_time', donation_kind: 'sponsorship' } } } },
    });

    expect(db.checkoutSessions.get('cs_gone')).toMatchObject({ donation_kind: 'sponsorship', seed_request_ref: null, amount_cents: 10000 });
  });
});
