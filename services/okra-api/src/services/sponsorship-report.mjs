/**
 * Sponsorship report (#456): what seed program sponsorships brought in, kept
 * apart from request-associated (pay-it-forward) gifts and ordinary gifts,
 * for the admin app and the operator MCP server.
 *
 * Every gift in donation_events has exactly one donation_kind, so the three
 * groups partition the money: nothing is counted twice, and `all` is their
 * sum. Settled gifts (paid, or refunded since) are the only ones that carry
 * money, bucketed by when the money arrived. Pending (delayed) gifts are
 * counted apart and add nothing until Stripe reports them paid; refunds come
 * off at their current state; fees are Stripe's actual fee where recorded and
 * an estimate (labelled) where not. The backend's settled gifts are the
 * authority: browser analytics events are a funnel hint, never a count of
 * money.
 *
 * Aggregates only: no names, emails, organization names or contact details.
 */

import { createDbClient } from '../../scripts/db-client.mjs';
import {
  ESTIMATED_FEE,
  ReportInputError,
  ReportUnavailableError,
  moneyOf,
  periodStart,
  resolveReportRange
} from './pay-it-forward-report.mjs';
import { costPerPacketCents, getCurrentSettings } from './seed-fulfillment-settings.mjs';

export const DEFINITIONS = {
  groups: 'sponsorships are seed program sponsorships; requestAssociated are pay-it-forward gifts made after a seed request; ordinary are all other donations (one-time and Garden Club). Each gift is in exactly one group, and all is their sum.',
  settled: 'Gifts whose money arrived (paid, or paid then refunded), bucketed by payment date. Pending bank debits and failed payments carry no money and are counted separately (in gifts), by the day the gift was made.',
  netCents: `Gross minus refunds minus Stripe fees (actual where recorded, otherwise estimated at ${ESTIMATED_FEE.percent}% + ${ESTIMATED_FEE.fixedCents}¢ and counted in fees.estimatedCents).`,
  estimatedFundedPackets: 'Net sponsorship revenue divided by the current estimated packet cost, rounded down. An estimate of mailing capacity at today\'s cost, not a count of packets sent, people or families helped, and not an accounting figure. Null when no packet cost is set.',
  fund: 'Sponsorship is an attribution category for reporting. It is general support for the foundation, not a restricted fund: the report does not say money was spent on the seed program.',
  funnel: 'A cohort of sponsorship checkouts started in the range (by when the checkout was created), each in its current state: completed (paid, or paid then refunded) whenever it was paid, pending, or neither (abandoned, expired or failed). It is separate from the money, which is bucketed by payment date, so a checkout started in the range and paid after it still counts as completed here, and one started before the range does not count at all. Start times come from the record made at checkout, or else Stripe\'s own session creation time recorded at settlement or expiry. settledGiftsWithoutStartRecord counts settled gifts paid in the range whose checkout has no start record; they are left out of the cohort. Page views and amount selections are browser analytics (consent-aware) and are not in this report.'
};

function giftCounts(gifts) {
  const counts = { pending: 0, failed: 0, paid: 0, refunded: 0 };
  for (const gift of gifts) {
    if (gift.paymentStatus in counts) counts[gift.paymentStatus] += 1;
  }
  return counts;
}

