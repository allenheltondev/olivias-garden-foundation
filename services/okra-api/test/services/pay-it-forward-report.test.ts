import { describe, it, expect } from 'vitest';
import {
  ReportInputError,
  buildPayItForwardReport,
  estimateFeeCents,
  periodStart,
  resolveReportRange,
} from '../../src/services/pay-it-forward-report.mjs';
import { classifyChannel } from '../../src/services/acquisition-channel.mjs';

const range = {
  from: new Date('2026-11-30T00:00:00Z'),
  to: new Date('2026-12-14T00:00:00Z'),
  granularity: 'week',
};

function gift(overrides: Record<string, unknown>) {
  return {
    seedRequestRef: 'ref_a',
    checkoutSessionId: null,
    paymentStatus: 'paid',
    amountCents: 500,
    refundedAmountCents: 0,
    feeCents: null,
    paidAt: null,
    donorKey: 'donor-1',
    ...overrides,
  };
}

// Six requests across two weeks:
// - r1 (AI referral) and r2 (Facebook, same person asking again) in week 1
// - r3 (no source recorded), r4 (not eligible: no gift ref), r5 (Google) and
//   r6 (issued a ref that was never seen: no checkout, no gift) in week 2
const requests = [
  { requestId: 'r1', createdAt: '2026-12-01T10:00:00.000Z', donationRef: 'ref_a', email: 'pat@example.com', submissionContext: { referrer: 'https://chatgpt.com' } },
  { requestId: 'r2', createdAt: '2026-12-02T10:00:00.000Z', donationRef: 'ref_b', email: 'PAT@example.com ', submissionContext: { utmSource: 'facebook', landingPage: '/okra' } },
  { requestId: 'r3', createdAt: '2026-12-08T10:00:00.000Z', donationRef: 'ref_c', email: 'sam@example.com' },
  { requestId: 'r4', createdAt: '2026-12-09T10:00:00.000Z', email: 'lee@example.com', submissionContext: { landingPage: '/okra', ipNetwork: '1.2.3.0/24' } },
  { requestId: 'r5', createdAt: '2026-12-10T10:00:00.000Z', donationRef: 'ref_e', email: 'kim@example.com', submissionContext: { referrer: 'https://www.google.com/search' } },
  { requestId: 'r6', createdAt: '2026-12-11T10:00:00.000Z', donationRef: 'ref_f', email: 'ash@example.com' },
];

const cohortGifts = [
  // r1: two separate gifts from the same donor; the second's fee wasn't recorded.
  gift({ seedRequestRef: 'ref_a', checkoutSessionId: 'cs1', amountCents: 500, feeCents: 45, paidAt: '2026-12-01T10:05:00.000Z' }),
  gift({ seedRequestRef: 'ref_a', checkoutSessionId: 'cs2', amountCents: 300, feeCents: null, paidAt: '2026-12-20T09:00:00.000Z' }),
  // r2: refunded in full.
  gift({ seedRequestRef: 'ref_b', checkoutSessionId: 'cs3', paymentStatus: 'refunded', amountCents: 1000, refundedAmountCents: 1000, feeCents: 59, paidAt: '2026-12-03T10:00:00.000Z' }),
  // r3: a bank debit still pending.
  gift({ seedRequestRef: 'ref_c', checkoutSessionId: 'cs4', paymentStatus: 'pending', amountCents: 300, donorKey: 'donor-2' }),
  // r5: one failed attempt, then a paid gift partly refunded, whose start wasn't recorded.
  gift({ seedRequestRef: 'ref_e', checkoutSessionId: 'cs5', paymentStatus: 'failed', amountCents: 500, donorKey: 'donor-3' }),
  gift({ seedRequestRef: 'ref_e', checkoutSessionId: 'cs6', amountCents: 2500, refundedAmountCents: 500, feeCents: 103, paidAt: '2026-12-12T10:00:00.000Z', donorKey: 'donor-3' }),
];

const sessions = [
  ...['cs1', 'cs2', 'cs3', 'cs4', 'cs5'].map((id, index) => ({
    checkoutSessionId: id,
    seedRequestRef: ['ref_a', 'ref_a', 'ref_b', 'ref_c', 'ref_e'][index],
  })),
  // r1 also opened a checkout and walked away.
  { checkoutSessionId: 'cs7', seedRequestRef: 'ref_a' },
];

const settledGifts = [
  cohortGifts[0],
  cohortGifts[2],
  cohortGifts[5],
  // A gift paid in the range for a request made before it.
  gift({ seedRequestRef: 'ref_old', checkoutSessionId: 'cs8', amountCents: 300, feeCents: 39, paidAt: '2026-12-09T10:00:00.000Z', donorKey: 'donor-4' }),
];

