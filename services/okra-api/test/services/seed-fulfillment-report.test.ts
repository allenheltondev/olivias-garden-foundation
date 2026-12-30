import { describe, expect, it, vi } from 'vitest';

vi.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: vi.fn(() => ({})) }));
vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: vi.fn(() => ({ send: vi.fn() })) },
  GetCommand: vi.fn(), ScanCommand: vi.fn(), UpdateCommand: vi.fn(), TransactWriteCommand: vi.fn(),
}));
vi.mock('../../scripts/db-client.mjs', () => ({ createDbClient: vi.fn() }));

import {
  buildBudgetStatus,
  buildSeedFulfillmentReport,
  loadSeedDonations,
  normalizeRequest,
  resolveFulfillmentRange,
} from '../../src/services/seed-fulfillment-report.mjs';
import { DEFAULT_SETTINGS } from '../../src/services/seed-fulfillment-settings.mjs';
import { zonedPeriodStart } from '../../src/services/zoned-time.mjs';

const TZ = 'America/Chicago';
// Midnight starting Dec 11 in Chicago (UTC-6): 10 of December's 31 days have passed.
const NOW = new Date('2026-12-11T06:00:00.000Z');

const v0 = { ...DEFAULT_SETTINGS, alertThresholdsPercent: [75, 90, 100] };
const v1 = { ...v0, version: 1, effectiveFrom: '2026-12-08T00:00:00.000Z', postageCents: 73 }; // 80¢ a packet
const versions = [v0, v1];
const settings = (overrides = {}) => ({ ...v1, version: 2, effectiveFrom: '2026-12-09T00:00:00.000Z', postageCents: 82, monthlyBudgetCents: 1000, ...overrides });

let n = 0;
function req(fields: Record<string, unknown>) {
  n += 1;
  return normalizeRequest({ requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, fulfillmentMethod: 'mail', ...fields });
}

function scenario() {
  return [
    // Fulfilled this month: an actual cost, a snapshot from v1, and a legacy one with no snapshot.
    req({ createdAt: '2026-12-01T15:00:00Z', requestStatus: 'handled', handledAt: '2026-12-04T15:00:00Z', estimatedCostCents: 89, actualCostCents: 120 }),
    req({ createdAt: '2026-12-02T15:00:00Z', requestStatus: 'handled', handledAt: '2026-12-08T15:00:00Z', estimatedCostCents: 80, costSettingsVersion: 1 }),
    req({ createdAt: '2026-11-28T15:00:00Z', requestStatus: 'handled', handledAt: '2026-12-02T15:00:00Z' }),
    req({ createdAt: '2026-12-03T15:00:00Z', requestStatus: 'handled', handledAt: '2026-12-05T15:00:00Z', fulfillmentMethod: 'in_person' }),
    // Fulfilled last month: not this month's expense.
    req({ createdAt: '2026-11-10T15:00:00Z', requestStatus: 'handled', handledAt: '2026-11-20T15:00:00Z', estimatedCostCents: 89 }),
    // Outstanding: two carried over from November, two made this month (one undone: open, no handledAt).
    req({ createdAt: '2026-11-25T15:00:00Z' }),
    req({ createdAt: '2026-11-29T15:00:00Z', requestStatus: 'open' }),
    req({ createdAt: '2026-12-06T15:00:00Z' }),
    req({ createdAt: '2026-12-07T15:00:00Z', requestStatus: 'open', reopenedAt: '2026-12-09T15:00:00Z' }),
    // Waitlisted this month: not committed.
    req({ createdAt: '2026-12-09T15:00:00Z', requestStatus: 'waitlisted', waitlistedAt: '2026-12-09T15:00:00Z' }),
    // Cancelled this month: neither demand nor cost.
    req({ createdAt: '2026-12-09T16:00:00Z', requestStatus: 'cancelled', cancelledAt: '2026-12-10T15:00:00Z' }),
  ];
}

