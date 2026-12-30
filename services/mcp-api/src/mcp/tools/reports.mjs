/**
 * Report tools (area `reports`): read-only views of how the foundation is
 * doing — the dashboard numbers, the activity feed, revenue, the
 * pay-it-forward ask after a seed request, and seed fulfillment costs and
 * budget (#455).
 */

import { z } from 'zod';
import { READ, guarded } from '../shared.mjs';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}/).describe('A date, YYYY-MM-DD (or a full ISO time).');

export function registerReportTools(r, { backends, logger }) {
  r.register(
    'get_dashboard_stats',
    {
      title: 'Get dashboard stats',
      description: 'The admin dashboard numbers: users, okra photos awaiting review, open seed requests, and seed packets distributed ' +
        'all time (seedPacketsDistributed: done requests plus in-person hand-outs; seedPacketsHandedOut is the hand-out part).',
      inputSchema: z.object({}),
      annotations: READ
    },
    guarded(async () => backends.request('okra', { path: '/stats' }), logger),
    { backends, services: ['okra'] }
  );

  r.register(
    'list_activity',
    {
      title: 'List recent activity',
      description: 'The activity feed, newest first: donations, orders, sign-ups, seed requests and other events. Page with the returned cursor.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(25),
        cursor: z.string().max(2000).optional(),
        detail_type: z.string().max(200).optional().describe('Only one kind of event, by its detail type.')
      }),
      annotations: READ
    },
    guarded(async ({ limit, cursor, detail_type }) =>
      backends.request('admin', { path: '/admin/activity', query: { limit, cursor, detailType: detail_type } }), logger),
    { backends, services: ['admin'] }
  );

  r.register(
    'get_revenue',
    {
      title: 'Get revenue',
      description: 'Donation and store revenue in cents, totalled and bucketed by day, week or month. Defaults to the recent past. ' +
        'totalCents is the sum of donationOneTimeCents and donationRecurringCents (online, by card), donationOfflineCents ' +
        '(cash and checks from record_offline_donation) and merchandiseCents. Income entered by hand in the admin ledger is not included.',
      inputSchema: z.object({
        from: day.optional(),
        to: day.optional(),
        granularity: z.enum(['day', 'week', 'month']).optional()
      }),
      annotations: READ
    },
    guarded(async ({ from, to, granularity }) =>
      backends.request('admin', { path: '/admin/finance/revenue', query: { from, to, granularity } }), logger),
    { backends, services: ['admin'] }
  );

  r.register(
    'get_pay_it_forward_report',
    {
      title: 'Get pay-it-forward report',
      description: 'How the optional gift asked for after a seed request is doing: requests eligible for the gift, those that opened checkout (proof the gift was seen; whether it was displayed is not recorded server-side), conversion of eligible requests to paid gifts, checkout completion, average gift, gross and net revenue (after refunds and Stripe fees, estimated fees labelled), revenue per request, and a breakdown by self-reported acquisition channel with an unknown bucket. Cohort totals follow requests made in the range; settlement totals follow money paid in it. Aggregates only, no personal details. Defaults to the last 12 weeks by week.',
      inputSchema: z.object({
        from: day.optional(),
        to: day.optional().describe('Exclusive end of the range, YYYY-MM-DD (or a full ISO time).'),
        granularity: z.enum(['day', 'week', 'month']).optional()
      }),
      annotations: READ
    },
    guarded(async ({ from, to, granularity }) =>
      backends.request('okra', { path: '/reports/pay-it-forward', query: { from, to, granularity } }), logger),
    { backends, services: ['okra'] }
  );

  r.register(
    'get_sponsorship_report',
    {
      title: 'Get sponsorship report',
      description: 'Seed program sponsorships (#456), kept apart from request-associated (pay-it-forward) gifts and ordinary donations so nothing is counted twice: ' +
        'settled sponsorship gross, refunds, fees (actual where recorded, estimated otherwise, labelled) and net; counts by status and pending delayed gifts; ' +
        'individual vs organization; anonymous and public-recognition-consent counts; backend checkout completion (a cohort of checkouts started in the range, ' +
        'in their current state, separate from payment-date money); and estimated funded packet equivalents at ' +
        'the current shared packet cost (an estimate of mailing capacity, not people or families helped; null when no cost is set). Sponsorship is a reporting ' +
        'category, not a restricted fund. Aggregates only: no names, emails or organization names. Defaults to the last 12 weeks by week.',
      inputSchema: z.object({
        from: day.optional(),
        to: day.optional().describe('Exclusive end of the range, YYYY-MM-DD (or a full ISO time).'),
        granularity: z.enum(['day', 'week', 'month']).optional()
      }),
      annotations: READ
    },
    guarded(async ({ from, to, granularity }) =>
      backends.request('okra', { path: '/reports/sponsorships', query: { from, to, granularity } }), logger),
    { backends, services: ['okra'] }
  );

  r.register(
    'get_seed_fulfillment_report',
    {
      title: 'Get seed fulfillment report',
      description: 'Seed mailing costs and budget: requests received, fulfilled, cancelled and waitlisted in the range, by day, week or month; ' +
        'packets handed out in person with no request, kept apart from requests and cost (handedOut), and packetsDistributed, both together; ' +
        'estimated incurred fulfillment cost (actual cost where recorded, labelled), outstanding committed cost (open mailed requests) and ' +
        'waitlisted cost kept separate as uncommitted; net seed program revenue (pay-it-forward gifts plus seed program sponsorships, ' +
        'split in netDonationsByKind; ordinary donations excluded; attribution, not a restricted fund), revenue coverage and net funding gap. ' +
        'budget covers the current budget month in its time zone: the optional gross monthly budget (null when unset), committed and ' +
        'projected end-of-month expense (a labelled projection from elapsed days and this month\'s demand; formula included), ' +
        'remaining budget and each alert threshold with the basis that crossed it. Packet costs are estimates, not accounting figures. ' +
        'Plain dates are local midnight in the budget time zone. Defaults to the current budget month by day. Aggregates only.',
      inputSchema: z.object({
        from: day.optional(),
        to: day.optional().describe('Exclusive end of the range, YYYY-MM-DD (or a full ISO time).'),
        granularity: z.enum(['day', 'week', 'month']).optional()
      }),
      annotations: READ
    },
    guarded(async ({ from, to, granularity }) =>
      backends.request('okra', { path: '/reports/seed-fulfillment', query: { from, to, granularity } }), logger),
    { backends, services: ['okra'] }
  );

  r.register(
    'estimate_seed_mailing_cost',
    {
      title: 'Estimate seed mailing cost',
      description: 'What mailing a number of seed packets is estimated to cost, from the admin-set packet cost (postage plus packaging), ' +
        'in cents. Pass at to use the cost that was in effect then. An estimate, not an accounting figure; useful for sponsorship impact.',
      inputSchema: z.object({
        packets: z.number().int().min(0).max(1_000_000),
        at: day.optional().describe('Optional: use the packet cost in effect at this date or time.')
      }),
      annotations: READ
    },
    guarded(async ({ packets, at }) =>
      backends.request('okra', { path: '/reports/seed-fulfillment/estimate', query: { packets, at } }), logger),
    { backends, services: ['okra'] }
  );
}
