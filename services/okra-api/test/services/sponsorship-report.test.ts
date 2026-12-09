import { describe, it, expect, vi } from 'vitest';
import { buildSponsorshipReport, getSponsorshipReport, toSponsorshipGift } from '../../src/services/sponsorship-report.mjs';
import { DEFAULT_SETTINGS } from '../../src/services/seed-fulfillment-settings.mjs';

const range = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2027-01-01T00:00:00Z'), granularity: 'month' };
const cost = { costPerPacketCents: 89, settingsVersion: 3 };

function gift(overrides: Record<string, unknown>) {
  return {
    kind: 'sponsorship', sponsorType: 'individual', anonymous: false, recognitionConsent: false,
    paymentStatus: 'paid', amountCents: 25_000, refundedAmountCents: 0, feeCents: 755,
    paidAt: '2026-12-05T10:00:00.000Z', donorKey: 'a', checkoutSessionId: 'cs_1',
    ...overrides,
  };
}

const gifts = [
  gift({}),
  gift({ checkoutSessionId: 'cs_2', sponsorType: 'organization', amountCents: 100_000, feeCents: null, recognitionConsent: true, donorKey: 'b' }),
  gift({ checkoutSessionId: 'cs_3', paymentStatus: 'refunded', amountCents: 10_000, refundedAmountCents: 10_000, feeCents: 320, anonymous: true, donorKey: 'c' }),
  gift({ checkoutSessionId: 'cs_4', paymentStatus: 'pending', amountCents: 50_000, paidAt: null, donorKey: 'd' }),
  gift({ checkoutSessionId: 'cs_5', paymentStatus: 'failed', amountCents: 10_000, paidAt: null }),
  gift({ kind: 'pay_it_forward', checkoutSessionId: 'cs_6', amountCents: 500, feeCents: 45 }),
  gift({ kind: 'standard', checkoutSessionId: 'cs_7', amountCents: 2_500, feeCents: 103, donorKey: 'e' }),
  gift({ kind: 'standard', checkoutSessionId: null, amountCents: 500, feeCents: null, donorKey: 'f' }),
];
// The cohort started in the range, in its current state. cs_3 (refunded) and
// cs_4 (pending) were started last month; cs_8 was abandoned; cs_9 was started
// this month and paid next month, so its money is not in this range.
const sessions = [
  { checkoutSessionId: 'cs_1', settled: true, pending: false },
  { checkoutSessionId: 'cs_2', settled: true, pending: false },
  { checkoutSessionId: 'cs_5', settled: false, pending: false },
  { checkoutSessionId: 'cs_8', settled: false, pending: false },
  { checkoutSessionId: 'cs_9', settled: true, pending: false },
  { checkoutSessionId: 'cs_10', settled: false, pending: true },
];

