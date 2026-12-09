/**
 * Pay-it-forward report (#454): how often a seed request's optional gift ask
 * turns into money, for the admin app and the operator MCP server.
 *
 * Seed requests live in DynamoDB (this service); gifts, the checkout
 * sessions started for them and Stripe fees live in the shared Postgres
 * database, written by web-api. They are joined on the signed ref okra-api
 * issued with the request (donation-ref.mjs), which web-api checked before it
 * created the checkout.
 *
 * Two views, so the same money is never read two ways at once:
 * - Cohort: requests created in the range, with every gift ever made for
 *   them (whenever it was paid). Answers "of the people who asked for seeds
 *   in March, how many gave?". Bucketed by when the request was made.
 * - Settlement: gifts whose money arrived in the range, whatever request
 *   they came from. Answers "how much came in during March?". Bucketed by
 *   when the gift was paid.
 *
 * Refunds come off both views at their current state: a gift refunded after
 * the range still shows as refunded. Only aggregates leave this module: no
 * emails, refs, names or addresses.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { createDbClient } from '../../scripts/db-client.mjs';
import { CHANNELS, classifyChannel } from './acquisition-channel.mjs';

export const GRANULARITIES = ['day', 'week', 'month'];
const MAX_RANGE_DAYS = 731;

/**
 * Stripe's standard US card pricing, used only for a gift whose actual fee
 * wasn't recorded. Reported separately as an estimate.
 */
export const ESTIMATED_FEE = { percent: 2.9, fixedCents: 30 };

export class ReportInputError extends Error {}
export class ReportUnavailableError extends Error {}

let dynamo;
function getDynamo() {
  if (!dynamo) {
    dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true }
    });
  }
  return dynamo;
}

function parseDate(value, name) {
  const parsed = new Date(value);
  if (typeof value !== 'string' || !value.trim() || Number.isNaN(parsed.valueOf())) {
    throw new ReportInputError(`${name} must be a date, like 2026-12-01`);
  }
  return parsed;
}

/** Validates ?from&to&granularity. `to` is exclusive; the default is the last 12 weeks, by week. */
export function resolveReportRange({ from, to, granularity } = {}, now = new Date()) {
  const end = to ? parseDate(to, 'to') : now;
  const start = from ? parseDate(from, 'from') : new Date(end.getTime() - 12 * 7 * 86_400_000);
  if (start >= end) {
    throw new ReportInputError('from must be before to');
  }
  if ((end - start) / 86_400_000 > MAX_RANGE_DAYS) {
    throw new ReportInputError(`The range can be at most ${MAX_RANGE_DAYS} days`);
  }
  const grain = granularity ?? 'week';
  if (!GRANULARITIES.includes(grain)) {
    throw new ReportInputError(`granularity must be one of: ${GRANULARITIES.join(', ')}`);
  }
  return { from: start, to: end, granularity: grain };
}

/** The UTC start of the day, ISO week (Monday) or month containing `value`, as Postgres date_trunc gives it. */
export function periodStart(value, granularity) {
  const date = new Date(value);
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  if (granularity === 'week') {
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  } else if (granularity === 'month') {
    start.setUTCDate(1);
  }
  return start.toISOString();
}

function rate(numerator, denominator) {
  return denominator > 0 ? Math.round((numerator / denominator) * 10_000) / 10_000 : null;
}

function perUnit(cents, count) {
  return count > 0 ? Math.round(cents / count) : null;
}

export function estimateFeeCents(amountCents) {
  return Math.round((amountCents * ESTIMATED_FEE.percent) / 100) + ESTIMATED_FEE.fixedCents;
}

const SETTLED = new Set(['paid', 'refunded']);