function gift(paidAt: string, amountCents: number, { refundedAmountCents = 0, feeCents = null as number | null, paymentStatus = 'paid' } = {}) {
  return { paidAt, amountCents, refundedAmountCents, feeCents, paymentStatus, seedRequestRef: 'ref', checkoutSessionId: null, donorKey: null };
}

const donations = [
  gift('2026-12-03T15:00:00Z', 2000, { feeCents: 88 }),
  // Paid then fully refunded: Stripe keeps its fee, so it nets to -fee.
  gift('2026-12-05T15:00:00Z', 1000, { refundedAmountCents: 1000, feeCents: 59, paymentStatus: 'refunded' }),
  // Prior month: no carryover into December.
  gift('2026-11-30T15:00:00Z', 500, { feeCents: 45 }),
];

describe('buildBudgetStatus', () => {
  const status = buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations, now: NOW });

  it('uses calendar months in the budget time zone', () => {
    expect(status.period).toEqual({
      month: '2026-12',
      start: '2026-12-01T06:00:00.000Z',
      end: '2027-01-01T06:00:00.000Z',
      timeZone: TZ,
      daysInMonth: 31,
      elapsedDays: 10,
      remainingDays: 21,
    });
  });

  it('counts incurred cost once, preferring recorded actuals, and keeps past estimates as they were', () => {
    // 120 actual + 80 (v1 snapshot) + 89 (legacy: the version in effect on Dec 2). In person costs nothing.
    expect(status.incurred).toEqual({
      packets: 3,
      estimatedCents: 89 + 80 + 89,
      bestKnownCents: 120 + 80 + 89,
      actual: { packets: 1, cents: 120, estimatedCentsForSamePackets: 89 },
    });
  });

  it('treats open requests, including last month’s, as outstanding committed cost at the current rate', () => {
    expect(status.outstandingCommitted).toEqual({ mailRequests: 4, estimatedCents: 4 * 89 });
    expect(status.committedCents).toBe(289 + 356);
  });

  it('keeps waitlisted requests out of committed cost', () => {
    expect(status.waitlistedUncommitted).toEqual({ mailRequests: 1, estimatedCents: 89 });
  });

  it('projects end-of-month expense from elapsed days and this month’s demand', () => {
    // 5 mailed requests made this month and not cancelled, over 10 days: 0.5/day for 21 more days.
    expect(status.projection).toMatchObject({
      label: 'projection',
      mailRequestsThisMonth: 5,
      dailyDemand: 0.5,
      projectedNewRequests: 10.5,
      projectedWaitlistAdditions: 0,
      projectedNewCents: 935,
      projectedEndOfMonthCents: 645 + 935,
    });
    expect(status.projection.formula).toMatch(/elapsedDays/);
  });

  it('compares the gross budget with expense and reports the net funding gap beside it', () => {
    expect(status.remainingBudget).toEqual({ afterCommittedCents: 1000 - 645, afterProjectedCents: 1000 - 1580 });
    expect(status.percentOfBudget).toEqual({ committed: 0.645, projected: 1.58 });
    // 2000 - 88 fee, then a fully refunded gift's kept fee (-59). November's gift isn't carried over.
    expect(status.netDonationsCents).toBe(1853);
    expect(status.netFundingGap).toEqual({ incurredCents: 289 - 1853, committedCents: 645 - 1853, projectedCents: 1580 - 1853 });
  });

  it('marks each threshold by the basis that crossed it', () => {
    expect(status.thresholds.map((t: any) => [t.percent, t.thresholdCents, t.committedCrossed, t.projectedCrossed])).toEqual([
      [75, 750, false, true],
      [90, 900, false, true],
      [100, 1000, false, true],
    ]);
  });

  it('has no thresholds, remaining budget or percentages when no budget is set', () => {
    const unset = buildBudgetStatus({ requests: scenario(), settings: settings({ monthlyBudgetCents: null }), versions, donations, now: NOW });
    expect(unset).toMatchObject({ budgetSet: false, monthlyBudgetCents: null, remainingBudget: null, percentOfBudget: null, thresholds: [] });
    // The costs are still reported.
    expect(unset.committedCents).toBe(645);
  });

  it('projects no new committed cost while the waitlist is on, and says how many would join it', () => {
    const waitlisting = buildBudgetStatus({ requests: scenario(), settings: settings({ waitlistEnabled: true }), versions, donations, now: NOW });
    expect(waitlisting.projection).toMatchObject({ projectedNewRequests: 0, projectedWaitlistAdditions: 10.5, projectedEndOfMonthCents: 645 });
  });

  it('rolls over at local midnight: a new month starts with nothing incurred and open requests carried once', () => {
    const lastSecond = buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations, now: new Date('2027-01-01T05:59:59.000Z') });
    expect(lastSecond.period.month).toBe('2026-12');
    const january = buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations, now: new Date('2027-01-01T06:00:00.000Z') });
    expect(january.period).toMatchObject({ month: '2027-01', start: '2027-01-01T06:00:00.000Z', elapsedDays: 0 });
    expect(january.incurred.bestKnownCents).toBe(0);
    expect(january.committedCents).toBe(4 * 89);
    expect(january.netDonationsCents).toBe(0);
    // Less than a day in: demand is divided by at least one day, not by ~0.
    expect(january.projection.dailyDemand).toBe(0);
  });

  it('does not change past estimates when the packet cost changes, only open and future ones', () => {
    const pricier = buildBudgetStatus({ requests: scenario(), settings: settings({ postageCents: 150 }), versions, donations, now: NOW });
    expect(pricier.incurred.bestKnownCents).toBe(289);
    expect(pricier.outstandingCommitted.estimatedCents).toBe(4 * 157);
  });

  it('counts sponsorships as seed program revenue beside pay it forward, by kind, without moving the gross budget', () => {
    const mixed = [
      ...donations.map((g) => ({ ...g, kind: 'pay_it_forward' })),
      // A sponsorship this month, and one paid then partly refunded.
      { ...gift('2026-12-06T15:00:00Z', 10_000, { feeCents: 320 }), kind: 'sponsorship' },
      { ...gift('2026-12-07T15:00:00Z', 25_000, { refundedAmountCents: 5_000, feeCents: 755 }), kind: 'sponsorship' },
      // Prior month: no carryover.
      { ...gift('2026-11-29T15:00:00Z', 50_000, { feeCents: 1_480 }), kind: 'sponsorship' },
    ];
    const withSponsors = buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations: mixed, now: NOW });
    const payItForwardOnly = buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations, now: NOW });

    const sponsorshipNet = (10_000 - 320) + (25_000 - 5_000 - 755);
    expect(withSponsors.netDonationsByKind).toEqual({ payItForwardCents: payItForwardOnly.netDonationsCents, sponsorshipCents: sponsorshipNet });
    expect(withSponsors.netDonationsCents).toBe(payItForwardOnly.netDonationsCents + sponsorshipNet);
    expect(withSponsors.netFundingGap.projectedCents).toBe(payItForwardOnly.netFundingGap.projectedCents - sponsorshipNet);
    // The budget is gross expense: revenue never moves committed, projected or the thresholds.
    expect(withSponsors.committedCents).toBe(payItForwardOnly.committedCents);
    expect(withSponsors.projection.projectedEndOfMonthCents).toBe(payItForwardOnly.projection.projectedEndOfMonthCents);
    expect(withSponsors.thresholds).toEqual(payItForwardOnly.thresholds);

    const range = resolveFulfillmentRange({ from: '2026-12-01', to: '2026-12-11', granularity: 'day' }, TZ, NOW);
    const report = buildSeedFulfillmentReport({ range, requests: scenario(), settings: settings(), versions, donations: mixed, now: NOW });
    expect(report.totals.netDonationsByKind.sponsorshipCents).toBe(sponsorshipNet);
    expect(report.totals.netDonationsByKind.payItForwardCents + report.totals.netDonationsByKind.sponsorshipCents)
      .toBe(report.totals.netDonationsCents);
    expect(report.totals.netFundingGapCents).toBe(report.totals.incurred.bestKnownCents - report.totals.netDonationsCents);
    const sum = (key: 'payItForwardCents' | 'sponsorshipCents') =>
      report.buckets.reduce((total: number, b: any) => total + b.netDonationsByKind[key], 0);
    expect(sum('sponsorshipCents')).toBe(sponsorshipNet);
    expect(sum('payItForwardCents')).toBe(report.totals.netDonationsByKind.payItForwardCents);
  });

  it('has no by-kind split when donations are unavailable', () => {
    expect(buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations: null, now: NOW }).netDonationsByKind).toBeNull();
  });

  it('reports donations as unavailable rather than as zero', () => {
    const offline = buildBudgetStatus({ requests: scenario(), settings: settings(), versions, donations: null, now: NOW });
    expect(offline.netDonationsCents).toBeNull();
    expect(offline.netFundingGap).toBeNull();
  });
});