function pendingOf(gifts) {
  const pending = gifts.filter((gift) => gift.paymentStatus === 'pending');
  return { gifts: pending.length, amountCents: pending.reduce((sum, gift) => sum + gift.amountCents, 0) };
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

function packetsFor(netCents, perPacketCents) {
  if (!(perPacketCents > 0)) return null;
  return Math.floor(Math.max(0, netCents) / perPacketCents);
}

/**
 * Builds the report from loaded rows. Pure, for tests.
 * @param {object} input
 * @param {{from: Date, to: Date, granularity: string}} input.range
 * @param {Array} input.gifts every gift received in the range, any kind or status:
 *   { kind, sponsorType, anonymous, recognitionConsent, paymentStatus, amountCents,
 *     refundedAmountCents, feeCents, paidAt, donorKey, checkoutSessionId }
 * @param {Array} input.sessions sponsorship checkout sessions started in the range, with their current
 *   state: { checkoutSessionId, settled, pending }
 * @param {number} [input.settledGiftsWithoutStartRecord] settled sponsorship gifts paid in the range with no start record
 * @param {{costPerPacketCents: number, settingsVersion: number}} input.cost
 */
export function buildSponsorshipReport({ range, gifts, sessions, cost, settledGiftsWithoutStartRecord = 0 }) {
  const { granularity } = range;
  const perPacket = cost?.costPerPacketCents ?? 0;
  const byKind = (kind) => gifts.filter((gift) => gift.kind === kind);
  const sponsorships = byKind('sponsorship');
  const requestAssociated = byKind('pay_it_forward');
  const ordinary = gifts.filter((gift) => gift.kind !== 'sponsorship' && gift.kind !== 'pay_it_forward');

  const settled = (items) => items.filter((gift) => gift.paymentStatus === 'paid' || gift.paymentStatus === 'refunded');
  const sponsorMoney = moneyOf(sponsorships);
  const settledSponsorships = settled(sponsorships);

  const buckets = [...groupBy(settledSponsorships, (gift) => periodStart(gift.paidAt, granularity))]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start, items]) => {
      const money = moneyOf(items);
      return { periodStart: start, ...money, estimatedFundedPackets: packetsFor(money.netCents, perPacket) };
    });

  // The funnel is a cohort of checkouts started in the range, each in its
  // current state; payment dates play no part in it.
  const cohort = new Map(sessions.map((session) => [session.checkoutSessionId, session]));
  const started = cohort.size;
  const completed = [...cohort.values()].filter((session) => session.settled).length;
  const pendingCheckouts = [...cohort.values()].filter((session) => !session.settled && session.pending).length;

  const typeSplit = (type) => {
    const money = moneyOf(settledSponsorships.filter((gift) => gift.sponsorType === type));
    return { settledGifts: money.settledGifts, grossCents: money.grossCents, netCents: money.netCents };
  };

  const groups = { sponsorships, requestAssociated, ordinary };
  const totals = Object.fromEntries(Object.entries(groups).map(([name, items]) => [name, moneyOf(items)]));
  const all = moneyOf(gifts);

  return {
    range: { from: range.from.toISOString(), to: range.to.toISOString(), granularity },
    definitions: DEFINITIONS,
    sponsorships: {
      ...sponsorMoney,
      gifts: giftCounts(sponsorships),
      pending: pendingOf(sponsorships),
      estimatedFundedPackets: packetsFor(sponsorMoney.netCents, perPacket),
      impactBasis: {
        basis: 'estimate',
        costPerPacketCents: perPacket > 0 ? perPacket : null,
        settingsVersion: cost?.settingsVersion ?? null,
        note: 'Computed at the current packet cost, so it changes when the cost does.'
      },
      byType: { individual: typeSplit('individual'), organization: typeSplit('organization') },
      // How many settled sponsorships chose anonymity or agreed to public
      // recognition; counts only, never who.
      anonymousGifts: settledSponsorships.filter((gift) => gift.anonymous).length,
      recognitionConsentGifts: settledSponsorships.filter((gift) => gift.recognitionConsent).length,
      funnel: {
        basis: 'started-in-range cohort, current state',
        checkoutsStarted: started,
        checkoutsCompleted: completed,
        checkoutsPending: pendingCheckouts,
        checkoutCompletionRate: started > 0 ? Math.round((completed / started) * 10_000) / 10_000 : null,
        settledGiftsWithoutStartRecord
      },
      buckets
    },
    requestAssociated: { ...totals.requestAssociated, gifts: giftCounts(requestAssociated), pending: pendingOf(requestAssociated) },
    ordinary: { ...totals.ordinary, gifts: giftCounts(ordinary), pending: pendingOf(ordinary) },
    all: {
      settledGifts: all.settledGifts,
      grossCents: all.grossCents,
      refundedCents: all.refundedCents,
      netCents: all.netCents
    }
  };
}

