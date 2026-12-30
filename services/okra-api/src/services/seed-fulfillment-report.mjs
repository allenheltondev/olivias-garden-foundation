/**
 * Seed fulfillment report and budget status (#455), for the admin app, the
 * operator MCP server and the budget alerts.
 *
 * Sources: seed requests (DynamoDB, this service), the fulfillment settings
 * and their versions (seed-fulfillment-settings.mjs) and pay-it-forward gifts
 * (shared Postgres, written by web-api). Only aggregates leave this module.
 *
 * What is counted, and why nothing is counted twice:
 * - A request is in exactly one state: waitlisted, open (outstanding),
 *   handled (fulfilled) or cancelled. Its cost is an incurred expense only
 *   while it is handled, in the month of its handledAt; undoing "done"
 *   removes handledAt, so it moves back to outstanding instead of being
 *   counted in both. An open request is a committed cost, whenever it was
 *   made, so last month's unsent requests carry over into this month's
 *   commitments once and are incurred in the month they are mailed.
 * - Waitlisted requests are not committed: they are reported separately and
 *   left out of committed and projected expense until an admin releases them.
 * - Only mailed requests cost money. In-person exchanges are counted but cost
 *   nothing to fulfill.
 * - Packets handed out with no request behind them (seed-handouts.mjs) are
 *   shown beside the request figures, never in them, and cost nothing. They
 *   take no part in the budget or the projection.
 * - Incurred cost uses an actual cost recorded on the request when there is
 *   one, otherwise its estimate: the packet cost snapshotted when it was marked
 *   done, or for older requests the settings version in effect at handledAt.
 *   Outstanding and projected costs use the current packet cost: they are
 *   estimates of money not yet spent.
 * - Seed program revenue is pay-it-forward gifts plus seed program
 *   sponsorships (#456), reported together and by kind, counted once per
 *   payment (duplicate rows collapse on the payment), by the day the money
 *   arrived, net of refunds and Stripe fees at their current state. A refund
 *   comes off the month the gift was paid in, not the month it was refunded.
 *   It is attribution for reporting: neither kind is a restricted fund, and
 *   coverage is not proof the money was spent on mailing. Ordinary donations
 *   (one-time and Garden Club) are left out.
 * - The budget is a gross expense budget: it is compared with expense, never
 *   with expense net of donations. The net funding gap is reported beside it.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { createDbClient } from '../../scripts/db-client.mjs';
import { loadActiveHandouts } from './seed-handouts.mjs';
import { moneyOf, toGift, GRANULARITIES } from './pay-it-forward-report.mjs';
import {
  costPerPacketCents,
  estimateMailingCost,
  getCurrentSettings,
  getSettingsHistory,
  settingsAt
} from './seed-fulfillment-settings.mjs';
import { DAY_MS, monthPeriod, parseZonedDate, zonedMidnight, zonedParts, zonedPeriodStart } from './zoned-time.mjs';

const MAX_RANGE_DAYS = 731;

export class FulfillmentReportInputError extends Error {}

export const FORECAST_FORMULA =
  'projectedEndOfMonthCents = incurredCents + outstandingCommittedCents + projectedNewRequests × costPerPacketCents, ' +
  'where projectedNewRequests = (mailed requests made this month that are not cancelled ÷ max(elapsedDays, 1)) × remainingDays, ' +
  'elapsedDays is the fraction of the budget month (in its time zone) that has passed times its number of days, and ' +
  'remainingDays = daysInMonth − elapsedDays. While the waitlist is on, new requests join the waitlist and are not committed, ' +
  'so projectedNewRequests is 0 and the expected additions are reported as projectedWaitlistAdditions instead. ' +
  'Assumes every outstanding request is mailed this month. A projection, not a commitment.';

export const DEFINITIONS = {
  received: 'Seed requests made in the range, by the day they were made, whatever happened to them since.',
  fulfilled: 'Requests marked done (seeds sent) in the range, by the day they were marked done. A request that was undone is not counted.',
  handedOut: 'Seed packets handed out in person with no seed request, by the day they were handed out: how many hand-outs were recorded and how many packets they covered. Voided ones are left out. Not requests, so not in received or fulfilled, and they cost nothing to mail.',
  packetsDistributed: 'Packets that reached people in the range: one for each fulfilled request plus the packets handed out.',
  cancelled: 'Requests cancelled in the range.',
  enteredWaitlist: 'Requests made in the range that joined the waitlist because it was on.',
  releasedFromWaitlist: 'Waitlisted requests an admin released into the open queue in the range.',
  outstanding: 'Open requests right now, whenever they were made: committed but not yet sent. Mailed ones are the outstanding committed cost.',
  waitlisted: 'Requests on the waitlist right now. Not committed: their cost is shown separately and kept out of committed and projected expense.',
  incurred: 'Estimated cost of the mailed packets fulfilled in the range. bestKnownCents uses the actual cost recorded for a packet where there is one and the estimate otherwise; estimatedCents is the estimate for every packet; actual covers only packets with a recorded cost.',
  costEstimate: 'The packet cost is an estimate (postage plus packaging), not an accounting fact. Each fulfilled packet keeps the estimate in effect when it was marked done, so changing the cost never rewrites past months.',
  netDonations: 'Seed program revenue paid in the range (USD): pay-it-forward gifts plus seed program sponsorships, each counted once per payment, gross minus refunds minus Stripe fees (actual where recorded, estimated otherwise). netDonationsByKind splits it into payItForwardCents and sponsorshipCents, which add up to netDonationsCents. Ordinary donations (one-time and Garden Club) are not included. Refunds come off the period the gift was paid in. Attribution for reporting, not a restricted fund.',
  revenueCoverageRate: 'Net seed program revenue (pay it forward plus sponsorships) divided by best-known incurred fulfillment cost. Null when nothing was incurred. A ratio for sustainability, not proof the money was spent on mailing.',
  netFundingGapCents: 'Best-known incurred fulfillment cost minus net seed program revenue (pay it forward plus sponsorships). Negative means that revenue covered more than the cost.',
  budget: 'An optional gross monthly expense budget for mailing, on calendar months in the budget time zone. Compared with expense, not with expense net of donations. Crossing a threshold sends an alert; it never blocks requests or turns the waitlist on.',
  committedCents: 'Incurred this budget month plus the outstanding committed cost (open mailed requests at the current packet cost).',
  projection: FORECAST_FORMULA,
  buckets: 'Buckets start at local midnight in the budget time zone (weeks start Monday).'
};

let dynamo;
function getDynamo() {
  if (!dynamo) {
    dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true }
    });
  }
  return dynamo;
}

function centsOrNull(value) {
  const n = Number(value);
  return value === null || value === undefined || !Number.isSafeInteger(n) || n < 0 ? null : n;
}

/** The fields this module reads from a seed request item. */
export function normalizeRequest(item) {
  return {
    id: item.requestId,
    createdAt: item.createdAt,
    fulfillmentMethod: item.fulfillmentMethod ?? null,
    status: item.requestStatus ?? 'open',
    handledAt: item.handledAt ?? null,
    cancelledAt: item.cancelledAt ?? null,
    waitlistedAt: item.waitlistedAt ?? null,
    releasedFromWaitlistAt: item.releasedFromWaitlistAt ?? null,
    estimatedCostCents: centsOrNull(item.estimatedCostCents),
    actualCostCents: centsOrNull(item.actualCostCents),
    costSettingsVersion: item.costSettingsVersion ?? null
  };
}