describe('buildSeedFulfillmentReport', () => {
  const range = resolveFulfillmentRange({ from: '2026-12-01', to: '2026-12-11', granularity: 'day' }, TZ, NOW);
  const report = buildSeedFulfillmentReport({ range, requests: scenario(), settings: settings(), versions, donations, now: NOW });

  it('reads plain dates as local midnight in the budget time zone', () => {
    expect(report.range).toEqual({ from: '2026-12-01T06:00:00.000Z', to: '2026-12-11T06:00:00.000Z', granularity: 'day', timeZone: TZ });
  });

  it('totals received, fulfilled, cancelled and waitlisted requests, money and coverage', () => {
    expect(report.totals).toMatchObject({
      received: 7,
      receivedMail: 6,
      fulfilled: 4,
      fulfilledMail: 3,
      cancelled: 1,
      enteredWaitlist: 1,
      releasedFromWaitlist: 0,
      netDonationsCents: 1853,
      netFundingGapCents: 289 - 1853,
      revenueCoverageRate: 6.4118,
    });
    expect(report.current).toMatchObject({
      outstanding: { requests: 4, mailRequests: 4, committedEstimatedCents: 356 },
      waitlisted: { requests: 1, mailRequests: 1, uncommittedEstimatedCents: 89 },
    });
    expect(report.costBasis).toMatchObject({ basis: 'estimate', costPerPacketCents: 89 });
  });

  it('has a bucket for every local day, and buckets add up to the totals', () => {
    expect(report.buckets).toHaveLength(10);
    expect(report.buckets[0].periodStart).toBe('2026-12-01T06:00:00.000Z');
    const sum = (key: string) => report.buckets.reduce((total: number, b: any) => total + b[key], 0);
    expect(sum('received')).toBe(report.totals.received);
    expect(sum('fulfilled')).toBe(report.totals.fulfilled);
    expect(sum('netDonationsCents')).toBe(report.totals.netDonationsCents);
    expect(report.buckets.find((b: any) => b.periodStart === '2026-12-04T06:00:00.000Z').incurred.bestKnownCents).toBe(120);
  });

  it('buckets weeks from Monday and months from the 1st, locally', () => {
    const weekly = buildSeedFulfillmentReport({
      range: resolveFulfillmentRange({ from: '2026-11-01', to: '2027-01-01', granularity: 'week' }, TZ, NOW),
      requests: scenario(), settings: settings(), versions, donations, now: NOW,
    });
    for (const bucket of weekly.buckets.slice(1)) {
      const local = new Date(new Date(bucket.periodStart).getTime() - 6 * 3600_000);
      expect(local.getUTCDay()).toBe(1);
    }
    const monthly = buildSeedFulfillmentReport({
      range: resolveFulfillmentRange({ from: '2026-11-01', to: '2027-01-01', granularity: 'month' }, TZ, NOW),
      requests: scenario(), settings: settings(), versions, donations, now: NOW,
    });
    expect(monthly.buckets.map((b: any) => b.periodStart)).toEqual(['2026-11-01T05:00:00.000Z', '2026-12-01T06:00:00.000Z']);
    expect(monthly.buckets.map((b: any) => b.fulfilled)).toEqual([1, 4]);
  });

  it('buckets a large history in one pass, matching each event’s local period across DST changes', () => {
    // Two years of daily demand: 8,000 requests with every kind of event, and gifts.
    const start = Date.parse('2025-01-01T06:00:00Z');
    const span = 731 * 86_400_000;
    let seed = 7;
    const rand = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const at = (base: number, maxDays: number) => new Date(base + rand() * maxDays * 86_400_000).toISOString();
    const statuses = ['open', 'handled', 'cancelled', 'waitlisted'];
    const requests = Array.from({ length: 8_000 }, (_, i) => {
      const createdAt = at(start, 731);
      const created = Date.parse(createdAt);
      const status = statuses[i % statuses.length];
      const released = i % 5 === 0;
      return req({
        createdAt,
        fulfillmentMethod: i % 7 === 0 ? 'in_person' : 'mail',
        requestStatus: status,
        handledAt: status === 'handled' ? at(created, 20) : undefined,
        cancelledAt: status === 'cancelled' ? at(created, 20) : undefined,
        waitlistedAt: status === 'waitlisted' || released ? createdAt : undefined,
        releasedFromWaitlistAt: released && status !== 'waitlisted' ? at(created, 10) : undefined,
        estimatedCostCents: status === 'handled' ? 89 : undefined,
      });
    });
    const gifts = Array.from({ length: 2_000 }, () => gift(at(start, 731), 500, { feeCents: 45 }));
    const now = new Date(start + span + 86_400_000);

    for (const granularity of ['day', 'week', 'month']) {
      const range = resolveFulfillmentRange({ from: '2025-01-01', to: '2027-01-01', granularity }, TZ, now);
      const began = performance.now();
      const report = buildSeedFulfillmentReport({ range, requests, settings: settings(), versions, donations: gifts, now });
      const elapsed = performance.now() - began;

      // The reference keys every event by zonedPeriodStart directly.
      const expected = new Map<string, Record<string, number>>();
      const add = (timestamp: unknown, key: string, amount = 1) => {
        if (typeof timestamp !== 'string') return;
        const t = Date.parse(timestamp);
        if (t < range.from.getTime() || t >= range.to.getTime()) return;
        const bucket = zonedPeriodStart(timestamp, granularity, TZ);
        const row = expected.get(bucket) ?? {};
        row[key] = (row[key] ?? 0) + amount;
        expected.set(bucket, row);
      };
      for (const r of requests) {
        add(r.createdAt, 'received');
        if (r.status === 'handled') add(r.handledAt, 'fulfilled');
        if (r.status === 'handled' && r.fulfillmentMethod === 'mail') add(r.handledAt, 'incurred', 89);
        if (r.status === 'cancelled') add(r.cancelledAt, 'cancelled');
        add(r.waitlistedAt, 'enteredWaitlist');
        add(r.releasedFromWaitlistAt, 'releasedFromWaitlist');
      }
      for (const g of gifts) add(g.paidAt, 'net', 455);

      for (const bucket of report.buckets) {
        const row = expected.get(bucket.periodStart) ?? {};
        expect({
          received: bucket.received,
          fulfilled: bucket.fulfilled,
          cancelled: bucket.cancelled,
          enteredWaitlist: bucket.enteredWaitlist,
          releasedFromWaitlist: bucket.releasedFromWaitlist,
          incurred: bucket.incurred.bestKnownCents,
          net: bucket.netDonationsCents,
        }).toEqual({
          received: row.received ?? 0,
          fulfilled: row.fulfilled ?? 0,
          cancelled: row.cancelled ?? 0,
          enteredWaitlist: row.enteredWaitlist ?? 0,
          releasedFromWaitlist: row.releasedFromWaitlist ?? 0,
          incurred: row.incurred ?? 0,
          net: row.net ?? 0,
        });
      }
      expect(report.buckets.map((b: any) => b.periodStart)).toEqual(expect.arrayContaining([...expected.keys()]));
      const expectedReceived = [...expected.values()].reduce((total, row) => total + (row.received ?? 0), 0);
      expect(expectedReceived).toBeGreaterThan(7_900);
      expect(report.totals.received).toBe(expectedReceived);
      // Bucketing events × buckets took minutes here; one pass takes well under a second.
      expect(elapsed).toBeLessThan(3_000);
    }
  });

  it('defaults to the current budget month by day', () => {
    expect(resolveFulfillmentRange({}, TZ, NOW)).toEqual({
      from: new Date('2026-12-01T06:00:00.000Z'), to: new Date('2027-01-01T06:00:00.000Z'), granularity: 'day',
    });
  });

  it.each([
    [{ from: 'nope' }, /from/],
    [{ from: '2026-12-10', to: '2026-12-01' }, /before/],
    [{ from: '2020-01-01', to: '2026-01-01' }, /at most/],
    [{ granularity: 'hour' }, /granularity/],
  ])('rejects %j', (params, message) => {
    expect(() => resolveFulfillmentRange(params as any, TZ, NOW)).toThrow(message);
  });
});