/** Money totals for a set of gifts. Only settled gifts (money arrived) carry money. */
export function moneyOf(gifts) {
  const settled = gifts.filter((gift) => SETTLED.has(gift.paymentStatus));
  let grossCents = 0;
  let refundedCents = 0;
  let actualFeeCents = 0;
  let estimatedFeeCents = 0;
  let giftsWithEstimatedFee = 0;
  for (const gift of settled) {
    grossCents += gift.amountCents;
    refundedCents += gift.refundedAmountCents;
    // Stripe keeps its fee when a payment is refunded, so a refunded gift
    // still costs its fee.
    if (gift.feeCents === null) {
      estimatedFeeCents += estimateFeeCents(gift.amountCents);
      giftsWithEstimatedFee += 1;
    } else {
      actualFeeCents += gift.feeCents;
    }
  }
  const netCents = grossCents - refundedCents - actualFeeCents - estimatedFeeCents;
  return {
    settledGifts: settled.length,
    grossCents,
    refundedCents,
    fees: { actualCents: actualFeeCents, estimatedCents: estimatedFeeCents, giftsWithEstimatedFee },
    netCents,
    averageGiftCents: perUnit(grossCents, settled.length),
    uniqueDonors: new Set(settled.map((gift) => gift.donorKey).filter(Boolean)).size
  };
}

function giftCounts(gifts) {
  const counts = { pending: 0, failed: 0, paid: 0, refunded: 0 };
  for (const gift of gifts) {
    if (gift.paymentStatus in counts) counts[gift.paymentStatus] += 1;
  }
  return counts;
}

/**
 * Cohort metrics for a set of requests.
 * @param {Array} requests { createdAt, donationRef, requesterKey, channel }
 * @param {Map<string, Array>} giftsByRef gifts for each ref
 * @param {Map<string, Set<string>>} sessionsByRef checkout session ids started for each ref
 */