function within(timestamp, from, to) {
  if (!timestamp) return false;
  const t = Date.parse(timestamp);
  return t >= from.getTime() && t < to.getTime();
}

/** A fulfilled request's cost, or null when it cost nothing to fulfill (in person). */
export function packetCost(request, versions) {
  if (request.fulfillmentMethod !== 'mail') return null;
  const estimateCents = request.estimatedCostCents
    ?? costPerPacketCents(settingsAt(versions, request.handledAt ?? request.createdAt));
  return {
    estimateCents,
    actualCents: request.actualCostCents,
    bestKnownCents: request.actualCostCents ?? estimateCents
  };
}

function costTotals(fulfilled, versions) {
  let packets = 0;
  let estimatedCents = 0;
  let bestKnownCents = 0;
  const actual = { packets: 0, cents: 0, estimatedCentsForSamePackets: 0 };
  for (const request of fulfilled) {
    const cost = packetCost(request, versions);
    if (!cost) continue;
    packets += 1;
    estimatedCents += cost.estimateCents;
    bestKnownCents += cost.bestKnownCents;
    if (cost.actualCents !== null) {
      actual.packets += 1;
      actual.cents += cost.actualCents;
      actual.estimatedCentsForSamePackets += cost.estimateCents;
    }
  }
  return { packets, estimatedCents, bestKnownCents, actual };
}