function build() {
  return buildPayItForwardReport({ range, requests, cohortGifts, sessions, settledGifts });
}

describe('buildPayItForwardReport', () => {
  it('counts the cohort: eligibility, proven exposure, conversion, checkout completion and money net of refunds and fees', () => {
    const { cohort } = build();

    expect(cohort.totals).toEqual({
      requests: 6,
      eligibleRequests: 5,
      // r6's ref was issued but never led to a checkout: eligible, not proven seen.
      requestsWithCheckout: 4,
      uniqueRequesters: 5,
      checkoutsStarted: 7,
      checkoutsCompleted: 4,
      checkoutCompletionRate: 0.5714,
      convertedRequests: 2,
      eligibleConversionRate: 0.4,
      gifts: { pending: 1, failed: 1, paid: 3, refunded: 1 },
      settledGifts: 4,
      grossCents: 4300,
      refundedCents: 1500,
      fees: { actualCents: 207, estimatedCents: 39, giftsWithEstimatedFee: 1 },
      netCents: 2554,
      averageGiftCents: 1075,
      uniqueDonors: 2,
      netPerEligibleRequestCents: 511,
      netPerRequestCents: 426,
    });
  });

  it('buckets the cohort by request date, keeping each request’s later gifts with it', () => {
    const { cohort } = build();

    expect(cohort.buckets.map((bucket) => ({
      periodStart: bucket.periodStart,
      requests: bucket.requests,
      eligibleRequests: bucket.eligibleRequests,
      convertedRequests: bucket.convertedRequests,
      grossCents: bucket.grossCents,
    }))).toEqual([
      // ref_a's second gift was paid on Dec 20 and still counts here.
      { periodStart: '2026-11-30T00:00:00.000Z', requests: 2, eligibleRequests: 2, convertedRequests: 1, grossCents: 1800 },
      { periodStart: '2026-12-07T00:00:00.000Z', requests: 4, eligibleRequests: 3, convertedRequests: 1, grossCents: 2500 },
    ]);
  });

  it('breaks the cohort down by channel, always listing unknown, and the channels add up to the totals', () => {
    const { channels, cohort } = build();
    const byChannel = Object.fromEntries(channels.map((row) => [row.channel, row]));

    expect(channels.map((row) => row.channel)).toEqual(['ai', 'search', 'social', 'email', 'paid', 'referral', 'direct', 'unknown']);
    expect(byChannel.ai).toMatchObject({ requests: 1, eligibleRequests: 1, requestsWithCheckout: 1, convertedRequests: 1, settledGifts: 2, grossCents: 800, netCents: 716 });
    expect(byChannel.social).toMatchObject({ requests: 1, convertedRequests: 0, eligibleConversionRate: 0, grossCents: 1000, netCents: -59 });
    expect(byChannel.search).toMatchObject({ requests: 1, convertedRequests: 1, netCents: 1897 });
    expect(byChannel.direct).toMatchObject({ requests: 1, eligibleRequests: 0, eligibleConversionRate: null });
    expect(byChannel.unknown).toMatchObject({ requests: 2, eligibleRequests: 2, requestsWithCheckout: 1, convertedRequests: 0, settledGifts: 0 });
    expect(byChannel.email).toMatchObject({ requests: 0, eligibleConversionRate: null, netCents: 0 });

    const sum = (key: string) => channels.reduce((total, row) => total + (row as any)[key], 0);
    expect(sum('requests')).toBe(cohort.totals.requests);
    expect(sum('convertedRequests')).toBe(cohort.totals.convertedRequests);
    expect(sum('netCents')).toBe(cohort.totals.netCents);
  });

  it('totals settlement by payment date, including gifts for requests made before the range', () => {
    const { settlement } = build();

    expect(settlement.totals).toMatchObject({
      settledGifts: 4,
      grossCents: 4300,
      refundedCents: 1500,
      fees: { actualCents: 246, estimatedCents: 0, giftsWithEstimatedFee: 0 },
      netCents: 2554,
      uniqueDonors: 3,
    });
    expect(settlement.buckets.map((bucket) => [bucket.periodStart, bucket.settledGifts, bucket.grossCents])).toEqual([
      ['2026-11-30T00:00:00.000Z', 2, 1500],
      ['2026-12-07T00:00:00.000Z', 2, 2800],
    ]);
  });

  it('returns no rates rather than zeros when nothing was eligible', () => {
    const report = buildPayItForwardReport({ range, requests: [], cohortGifts: [], sessions: [], settledGifts: [] });

    expect(report.cohort.totals).toMatchObject({
      requests: 0,
      eligibleRequests: 0,
      requestsWithCheckout: 0,
      eligibleConversionRate: null,
      checkoutCompletionRate: null,
      averageGiftCents: null,
      netPerEligibleRequestCents: null,
    });
    expect(report.cohort.buckets).toEqual([]);
    expect(report.channels).toHaveLength(8);
  });

  it('describes eligibility as eligibility, not exposure', () => {
    const { definitions } = build();
    expect(definitions.eligibleRequests).toContain('not exposure');
    expect(definitions.eligibleConversionRate).toContain('Not a prompt-to-paid rate');
    expect(definitions.channel).toContain('self-reported');
  });

  it('never returns emails, refs or session ids', () => {
    const text = JSON.stringify(build());

    for (const secret of ['example.com', 'ref_a', 'ref_old', 'cs1', 'donor-1', 'chatgpt.com/']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('resolveReportRange', () => {
  const now = new Date('2026-12-07T12:00:00Z');

  it('defaults to the last 12 weeks by week', () => {
    const resolved = resolveReportRange({}, now);
    expect(resolved).toEqual({ from: new Date('2026-09-14T12:00:00Z'), to: now, granularity: 'week' });
  });

  it('rejects bad dates, an empty or reversed range, an overlong range and an unknown granularity', () => {
    expect(() => resolveReportRange({ from: 'yesterday' }, now)).toThrow(ReportInputError);
    expect(() => resolveReportRange({ from: '2026-12-01', to: '2026-12-01' }, now)).toThrow('from must be before to');
    expect(() => resolveReportRange({ from: '2020-01-01', to: '2026-01-01' }, now)).toThrow('at most');
    expect(() => resolveReportRange({ granularity: 'year' }, now)).toThrow('granularity must be one of');
  });
});

describe('periodStart', () => {
  it('matches date_trunc: UTC day, ISO week from Monday, month', () => {
    expect(periodStart('2026-12-06T23:30:00Z', 'day')).toBe('2026-12-06T00:00:00.000Z');
    // Sunday Dec 6 belongs to the week starting Monday Nov 30.
    expect(periodStart('2026-12-06T23:30:00Z', 'week')).toBe('2026-11-30T00:00:00.000Z');
    expect(periodStart('2026-12-07T00:00:00Z', 'week')).toBe('2026-12-07T00:00:00.000Z');
    expect(periodStart('2026-12-31T23:59:59Z', 'month')).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('estimateFeeCents', () => {
  it('uses standard card pricing', () => {
    expect(estimateFeeCents(300)).toBe(39);
    expect(estimateFeeCents(2500)).toBe(103);
  });
});

describe('classifyChannel', () => {
  it.each([
    [undefined, 'unknown'],
    [{ ipNetwork: '1.2.3.0/24', userAgent: 'x' }, 'unknown'],
    [{ landingPage: '/okra', firstSeenAt: '2026-12-01T00:00:00Z' }, 'direct'],
    [{ referrer: 'https://chatgpt.com' }, 'ai'],
    [{ utmSource: 'perplexity' }, 'ai'],
    [{ utmSource: 'chatgpt.com', utmMedium: 'referral' }, 'ai'],
    [{ referrer: 'https://gemini.google.com' }, 'ai'],
    // Generic words are not AI products.
    [{ utmSource: 'chat' }, 'referral'],
    [{ utmSource: 'you' }, 'referral'],
    [{ utmSource: 'poe' }, 'referral'],
    [{ utmSource: 'meta' }, 'social'],
    [{ utmSource: 'meta', utmMedium: 'paidsocial' }, 'paid'],
    [{ utmSource: 'meta', utmMedium: 'paid_social', referrer: 'https://l.facebook.com' }, 'paid'],
    // A tagged campaign is paid even when it ran on an AI product.
    [{ referrer: 'https://claude.ai', utmMedium: 'cpc' }, 'paid'],
    [{ utmSource: 'google', utmMedium: 'cpc' }, 'paid'],
    [{ utmSource: 'x' }, 'social'],
    [{ utmSource: 'xyz' }, 'referral'],
    [{ utmSource: 'buttondown', utmMedium: 'email' }, 'email'],
    [{ utmSource: 'newsletter' }, 'email'],
    [{ referrer: 'https://l.facebook.com/l.php' }, 'social'],
    [{ referrer: 'https://t.co' }, 'social'],
    [{ utmSource: 'ig', utmMedium: 'social' }, 'social'],
    [{ referrer: 'https://www.google.co.uk/search' }, 'search'],
    [{ referrer: 'https://duckduckgo.com' }, 'search'],
    [{ referrer: 'https://gardenforum.example/thread/12' }, 'referral'],
    [{ referrer: 'https://search.example.com/okra' }, 'referral'],
  ])('%j is %s', (context, expected) => {
    expect(classifyChannel(context)).toBe(expected);
  });
});
