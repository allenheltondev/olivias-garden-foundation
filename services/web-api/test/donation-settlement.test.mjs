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
  createDonationCheckoutSession,
  handleEventBridgeEvent,
  parseIdempotencyKey,
} = await import('../src/services/donations.mjs');

const USER_ID = 'cf399090-0f65-4d15-bd10-50944ce0ff9b';
const SEED_REQUEST_REF = 'sr_AbCdEfGhIjKlMnOpQrSt';

/**
 * A small stand-in for the donation_events and users tables: enough SQL
 * matching to replay Stripe events against real state, so ordering and
 * duplicate delivery can be tested end to end through processStripeEvent.
 */
function createFakeDb() {
  const rows = [];
  const user = { id: USER_ID, donation_total_cents: 0, donation_count: 0 };
  let nextId = 1;

  const query = vi.fn(async (sql, params = []) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rowCount: null, rows: [] };
    }
    if (sql.includes('pg_advisory_xact_lock')) {
      return { rowCount: 1, rows: [] };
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
        user_id: params[5],
        donation_mode: params[6],
        amount_cents: params[7],
        payment_status: params[13],
        donation_kind: params[14],
        seed_request_ref: params[15],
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

  it('ignores a refund for a charge that is not a paid donation', async () => {
    await handleEventBridgeEvent(sessionEvent('evt_1', 'checkout.session.completed'));
    await handleEventBridgeEvent(refundEvent('evt_r1', 500, true));

    expect(db.rows[0]).toMatchObject({ payment_status: 'pending', refunded_amount_cents: 0 });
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

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    resolveOptionalAuthContextMock.mockResolvedValue(null);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'cus_1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'cs_1', client_secret: 'secret_1' }) }));
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
  });

  it('accepts $3, tags the session and sends one idempotency key per attempt to Stripe', async () => {
    const result = await createDonationCheckoutSession(base, { headers: {} }, 'corr-1', { idempotencyKey: 'attempt-1234' });

    expect(result).toEqual({ clientSecret: 'secret_1', checkoutSessionId: 'cs_1' });
    const [[, customerOptions], [, checkoutOptions]] = vi.mocked(fetch).mock.calls;
    expect(customerOptions.headers['idempotency-key']).toBe('donation-customer:attempt-1234');
    expect(checkoutOptions.headers['idempotency-key']).toBe('donation-checkout:attempt-1234');
    const params = checkoutOptions.body;
    expect(params.get('line_items[0][price_data][unit_amount]')).toBe('300');
    expect(params.get('metadata[donation_kind]')).toBe('pay_it_forward');
    expect(params.get('metadata[seed_request_ref]')).toBe(SEED_REQUEST_REF);
    expect(params.get('mode')).toBe('payment');
    expect(params.get('line_items[0][price_data][product_data][description]')).toContain('permanent acrylic bee');
  });

  it('keeps the $5 minimum and no ref for standard gifts', async () => {
    await expect(createDonationCheckoutSession({ ...base, kind: undefined, seedRequestRef: undefined }, { headers: {} }, 'c'))
      .rejects.toThrow('amountCents must be at least 500');
    await expect(createDonationCheckoutSession({ ...base, kind: 'standard', amountCents: 500 }, { headers: {} }, 'c'))
      .rejects.toThrow('seedRequestRef is only accepted for pay-it-forward gifts');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects pay-it-forward gifts under $3, monthly, or without a valid ref', async () => {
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

  it('sends no idempotency header when the client gave none', async () => {
    await createDonationCheckoutSession(base, { headers: {} }, 'corr-1');
    const [, checkoutOptions] = vi.mocked(fetch).mock.calls[1];
    expect(checkoutOptions.headers).not.toHaveProperty('idempotency-key');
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