function crosses(expenseCents, budgetCents, percent) {
  return expenseCents > 0 && expenseCents * 100 >= budgetCents * percent;
}

function ratio(numerator, denominator) {
  return denominator > 0 ? Math.round((numerator / denominator) * 10_000) / 10_000 : null;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function netOf(donations) {
  return donations ? moneyOf(donations).netCents : null;
}

/** Seed program revenue split by kind; the two add up to netOf(donations). */
function netByKind(donations) {
  if (!donations) return null;
  const sponsorship = donations.filter((gift) => gift.kind === 'sponsorship');
  const payItForward = donations.filter((gift) => gift.kind !== 'sponsorship');
  return { payItForwardCents: moneyOf(payItForward).netCents, sponsorshipCents: moneyOf(sponsorship).netCents };
}

/**
 * Budget status for the budget month containing `now`. Pure, for tests and
 * the alert evaluator.
 * @param {object} input
 * @param {Array} input.requests normalized requests (all of them)
 * @param {object} input.settings current settings
 * @param {Array} input.versions every settings version
 * @param {Array|null} input.donations gifts (toGift shape) covering this month, or null if unavailable
 * @param {Date} input.now
 * @param {Map<number, object>} [input.alerts] alerts already recorded for this month, by threshold
 */
export function buildBudgetStatus({ requests, settings, versions, donations, now, alerts = new Map() }) {
  const timeZone = settings.budgetTimeZone;
  const period = monthPeriod(now, timeZone);
  const monthMs = period.end.getTime() - period.start.getTime();
  const elapsedFraction = Math.min(Math.max((now.getTime() - period.start.getTime()) / monthMs, 0), 1);
  const elapsedDays = elapsedFraction * period.totalDays;
  const remainingDays = period.totalDays - elapsedDays;
  const perPacket = costPerPacketCents(settings);

  const incurred = costTotals(
    requests.filter((r) => r.status === 'handled' && within(r.handledAt, period.start, period.end)),
    versions
  );
  const outstandingMail = requests.filter((r) => r.status === 'open' && r.fulfillmentMethod === 'mail').length;
  const waitlistedMail = requests.filter((r) => r.status === 'waitlisted' && r.fulfillmentMethod === 'mail').length;
  const outstandingCommittedCents = estimateMailingCost(outstandingMail, settings).totalCents;
  const committedCents = incurred.bestKnownCents + outstandingCommittedCents;

  const demand = requests.filter((r) =>
    r.fulfillmentMethod === 'mail' && r.status !== 'cancelled' && within(r.createdAt, period.start, period.end)).length;
  const dailyDemand = demand / Math.max(elapsedDays, 1);
  const expectedNew = dailyDemand * remainingDays;
  const projectedNewRequests = settings.waitlistEnabled ? 0 : expectedNew;
  const projectedNewCents = Math.round(projectedNewRequests * perPacket);
  const projectedEndOfMonthCents = committedCents + projectedNewCents;

  const monthDonations = donations
    ? donations.filter((gift) => within(gift.paidAt, period.start, period.end))
    : null;
  const netDonationsCents = netOf(monthDonations);

  const budgetCents = settings.monthlyBudgetCents;
  const budgetSet = budgetCents !== null && budgetCents !== undefined;
  const thresholds = budgetSet
    ? settings.alertThresholdsPercent.map((percent) => ({
        percent,
        thresholdCents: Math.ceil((budgetCents * percent) / 100),
        committedCrossed: crosses(committedCents, budgetCents, percent),
        projectedCrossed: crosses(projectedEndOfMonthCents, budgetCents, percent),
        alert: alerts.get(percent) ?? null
      }))
    : [];

  return {
    period: {
      month: period.key,
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      timeZone,
      daysInMonth: period.totalDays,
      elapsedDays: round1(elapsedDays),
      remainingDays: round1(remainingDays)
    },
    budgetSet,
    monthlyBudgetCents: budgetSet ? budgetCents : null,
    costPerPacketCents: perPacket,
    settingsVersion: settings.version,
    incurred,
    outstandingCommitted: { mailRequests: outstandingMail, estimatedCents: outstandingCommittedCents },
    waitlistedUncommitted: {
      mailRequests: waitlistedMail,
      estimatedCents: estimateMailingCost(waitlistedMail, settings).totalCents
    },
    committedCents,
    projection: {
      label: 'projection',
      formula: FORECAST_FORMULA,
      mailRequestsThisMonth: demand,
      dailyDemand: Math.round(dailyDemand * 100) / 100,
      waitlistEnabled: settings.waitlistEnabled,
      projectedNewRequests: round1(projectedNewRequests),
      projectedWaitlistAdditions: settings.waitlistEnabled ? round1(expectedNew) : 0,
      projectedNewCents,
      projectedEndOfMonthCents
    },
    remainingBudget: budgetSet
      ? {
          afterCommittedCents: budgetCents - committedCents,
          afterProjectedCents: budgetCents - projectedEndOfMonthCents
        }
      : null,
    percentOfBudget: budgetSet
      ? { committed: ratio(committedCents, budgetCents), projected: ratio(projectedEndOfMonthCents, budgetCents) }
      : null,
    netDonationsCents,
    netDonationsByKind: netByKind(monthDonations),
    netFundingGap: netDonationsCents === null
      ? null
      : {
          incurredCents: incurred.bestKnownCents - netDonationsCents,
          committedCents: committedCents - netDonationsCents,
          projectedCents: projectedEndOfMonthCents - netDonationsCents
        },
    thresholds
  };
}

/** Validates ?from&to&granularity in the budget time zone. Defaults to the current budget month, by day. */
export function resolveFulfillmentRange({ from, to, granularity } = {}, timeZone, now = new Date()) {
  const month = monthPeriod(now, timeZone);
  const start = from ? parseZonedDate(from, timeZone) : month.start;
  const end = to ? parseZonedDate(to, timeZone) : month.end;
  if (!start) throw new FulfillmentReportInputError('from must be a date, like 2026-12-01');
  if (!end) throw new FulfillmentReportInputError('to must be a date, like 2027-01-01');
  if (start >= end) throw new FulfillmentReportInputError('from must be before to');
  if ((end - start) / DAY_MS > MAX_RANGE_DAYS) {
    throw new FulfillmentReportInputError(`The range can be at most ${MAX_RANGE_DAYS} days`);
  }
  const grain = granularity ?? 'day';
  if (!GRANULARITIES.includes(grain)) {
    throw new FulfillmentReportInputError(`granularity must be one of: ${GRANULARITIES.join(', ')}`);
  }
  return { from: start, to: end, granularity: grain };
}

/** Every bucket start from `from` up to `to`, in order. */
function bucketStarts({ from, to, granularity }, timeZone) {
  const starts = new Set([zonedPeriodStart(from, granularity, timeZone)]);
  let cursor = from;
  while (cursor < to) {
    starts.add(zonedPeriodStart(cursor, granularity, timeZone));
    const p = zonedParts(cursor, timeZone);
    cursor = zonedMidnight(p.year, p.month, p.day + 1, timeZone);
  }
  return [...starts];
}

/**
 * Index of the bucket holding `timestamp`: the last bucket starting at or
 * before it, or -1 before the first. Buckets are contiguous and ascending, so
 * this matches zonedPeriodStart for any time in the range.
 */
function bucketLocator(starts) {
  const startMs = starts.map((start) => Date.parse(start));
  return (timestamp) => {
    const t = Date.parse(timestamp);
    if (!Number.isFinite(t) || t < startMs[0]) return -1;
    let low = 0;
    let high = startMs.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (startMs[mid] <= t) low = mid;
      else high = mid - 1;
    }
    return low;
  };
}