function cohortMetrics(requests, giftsByRef, sessionsByRef) {
  const eligible = requests.filter((request) => request.donationRef);
  const gifts = eligible.flatMap((request) => giftsByRef.get(request.donationRef) ?? []);
  const sessionsFor = (request) => {
    const ids = new Set(sessionsByRef.get(request.donationRef) ?? []);
    // A completed session is in donation_events even if its start wasn't recorded.
    for (const gift of giftsByRef.get(request.donationRef) ?? []) {
      if (gift.checkoutSessionId) ids.add(gift.checkoutSessionId);
    }
    return ids;
  };
  const sessions = new Set(eligible.flatMap((request) => [...sessionsFor(request)]));
  // Opening checkout proves the ask was seen; it is the only exposure the
  // server can prove, so this is a lower bound on requests that saw it.
  const withCheckout = eligible.filter((request) => sessionsFor(request).size > 0);
  const completedSessions = new Set(
    gifts.filter((gift) => SETTLED.has(gift.paymentStatus) && gift.checkoutSessionId).map((gift) => gift.checkoutSessionId)
  );
  const converted = eligible.filter((request) =>
    (giftsByRef.get(request.donationRef) ?? []).some((gift) => gift.paymentStatus === 'paid'));
  const money = moneyOf(gifts);

  return {
    requests: requests.length,
    eligibleRequests: eligible.length,
    requestsWithCheckout: withCheckout.length,
    uniqueRequesters: new Set(requests.map((request) => request.requesterKey).filter(Boolean)).size,
    checkoutsStarted: sessions.size,
    checkoutsCompleted: completedSessions.size,
    checkoutCompletionRate: rate(completedSessions.size, sessions.size),
    convertedRequests: converted.length,
    eligibleConversionRate: rate(converted.length, eligible.length),
    gifts: giftCounts(gifts),
    ...money,
    netPerEligibleRequestCents: perUnit(money.netCents, eligible.length),
    netPerRequestCents: perUnit(money.netCents, requests.length)
  };
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

export const DEFINITIONS = {
  eligibleRequests: 'Seed requests the server issued a gift reference, so the optional gift could be shown. This is eligibility, not exposure: a reference also goes to clients that never show the gift, and to responses that never reached the browser. Requests from before launch, or made while the gift was unavailable, are not eligible and are left out.',
  requestsWithCheckout: 'Eligible requests that opened at least one checkout: proof the gift was seen, so a lower bound on exposure. Whether the gift was displayed is not recorded on the server; the browser reports it to analytics (pay_it_forward_prompt_viewed) where consent allows.',
  eligibleConversionRate: 'Eligible requests with at least one gift that is paid and not fully refunded, divided by eligible requests. Not a prompt-to-paid rate: unseen prompts are in the denominator.',
  checkoutCompletionRate: 'Checkout sessions whose payment arrived (paid or later refunded), divided by checkout sessions started.',
  averageGiftCents: 'Gross amount of settled gifts (paid or refunded) divided by their number.',
  netCents: 'Gross minus refunds minus Stripe fees (actual where recorded, estimated otherwise).',
  fees: `Actual fees come from Stripe's balance transaction. Gifts without one are estimated at ${ESTIMATED_FEE.percent}% + ${ESTIMATED_FEE.fixedCents}¢ and counted in estimatedCents.`,
  cohort: 'Requests created in the range, with all their gifts whenever paid, bucketed by request date.',
  settlement: 'Gifts paid in the range, whatever request they came from, bucketed by payment date.',
  channel: 'Where the request came from, read from the referrer and UTM tags the browser reported (self-reported, not verified). unknown means nothing was recorded.'
};

/**
 * Builds the report from loaded rows. Pure, for tests.
 * @param {object} input
 * @param {{from: Date, to: Date, granularity: string}} input.range
 * @param {Array} input.requests seed request items in the range
 * @param {Array} input.cohortGifts pay-it-forward gifts for those requests' refs
 * @param {Array} input.sessions started checkout sessions for those refs
 * @param {Array} input.settledGifts pay-it-forward gifts paid in the range
 */
export function buildPayItForwardReport({ range, requests, cohortGifts, sessions, settledGifts }) {
  const { granularity } = range;
  const normalizedRequests = requests.map((item) => ({
    createdAt: item.createdAt,
    donationRef: item.donationRef ?? null,
    requesterKey: typeof item.email === 'string' ? item.email.trim().toLowerCase() : null,
    channel: classifyChannel(item.submissionContext)
  }));
  const giftsByRef = groupBy(cohortGifts, (gift) => gift.seedRequestRef);
  const sessionsByRef = new Map();
  for (const session of sessions) {
    if (!sessionsByRef.has(session.seedRequestRef)) sessionsByRef.set(session.seedRequestRef, new Set());
    sessionsByRef.get(session.seedRequestRef).add(session.checkoutSessionId);
  }

  const cohortBuckets = [...groupBy(normalizedRequests, (request) => periodStart(request.createdAt, granularity))]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start, bucketRequests]) => ({ periodStart: start, ...cohortMetrics(bucketRequests, giftsByRef, sessionsByRef) }));

  const requestsByChannel = groupBy(normalizedRequests, (request) => request.channel);
  const channels = CHANNELS.map((channel) => {
    const metrics = cohortMetrics(requestsByChannel.get(channel) ?? [], giftsByRef, sessionsByRef);
    return {
      channel,
      requests: metrics.requests,
      eligibleRequests: metrics.eligibleRequests,
      requestsWithCheckout: metrics.requestsWithCheckout,
      convertedRequests: metrics.convertedRequests,
      eligibleConversionRate: metrics.eligibleConversionRate,
      settledGifts: metrics.settledGifts,
      grossCents: metrics.grossCents,
      netCents: metrics.netCents
    };
  });

  const settlementBuckets = [...groupBy(settledGifts, (gift) => periodStart(gift.paidAt, granularity))]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start, gifts]) => ({ periodStart: start, ...moneyOf(gifts) }));

  return {
    range: { from: range.from.toISOString(), to: range.to.toISOString(), granularity },
    definitions: DEFINITIONS,
    cohort: { totals: cohortMetrics(normalizedRequests, giftsByRef, sessionsByRef), buckets: cohortBuckets },
    settlement: { totals: moneyOf(settledGifts), buckets: settlementBuckets },
    channels
  };
}

