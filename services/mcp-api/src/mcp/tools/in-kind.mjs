import { z } from 'zod';
import { DESTRUCTIVE, READ, WRITE, ToolError, guarded } from '../shared.mjs';

const path = '/admin/finance/in-kind';
const CATEGORIES = ['goods', 'services', 'facilities', 'other'];
export const day = (what) => z.iso.date().regex(/^[1-9]/).describe(`${what} (YYYY-MM-DD).`);
const id = z.guid().describe('Contribution UUID from list_in_kind_contributions.');
// Donors need a written acknowledgment for contributions of $250 or more.
export const ACKNOWLEDGMENT_THRESHOLD_CENTS = 25000;

const chicagoDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
});

/** January 1 of last year through today, in Chicago: covers last year's gifts through tax season. */
export function acknowledgmentWindow(now) {
  const to = chicagoDate.format(now);
  return { from: `${Number(to.slice(0, 4)) - 1}-01-01`, to };
}

/**
 * Active contributions of $250 or more with no acknowledgment, received since
 * January 1 of last year (so last year's gifts stay visible through tax
 * season), oldest first. Compact rows only: no valuation detail.
 */
export async function pendingAcknowledgments(backends, { preview, now = new Date() }) {
  const { from, to } = acknowledgmentWindow(now);
  const { contributions = [] } = await backends.request('admin', { path, query: { from, to } });
  const open = contributions.filter(row => !row.voidedAt && !row.acknowledgedOn);
  const owed = open
    .filter(row => row.valueCents >= ACKNOWLEDGMENT_THRESHOLD_CENTS)
    .sort((a, b) => a.receivedDate.localeCompare(b.receivedDate));
  return {
    since: from,
    owed: owed.length,
    under_threshold: open.length - owed.length,
    oldest: owed.slice(0, preview).map(({ id, receivedDate, donorName, donorEmail, category, description, valueCents }) =>
      ({ id, receivedDate, donorName, donorEmail: donorEmail ?? null, category, description, valueCents }))
  };
}

export const words = (max) => z.string().trim().min(1).max(max).refine(value => !value.includes('\0'));

export function registerInKindTools(r, { backends, logger }) {
  const admin = { backends, services: ['admin'] };
  const request = (options) => backends.request('admin', { path, ...options });

  r.register('list_in_kind_contributions', {
    title: 'List in-kind contributions',
    description: 'Donated goods, services and use of facilities received in an inclusive date range, newest first, ' +
      'at fair market value in USD cents. Totals exclude voids. Use unacknowledged_only to find donors still owed ' +
      'a written acknowledgment (required for contributions of $250 or more).',
    inputSchema: z.strictObject({
      from: day('First received date'),
      to: day('Last received date'),
      status: z.enum(['active', 'voided', 'all']).default('active'),
      unacknowledged_only: z.boolean().default(false).describe('Only active contributions with no acknowledgment yet.')
    }),
    annotations: READ
  }, guarded(async ({ from, to, status, unacknowledged_only }) => {
    if (from > to) throw new ToolError('from must be on or before to.');
    const { contributions: rows } = await request({ query: { from, to } });
    const contributions = rows.filter(row => unacknowledged_only
      ? !row.voidedAt && !row.acknowledgedOn
      : status === 'all' || (status === 'voided') === Boolean(row.voidedAt));
    const byCategory = Object.fromEntries(CATEGORIES.map(category => [category, 0]));
    let totalCents = 0;
    for (const row of contributions) {
      if (row.voidedAt) continue;
      totalCents += row.valueCents;
      byCategory[row.category] = (byCategory[row.category] ?? 0) + row.valueCents;
    }
    return { contributions, totalCents, byCategory };
  }, logger), admin);

  r.register('record_in_kind_contribution', {
    title: 'Record an in-kind contribution',
    description: 'Record donated goods, services or use of facilities at fair market value. Generate a fresh UUID ' +
      'for each contribution and retry with the same UUID and identical details. Records are immutable: to correct ' +
      'one, void it and record a new UUID. Do not record money here: use record_offline_donation for cash and checks; card donations are recorded automatically.',
    inputSchema: z.strictObject({
      id: z.guid().describe('Fresh UUID per contribution. Reuse only for retries.'),
      received_date: day('Date the contribution was received'),
      donor_name: words(200).describe('Person or organization that gave it.'),
      donor_email: z.email().max(254).optional().describe('For sending the acknowledgment.'),
      category: z.enum(CATEGORIES).describe('goods (items), services (donated professional work), facilities (use of space or equipment), or other.'),
      description: words(500).describe('What was given, with quantities.'),
      value_cents: z.number().int().positive().max(2147483647).describe('Fair market value in USD cents.'),
      valuation_basis: words(500).describe('How the value was determined, e.g. donor invoice, retail price, comparable rate.')
    }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(({ id, received_date, donor_name, donor_email, category, description, value_cents, valuation_basis }) => request({
    method: 'PUT',
    body: {
      id, receivedDate: received_date, donorName: donor_name, donorEmail: donor_email ?? null, category,
      description, valueCents: value_cents, valuationBasis: valuation_basis
    }
  }), logger), admin);

  r.register('acknowledge_in_kind_contribution', {
    title: 'Mark an in-kind contribution acknowledged',
    description: 'Record the date the donor was sent a written acknowledgment: today or earlier, not before the ' +
      'contribution was received. Set once per active contribution and cannot be changed, so confirm the date first; ' +
      'repeating the same date is safe.',
    inputSchema: z.strictObject({ id, acknowledged_on: day('Date the acknowledgment was sent') }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(({ id, acknowledged_on }) => request({
    method: 'PUT', body: { id, action: 'acknowledge', acknowledgedOn: acknowledged_on }
  }), logger), admin);

  r.register('void_in_kind_contribution', {
    title: 'Void an in-kind contribution',
    description: 'Permanently void a confirmed contribution by ID. It stays in history but leaves the totals. ' +
      'Corrections need a separate record_in_kind_contribution call with a new UUID.',
    inputSchema: z.strictObject({ id }),
    annotations: DESTRUCTIVE
  }, guarded(({ id }) => request({ method: 'PUT', body: { id, action: 'void' } }), logger), admin);
}
