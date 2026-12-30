import { z } from 'zod';
import { DESTRUCTIVE, READ, WRITE, ToolError, guarded } from '../shared.mjs';
import { ACKNOWLEDGMENT_THRESHOLD_CENTS, acknowledgmentWindow, day, words } from './in-kind.mjs';

const path = '/admin/finance/offline-donations';
const id = z.guid().describe('Donation UUID from list_offline_donations.');

// An anonymous donor cannot be sent an acknowledgment, so none is owed.
const unacknowledged = (row) => !row.voidedAt && !row.acknowledgedOn && Boolean(row.donorName);

/** Named donors of $250 or more by cash or check with no acknowledgment, oldest first, as in pendingAcknowledgments. */
export async function pendingDonationAcknowledgments(backends, { preview, now = new Date() }) {
  const { from, to } = acknowledgmentWindow(now);
  const { donations = [] } = await backends.request('admin', { path, query: { from, to } });
  const open = donations.filter(unacknowledged);
  const owed = open
    .filter(row => row.amountCents >= ACKNOWLEDGMENT_THRESHOLD_CENTS)
    .sort((a, b) => a.receivedDate.localeCompare(b.receivedDate));
  return {
    since: from,
    owed: owed.length,
    under_threshold: open.length - owed.length,
    oldest: owed.slice(0, preview).map(({ id, receivedDate, donorName, donorEmail, method, amountCents }) =>
      ({ id, receivedDate, donorName, donorEmail: donorEmail ?? null, method, amountCents }))
  };
}

export function registerOfflineDonationTools(r, { backends, logger }) {
  const admin = { backends, services: ['admin'] };
  const request = (options) => backends.request('admin', { path, ...options });

  r.register('list_offline_donations', {
    title: 'List offline donations',
    description: 'Cash, checks and other money donations received by hand or in the mail in an inclusive date range, ' +
      'newest first, in USD cents. The total excludes voids. Card donations made online are not here: see get_revenue. ' +
      'Use unacknowledged_only to find named donors still owed a written acknowledgment (required for gifts of $250 or more).',
    inputSchema: z.strictObject({
      from: day('First received date'),
      to: day('Last received date'),
      status: z.enum(['active', 'voided', 'all']).default('active'),
      unacknowledged_only: z.boolean().default(false).describe('Only active donations from named donors with no acknowledgment yet.')
    }),
    annotations: READ
  }, guarded(async ({ from, to, status, unacknowledged_only }) => {
    if (from > to) throw new ToolError('from must be on or before to.');
    const { donations: rows } = await request({ query: { from, to } });
    const donations = rows.filter(row => unacknowledged_only
      ? unacknowledged(row)
      : status === 'all' || (status === 'voided') === Boolean(row.voidedAt));
    return { donations, totalCents: donations.reduce((sum, row) => sum + (row.voidedAt ? 0 : row.amountCents), 0) };
  }, logger), admin);

  r.register('record_offline_donation', {
    title: 'Record an offline donation',
    description: 'Record a cash, check or other money donation received by hand or in the mail. It counts as donation ' +
      'income in get_revenue. Never record a donation made online by card (already counted), and do not also enter it as ' +
      'manual income in the admin ledger, which would count it twice. Generate a fresh UUID for each donation and retry ' +
      'with the same UUID and identical details. Records are immutable: to correct one, void it and record a new UUID. ' +
      'For donated goods or services use record_in_kind_contribution.',
    inputSchema: z.strictObject({
      id: z.guid().describe('Fresh UUID per donation. Reuse only for retries.'),
      received_date: day('Date the donation was received, today or earlier'),
      amount_cents: z.number().int().positive().max(2147483647).describe('Amount in USD cents.'),
      method: z.enum(['cash', 'check', 'other']),
      check_number: words(50).optional().describe('Only with method check.'),
      donor_name: words(200).optional().describe('Person or organization that gave it. Omit if anonymous.'),
      donor_email: z.email().max(254).optional().describe('For sending the acknowledgment. Needs donor_name.'),
      note: words(500).optional()
    }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(({ id, received_date, amount_cents, method, check_number, donor_name, donor_email, note }) => request({
    method: 'PUT',
    body: {
      id, receivedDate: received_date, amountCents: amount_cents, method, checkNumber: check_number ?? null,
      donorName: donor_name ?? null, donorEmail: donor_email ?? null, note: note ?? null
    }
  }), logger), admin);

  r.register('acknowledge_offline_donation', {
    title: 'Mark an offline donation acknowledged',
    description: 'Record the date the donor was sent a written acknowledgment: today or earlier, not before the ' +
      'donation was received. Set once per active donation and cannot be changed, so confirm the date first; ' +
      'repeating the same date is safe.',
    inputSchema: z.strictObject({ id, acknowledged_on: day('Date the acknowledgment was sent') }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(({ id, acknowledged_on }) => request({
    method: 'PUT', body: { id, action: 'acknowledge', acknowledgedOn: acknowledged_on }
  }), logger), admin);

  r.register('void_offline_donation', {
    title: 'Void an offline donation',
    description: 'Permanently void a confirmed donation by ID. It stays in history but leaves the totals and revenue. ' +
      'Corrections need a separate record_offline_donation call with a new UUID.',
    inputSchema: z.strictObject({ id }),
    annotations: DESTRUCTIVE
  }, guarded(({ id }) => request({ method: 'PUT', body: { id, action: 'void' } }), logger), admin);
}