describe('sponsorship report', () => {
  const report = buildSponsorshipReport({ range, gifts, sessions, cost });

  it('counts only settled sponsorship money, net of refunds and fees, apart from other gifts', () => {
    // cs_1: 25,000 - 755. cs_2: 100,000 - estimated fee (2.9% + 30¢ = 2,930). cs_3: refunded in full, its fee still spent.
    expect(report.sponsorships).toMatchObject({
      settledGifts: 3,
      grossCents: 135_000,
      refundedCents: 10_000,
      fees: { actualCents: 1_075, estimatedCents: 2_930, giftsWithEstimatedFee: 1 },
      netCents: 135_000 - 10_000 - 1_075 - 2_930,
    });
    expect(report.sponsorships.gifts).toEqual({ pending: 1, failed: 1, paid: 2, refunded: 1 });
    expect(report.sponsorships.pending).toEqual({ gifts: 1, amountCents: 50_000 });
    expect(report.requestAssociated).toMatchObject({ settledGifts: 1, grossCents: 500 });
    expect(report.ordinary).toMatchObject({ settledGifts: 2, grossCents: 3_000 });
  });

  it('puts every gift in exactly one group so nothing is counted twice', () => {
    const { sponsorships, requestAssociated, ordinary, all } = report;
    expect(sponsorships.grossCents + requestAssociated.grossCents + ordinary.grossCents).toBe(all.grossCents);
    expect(sponsorships.refundedCents + requestAssociated.refundedCents + ordinary.refundedCents).toBe(all.refundedCents);
    expect(sponsorships.netCents + requestAssociated.netCents + ordinary.netCents).toBe(all.netCents);
    expect(sponsorships.settledGifts + requestAssociated.settledGifts + ordinary.settledGifts).toBe(all.settledGifts);
  });

  it('estimates funded packets from net revenue at the current cost, rounded down, and labels it', () => {
    expect(report.sponsorships.estimatedFundedPackets).toBe(Math.floor(report.sponsorships.netCents / 89));
    expect(report.sponsorships.impactBasis).toMatchObject({ basis: 'estimate', costPerPacketCents: 89, settingsVersion: 3 });
    expect(report.sponsorships.buckets).toHaveLength(1);
    expect(report.sponsorships.buckets[0]).toMatchObject({ periodStart: '2026-12-01T00:00:00.000Z', settledGifts: 3 });
  });

  it('reports no packet equivalents when no cost is set', () => {
    const none = buildSponsorshipReport({ range, gifts, sessions, cost: { costPerPacketCents: 0, settingsVersion: 0 } });
    expect(none.sponsorships.estimatedFundedPackets).toBeNull();
    expect(none.sponsorships.impactBasis.costPerPacketCents).toBeNull();
    expect(none.sponsorships.buckets[0].estimatedFundedPackets).toBeNull();
  });

  it('splits by sponsor type and counts anonymity, recognition and checkout completion without identities', () => {
    expect(report.sponsorships.byType.organization).toMatchObject({ settledGifts: 1, grossCents: 100_000 });
    expect(report.sponsorships.byType.individual).toMatchObject({ settledGifts: 2, grossCents: 35_000 });
    expect(report.sponsorships.anonymousGifts).toBe(1);
    expect(report.sponsorships.recognitionConsentGifts).toBe(1);
    expect(report.sponsorships.funnel).toMatchObject({ checkoutsStarted: 6, checkoutsCompleted: 3, checkoutsPending: 1, checkoutCompletionRate: 0.5 });
    expect(JSON.stringify(report)).not.toMatch(/cs_\d|donorKey/);
  });

  it('builds the funnel from checkouts started in the range, in their current state, apart from payment-date money', () => {
    const { funnel } = report.sponsorships;
    // cs_9 was paid after the range: completed in its cohort, but not in this range's money.
    expect(funnel.checkoutsCompleted).toBe(3);
    expect(report.sponsorships.settledGifts).toBe(3);
    // cs_3 was started last month and settled this month: in the money, not in the funnel.
    const lastMonthOnly = buildSponsorshipReport({ range, gifts: [gift({ checkoutSessionId: 'cs_3' })], sessions: [], cost });
    expect(lastMonthOnly.sponsorships.settledGifts).toBe(1);
    expect(lastMonthOnly.sponsorships.funnel).toMatchObject({ checkoutsStarted: 0, checkoutsCompleted: 0, checkoutCompletionRate: null });
    // Completed never exceeds started.
    expect(funnel.checkoutsCompleted).toBeLessThanOrEqual(funnel.checkoutsStarted);
  });

  it('counts settled gifts it could not place in a cohort instead of guessing their start', () => {
    const r = buildSponsorshipReport({ range, gifts, sessions, cost, settledGiftsWithoutStartRecord: 2 });
    expect(r.sponsorships.funnel.settledGiftsWithoutStartRecord).toBe(2);
    expect(r.sponsorships.funnel.checkoutsStarted).toBe(6);
  });

  it('handles an empty range', () => {
    const empty = buildSponsorshipReport({ range, gifts: [], sessions: [], cost });
    expect(empty.sponsorships).toMatchObject({ settledGifts: 0, netCents: 0, estimatedFundedPackets: 0 });
    expect(empty.sponsorships.funnel.checkoutCompletionRate).toBeNull();
    expect(empty.all.netCents).toBe(0);
  });
});