/**
 * Builds the report from loaded rows. Pure, for tests.
 * @param {object} input
 * @param {{from: Date, to: Date, granularity: string}} input.range
 * @param {Array} input.requests normalized requests (all of them)
 * @param {Array<{handedOutOn: string, packets: number}>} [input.handouts] active hand-outs (all of them)
 * @param {object} input.settings current settings
 * @param {Array} input.versions every settings version
 * @param {Array|null} input.donations gifts (toGift shape) covering the range and this month, or null
 * @param {Date} input.now
 * @param {Map<number, object>} [input.alerts]
 */
export function buildSeedFulfillmentReport({ range, requests, handouts = [], settings, versions, donations, now, alerts }) {
  const timeZone = settings.budgetTimeZone;
  const { from, to, granularity } = range;
  const received = requests.filter((r) => within(r.createdAt, from, to));
  const fulfilled = requests.filter((r) => r.status === 'handled' && within(r.handledAt, from, to));
  const cancelled = requests.filter((r) => r.status === 'cancelled' && within(r.cancelledAt, from, to));
  const enteredWaitlist = requests.filter((r) => within(r.waitlistedAt, from, to));
  const released = requests.filter((r) => within(r.releasedFromWaitlistAt, from, to));
  // A hand-out has a day, not a time: it counts from local midnight.
  const handedOut = handouts
    .map((h) => ({ packets: h.packets, at: parseZonedDate(h.handedOutOn, timeZone).toISOString() }))
    .filter((h) => within(h.at, from, to));
  const rangeDonations = donations ? donations.filter((gift) => within(gift.paidAt, from, to)) : null;

  const totalsFor = (subset) => {
    const costs = costTotals(subset.fulfilled, versions);
    const netDonationsCents = netOf(subset.donations);
    const handedOutPackets = subset.handedOut.reduce((sum, h) => sum + h.packets, 0);
    return {
      received: subset.received.length,
      receivedMail: subset.received.filter((r) => r.fulfillmentMethod === 'mail').length,
      fulfilled: subset.fulfilled.length,
      fulfilledMail: costs.packets,
      handedOut: { handouts: subset.handedOut.length, packets: handedOutPackets },
      packetsDistributed: subset.fulfilled.length + handedOutPackets,
      cancelled: subset.cancelled.length,
      enteredWaitlist: subset.enteredWaitlist.length,
      releasedFromWaitlist: subset.released.length,
      incurred: costs,
      netDonationsCents,
      netDonationsByKind: netByKind(subset.donations),
      revenueCoverageRate: netDonationsCents === null ? null : ratio(netDonationsCents, costs.bestKnownCents),
      netFundingGapCents: netDonationsCents === null ? null : costs.bestKnownCents - netDonationsCents
    };
  };

  // One pass per event type: each event goes to its bucket by binary search
  // over the bucket boundaries, which are computed once in the time zone, so
  // the work grows with events plus buckets, not events × buckets.
  const starts = bucketStarts(range, timeZone);
  const groups = starts.map(() => ({
    received: [], fulfilled: [], handedOut: [], cancelled: [], enteredWaitlist: [], released: [],
    donations: rangeDonations ? [] : null
  }));
  const locate = bucketLocator(starts);
  const group = (events, field, timestampOf) => {
    for (const event of events) {
      const index = locate(timestampOf(event));
      if (index !== -1) groups[index][field].push(event);
    }
  };
  group(received, 'received', (r) => r.createdAt);
  group(fulfilled, 'fulfilled', (r) => r.handledAt);
  group(handedOut, 'handedOut', (h) => h.at);
  group(cancelled, 'cancelled', (r) => r.cancelledAt);
  group(enteredWaitlist, 'enteredWaitlist', (r) => r.waitlistedAt);
  group(released, 'released', (r) => r.releasedFromWaitlistAt);
  if (rangeDonations) group(rangeDonations, 'donations', (gift) => gift.paidAt);
  const buckets = starts.map((periodStart, index) => ({ periodStart, ...totalsFor(groups[index]) }));

  const outstanding = requests.filter((r) => r.status === 'open');
  const waitlisted = requests.filter((r) => r.status === 'waitlisted');
  const outstandingMail = outstanding.filter((r) => r.fulfillmentMethod === 'mail').length;
  const waitlistedMail = waitlisted.filter((r) => r.fulfillmentMethod === 'mail').length;

  return {
    range: { from: from.toISOString(), to: to.toISOString(), granularity, timeZone },
    definitions: DEFINITIONS,
    costBasis: {
      basis: 'estimate',
      costPerPacketCents: costPerPacketCents(settings),
      postageCents: settings.postageCents,
      packagingCents: settings.packagingCents,
      settingsVersion: settings.version,
      effectiveFrom: settings.effectiveFrom
    },
    donationsAvailable: donations !== null,
    totals: totalsFor({ received, fulfilled, handedOut, cancelled, enteredWaitlist, released, donations: rangeDonations }),
    buckets,
    current: {
      asOf: now.toISOString(),
      outstanding: {
        requests: outstanding.length,
        mailRequests: outstandingMail,
        committedEstimatedCents: estimateMailingCost(outstandingMail, settings).totalCents
      },
      waitlisted: {
        requests: waitlisted.length,
        mailRequests: waitlistedMail,
        uncommittedEstimatedCents: estimateMailingCost(waitlistedMail, settings).totalCents
      },
      waitlistEnabled: settings.waitlistEnabled
    },
    budget: buildBudgetStatus({ requests, settings, versions, donations, now, alerts })
  };
}