describe('loadSeedDonations', () => {
  it('collapses duplicate rows to one per payment and reads only USD pay-it-forward gifts and sponsorships, with their kind', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [
      { donation_kind: 'sponsorship', payment_status: 'paid', amount_cents: 10_000, refunded_amount_cents: 0, stripe_fee_cents: 320, paid_at: new Date('2026-12-02T00:00:00Z') },
    ] });
    const end = vi.fn();
    const gifts = await loadSeedDonations({ from: new Date('2026-12-01'), to: new Date('2027-01-01') }, async () => ({ connect: vi.fn(), query, end }));
    const sql = query.mock.calls[0][0];
    expect(sql).toMatch(/distinct on \(coalesce\(stripe_payment_intent_id, stripe_checkout_session_id, id::text\)\)/);
    expect(sql).toMatch(/donation_kind in \('pay_it_forward', 'sponsorship'\)/);
    expect(sql).not.toMatch(/one_time|recurring|garden/i);
    expect(gifts).toEqual([expect.objectContaining({ kind: 'sponsorship', amountCents: 10_000, feeCents: 320 })]);
    expect(sql).toMatch(/lower\(currency\) = 'usd'/);
    expect(end).toHaveBeenCalled();
  });

  it('returns null, not zero, when the database is unavailable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await loadSeedDonations({ from: new Date(), to: new Date() }, async () => {
      throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' });
    });
    expect(result).toBeNull();
  });
});

describe('hand-outs in the report', () => {
  it('count on their own day in the budget time zone, inside the range only', () => {
    const range = resolveFulfillmentRange({ from: '2026-12-01', to: '2026-12-15', granularity: 'week' }, TZ, NOW);
    const report = buildSeedFulfillmentReport({
      range, requests: [], settings: settings(), versions, donations: [], now: NOW,
      handouts: [
        { handedOutOn: '2026-11-30', packets: 1 },
        { handedOutOn: '2026-12-01', packets: 10 },
        { handedOutOn: '2026-12-07', packets: 20 }, // a Monday
        { handedOutOn: '2026-12-15', packets: 100 },
      ],
    });
    expect(report.totals.handedOut).toEqual({ handouts: 2, packets: 30 });
    expect(report.buckets.map((b) => b.handedOut.packets)).toEqual([10, 20, 0]);
    expect(report.totals).toMatchObject({ received: 0, fulfilled: 0, packetsDistributed: 30, incurred: { packets: 0, bestKnownCents: 0 } });
  });
});