describe('sponsorship report loading', () => {
  it('maps database rows without exposing contact details', () => {
    const mapped = toSponsorshipGift({
      donation_kind: 'sponsorship', sponsor_type: 'organization', anonymous: false, public_recognition_consent: true,
      payment_status: 'paid', amount_cents: 10_000, refunded_amount_cents: 0, stripe_fee_cents: null,
      paid_at: new Date('2026-12-01T00:00:00Z'), stripe_checkout_session_id: 'cs_1', donor_key: 'hash',
    });
    expect(mapped).toMatchObject({ kind: 'sponsorship', recognitionConsent: true, feeCents: null, paidAt: '2026-12-01T00:00:00.000Z' });
  });

  it('queries settled gifts by payment date and builds the report', async () => {
    const query = vi.fn(async (text: string) => (text.includes('count(*)')
      ? { rows: [{ count: 0 }] }
      : text.includes('from donation_checkout_sessions s')
      ? { rows: [{ stripe_checkout_session_id: 'cs_1', settled: true, pending: false }] }
      : { rows: [{ donation_kind: 'sponsorship', sponsor_type: 'individual', payment_status: 'paid', amount_cents: 10_000, refunded_amount_cents: 0, stripe_fee_cents: 320, paid_at: new Date('2026-12-02T00:00:00Z'), stripe_checkout_session_id: 'cs_1' }] }));
    const end = vi.fn();
    const result = await getSponsorshipReport(
      { from: '2026-12-01', to: '2027-01-01' },
      { loadSettings: async () => DEFAULT_SETTINGS, makeDbClient: (async () => ({ connect: vi.fn(), query, end })) as any },
    );
    expect(query.mock.calls[0][0]).toContain("payment_status in ('paid', 'refunded')");
    expect(query.mock.calls[1][0]).toContain("s.donation_kind = 'sponsorship'");
    expect(query.mock.calls[1][0]).toContain('s.created_at >= $1 and s.created_at < $2');
    expect(query.mock.calls[1][0]).not.toContain('paid_at');
    expect(end).toHaveBeenCalledTimes(1);
    expect(result.sponsorships).toMatchObject({ settledGifts: 1, netCents: 9_680, estimatedFundedPackets: 108 });
  });

  it('places a delayed payment in the cohort it was started in, and counts payments with no start record', async () => {
    // cs_old: started last month, paid this month. cs_new: started this month, paid next month.
    const paidThisMonth = { donation_kind: 'sponsorship', sponsor_type: 'individual', payment_status: 'paid', amount_cents: 10_000, refunded_amount_cents: 0, stripe_fee_cents: 320, paid_at: new Date('2026-12-03T00:00:00Z'), stripe_checkout_session_id: 'cs_old' };
    const query = vi.fn(async (text: string) => (text.includes('count(*)')
      ? { rows: [{ count: 1 }] }
      : text.includes('from donation_checkout_sessions s')
        ? { rows: [{ stripe_checkout_session_id: 'cs_new', settled: true, pending: false }] }
        : { rows: [paidThisMonth] }));
    const result = await getSponsorshipReport(
      { from: '2026-12-01', to: '2027-01-01' },
      { loadSettings: async () => DEFAULT_SETTINGS, makeDbClient: (async () => ({ connect: vi.fn(), query, end: vi.fn() })) as any },
    );
    expect(result.sponsorships).toMatchObject({ settledGifts: 1, netCents: 9_680 });
    expect(result.sponsorships.funnel).toMatchObject({ checkoutsStarted: 1, checkoutsCompleted: 1, checkoutCompletionRate: 1, settledGiftsWithoutStartRecord: 1 });
    expect(query.mock.calls[2][0]).toContain('not exists');
  });

  it('loads failed gifts by when they were made, so the failed count is real and carries no money', async () => {
    const paid = { donation_kind: 'sponsorship', sponsor_type: 'individual', payment_status: 'paid', amount_cents: 10_000, refunded_amount_cents: 0, stripe_fee_cents: 320, paid_at: new Date('2026-12-02T00:00:00Z'), stripe_checkout_session_id: 'cs_1' };
    const failed = { donation_kind: 'sponsorship', sponsor_type: 'organization', payment_status: 'failed', amount_cents: 25_000, refunded_amount_cents: 0, stripe_fee_cents: null, paid_at: null, stripe_checkout_session_id: 'cs_2' };
    const query = vi.fn(async (text: string) => (text.includes('count(*)')
      ? { rows: [{ count: 0 }] }
      : text.includes('from donation_checkout_sessions s')
        ? { rows: [{ stripe_checkout_session_id: 'cs_1', settled: true, pending: false }, { stripe_checkout_session_id: 'cs_2', settled: false, pending: false }] }
        : { rows: [paid, failed] }));
    const result = await getSponsorshipReport(
      { from: '2026-12-01', to: '2027-01-01' },
      { loadSettings: async () => DEFAULT_SETTINGS, makeDbClient: (async () => ({ connect: vi.fn(), query, end: vi.fn() })) as any },
    );
    expect(query.mock.calls[0][0]).toContain("payment_status in ('pending', 'failed') and received_at >= $1 and received_at < $2");
    expect(result.sponsorships.gifts).toEqual({ pending: 0, failed: 1, paid: 1, refunded: 0 });
    expect(result.sponsorships).toMatchObject({ settledGifts: 1, grossCents: 10_000, netCents: 9_680 });
    expect(result.sponsorships.funnel).toMatchObject({ checkoutsStarted: 2, checkoutsCompleted: 1, checkoutsPending: 0 });
  });

  it('reports unavailable until the web-api migration has run', async () => {
    const client = { connect: vi.fn(), end: vi.fn(), query: vi.fn().mockRejectedValue(Object.assign(new Error('no column'), { code: '42703' })) };
    await expect(getSponsorshipReport({}, { loadSettings: async () => DEFAULT_SETTINGS, makeDbClient: (async () => client) as any }))
      .rejects.toThrow('not available until the web-api migrations');
    expect(client.end).toHaveBeenCalled();
  });
});