function isSeedRequest(item) {
  const id = String(item?.requestId ?? '');
  return id.length > 0 && !id.includes('#') && typeof item?.createdAt === 'string';
}

/** Every seed request, with only the fields the report needs (no names, emails or addresses). */
export async function loadFulfillmentRequests() {
  const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  const fields = [
    'requestId', 'createdAt', 'fulfillmentMethod', 'requestStatus', 'handledAt', 'cancelledAt',
    'waitlistedAt', 'releasedFromWaitlistAt', 'estimatedCostCents', 'actualCostCents', 'costSettingsVersion'
  ];
  const names = Object.fromEntries(fields.map((field) => [`#${field}`, field]));
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await getDynamo().send(new ScanCommand({
      TableName: tableName,
      FilterExpression: 'attribute_exists(#createdAt)',
      ProjectionExpression: Object.keys(names).join(', '),
      ExpressionAttributeNames: names,
      ExclusiveStartKey
    }));
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items.filter(isSeedRequest).map(normalizeRequest);
}

/**
 * Settled seed program gifts (pay it forward and sponsorships) paid in
 * [from, to), one row per payment, each with its kind.
 * Returns null (logged) when the shared database or its reporting columns
 * aren't reachable, so the rest of the report still loads.
 */
export async function loadSeedDonations({ from, to }, makeDbClient = createDbClient) {
  let client;
  try {
    client = await makeDbClient({ connectionTimeoutMillis: 4_000, statement_timeout: 4_000, query_timeout: 5_000 });
    await client.connect();
    const { rows } = await client.query(
      `select distinct on (coalesce(stripe_payment_intent_id, stripe_checkout_session_id, id::text))
              donation_kind, seed_request_ref, stripe_checkout_session_id, payment_status, amount_cents,
              refunded_amount_cents, stripe_fee_cents, paid_at, null as donor_key
         from donation_events
        where donation_kind in ('pay_it_forward', 'sponsorship')
          and payment_status in ('paid', 'refunded')
          and lower(currency) = 'usd'
          and paid_at >= $1
          and paid_at < $2
        order by coalesce(stripe_payment_intent_id, stripe_checkout_session_id, id::text), received_at desc`,
      [from, to]
    );
    return rows.map((row) => ({ ...toGift(row), kind: row.donation_kind }));
  } catch (error) {
    console.warn(JSON.stringify({
      level: 'warn',
      message: 'Seed-associated donations unavailable for the fulfillment report',
      errorCode: error?.code ?? null,
      errorName: error instanceof Error ? error.name : 'UnknownError'
    }));
    return null;
  } finally {
    try {
      await client?.end?.();
    } catch {
      // Closing a failed connection is best-effort.
    }
  }
}

/**
 * Loads and builds the report for ?from&to&granularity. `loadAlerts(month, thresholds)`
 * returns the alerts recorded for the budget month, by threshold.
 */
export async function getSeedFulfillmentReport(params, {
  now = new Date(),
  loadRequests = loadFulfillmentRequests,
  loadHandouts = loadActiveHandouts,
  loadDonations = loadSeedDonations,
  loadAlerts = async () => new Map()
} = {}) {
  const settings = await getCurrentSettings();
  const range = resolveFulfillmentRange(params, settings.budgetTimeZone, now);
  const month = monthPeriod(now, settings.budgetTimeZone);
  const [versions, requests, handouts, alerts] = await Promise.all([
    getSettingsHistory(settings),
    loadRequests(),
    loadHandouts(),
    loadAlerts(month.key, settings.alertThresholdsPercent)
  ]);
  const donationWindow = {
    from: new Date(Math.min(range.from.getTime(), month.start.getTime())),
    to: new Date(Math.max(range.to.getTime(), month.end.getTime()))
  };
  const donations = await loadDonations(donationWindow);
  return buildSeedFulfillmentReport({ range, requests, handouts, settings, versions, donations, now, alerts });
}