const GIFT_COLUMNS = `
  donation_kind, sponsor_type, public_recognition_consent, payment_status, amount_cents,
  refunded_amount_cents, stripe_fee_cents, paid_at, stripe_checkout_session_id,
  anonymous_donation as anonymous,
  md5(lower(coalesce(donor_email, stripe_customer_id, ''))) as donor_key
`;

export function toSponsorshipGift(row) {
  return {
    kind: row.donation_kind,
    sponsorType: row.sponsor_type ?? null,
    anonymous: row.anonymous === true,
    recognitionConsent: row.public_recognition_consent === true,
    paymentStatus: row.payment_status,
    amountCents: Number(row.amount_cents ?? 0),
    refundedAmountCents: Number(row.refunded_amount_cents ?? 0),
    feeCents: row.stripe_fee_cents === null || row.stripe_fee_cents === undefined ? null : Number(row.stripe_fee_cents),
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    donorKey: row.donor_key ?? null,
    checkoutSessionId: row.stripe_checkout_session_id ?? null
  };
}

async function loadGifts(client, { from, to }) {
  // Settled gifts by when they were paid; pending and failed ones (never paid)
  // by when they were received, so they show in the range the gift was made.
  // Only settled gifts carry money; the others are counted.
  const gifts = await client.query(
    `select ${GIFT_COLUMNS}
       from donation_events
      where (
              payment_status in ('paid', 'refunded') and paid_at >= $1 and paid_at < $2
            ) or (
              payment_status in ('pending', 'failed') and received_at >= $1 and received_at < $2
            )`,
    [from, to]
  );
  // The funnel cohort: checkouts started in the range, each with its current
  // state, whenever it was paid.
  const sessions = await client.query(
    `select s.stripe_checkout_session_id,
            exists (
              select 1 from donation_events e
               where e.stripe_checkout_session_id = s.stripe_checkout_session_id
                 and e.payment_status in ('paid', 'refunded')
            ) as settled,
            exists (
              select 1 from donation_events e
               where e.stripe_checkout_session_id = s.stripe_checkout_session_id
                 and e.payment_status = 'pending'
            ) as pending
       from donation_checkout_sessions s
      where s.donation_kind = 'sponsorship'
        and s.created_at >= $1 and s.created_at < $2`,
    [from, to]
  );
  // Settled gifts whose checkout has no start record can't be placed in a
  // cohort; they are counted so the gap is visible.
  const unplaced = await client.query(
    `select count(*)::int as count
       from donation_events e
      where e.donation_kind = 'sponsorship'
        and e.payment_status in ('paid', 'refunded')
        and e.paid_at >= $1 and e.paid_at < $2
        and not exists (
          select 1 from donation_checkout_sessions s
           where s.stripe_checkout_session_id = e.stripe_checkout_session_id
        )`,
    [from, to]
  );
  return {
    gifts: gifts.rows.map(toSponsorshipGift),
    sessions: sessions.rows.map((row) => ({
      checkoutSessionId: row.stripe_checkout_session_id,
      settled: row.settled === true,
      pending: row.pending === true
    })),
    settledGiftsWithoutStartRecord: Number(unplaced.rows[0]?.count ?? 0)
  };
}

/** Loads and builds the report for ?from&to&granularity. */
export async function getSponsorshipReport(params, { loadSettings = getCurrentSettings, makeDbClient = createDbClient } = {}) {
  const range = resolveReportRange(params);
  const settings = await loadSettings();
  const client = await makeDbClient();
  await client.connect();
  let loaded;
  try {
    loaded = await loadGifts(client, range);
  } catch (error) {
    // 42P01 undefined_table, 42703 undefined_column: web-api's migrations
    // haven't reached this database yet.
    if (error?.code === '42P01' || error?.code === '42703') {
      throw new ReportUnavailableError('Sponsorship reporting is not available until the web-api migrations have run');
    }
    throw error;
  } finally {
    await client.end();
  }
  return buildSponsorshipReport({
    range,
    ...loaded,
    cost: { costPerPacketCents: costPerPacketCents(settings), settingsVersion: settings.version }
  });
}

export { ReportInputError, ReportUnavailableError };