function isSeedRequest(item) {
  const id = String(item?.requestId ?? '');
  return id.length > 0 && !id.startsWith('ratelimit#') && !id.startsWith('stats#') && typeof item?.createdAt === 'string';
}

async function loadRequests({ from, to }) {
  const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await getDynamo().send(new ScanCommand({
      TableName: tableName,
      FilterExpression: '#createdAt >= :from AND #createdAt < :to',
      ProjectionExpression: '#requestId, #createdAt, #donationRef, #email, #ctx',
      ExpressionAttributeNames: {
        '#requestId': 'requestId',
        '#createdAt': 'createdAt',
        '#donationRef': 'donationRef',
        '#email': 'email',
        '#ctx': 'submissionContext'
      },
      ExpressionAttributeValues: { ':from': from.toISOString(), ':to': to.toISOString() },
      ExclusiveStartKey
    }));
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items.filter(isSeedRequest);
}

export function toGift(row) {
  return {
    seedRequestRef: row.seed_request_ref,
    checkoutSessionId: row.stripe_checkout_session_id ?? null,
    paymentStatus: row.payment_status,
    amountCents: Number(row.amount_cents ?? 0),
    refundedAmountCents: Number(row.refunded_amount_cents ?? 0),
    feeCents: row.stripe_fee_cents === null || row.stripe_fee_cents === undefined ? null : Number(row.stripe_fee_cents),
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    donorKey: row.donor_key ?? null
  };
}

// Donor identity is compared as a hash computed in the database, so emails
// never reach this process.
const GIFT_COLUMNS = `
  seed_request_ref, stripe_checkout_session_id, payment_status, amount_cents,
  refunded_amount_cents, stripe_fee_cents, paid_at,
  md5(lower(coalesce(donor_email, stripe_customer_id, ''))) as donor_key
`;

async function loadDonations(client, refs, { from, to }) {
  const cohort = refs.length === 0 ? { rows: [] } : await client.query(
    `select ${GIFT_COLUMNS}
       from donation_events
      where donation_kind = 'pay_it_forward'
        and seed_request_ref = any($1::text[])`,
    [refs]
  );
  const sessions = refs.length === 0 ? { rows: [] } : await client.query(
    `select stripe_checkout_session_id, seed_request_ref
       from donation_checkout_sessions
      where donation_kind = 'pay_it_forward'
        and seed_request_ref = any($1::text[])`,
    [refs]
  );
  const settled = await client.query(
    `select ${GIFT_COLUMNS}
       from donation_events
      where donation_kind = 'pay_it_forward'
        and payment_status in ('paid', 'refunded')
        and paid_at >= $1
        and paid_at < $2`,
    [from, to]
  );
  return {
    cohortGifts: cohort.rows.map(toGift),
    sessions: sessions.rows.map((row) => ({
      checkoutSessionId: row.stripe_checkout_session_id,
      seedRequestRef: row.seed_request_ref
    })),
    settledGifts: settled.rows.map(toGift)
  };
}

/** Loads and builds the report for ?from&to&granularity. */
export async function getPayItForwardReport(params) {
  const range = resolveReportRange(params);
  const requests = await loadRequests(range);
  const refs = [...new Set(requests.map((item) => item.donationRef).filter(Boolean))];

  const client = await createDbClient();
  await client.connect();
  let donations;
  try {
    donations = await loadDonations(client, refs, range);
  } catch (error) {
    // 42P01 undefined_table, 42703 undefined_column: web-api's migrations
    // haven't reached this database yet.
    if (error?.code === '42P01' || error?.code === '42703') {
      throw new ReportUnavailableError('Pay-it-forward reporting is not available until the web-api migrations have run');
    }
    throw error;
  } finally {
    await client.end();
  }

  return buildPayItForwardReport({ range, requests, ...donations });
}
