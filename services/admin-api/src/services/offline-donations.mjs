import { extractAuthContext, requireAdmin } from './auth.mjs';
import { query } from './db.mjs';
import { email, text } from './in-kind.mjs';
import { LedgerError, checkId, date } from './ledger.mjs';
import { chicagoToday } from './partner-input.mjs';

// Cash and checks received by hand or in the mail. Card donations arrive through
// Stripe and are never recorded here, so the revenue report can add the two.
// Immutable like in-kind contributions: a correction voids and records a new ID.
export const METHODS = ['cash', 'check', 'other'];

const optional = (value, max, message) => value == null || value === '' ? null : text(value, max, message);

async function voidDonation(id, userId, run) {
  const result = await run(`
    insert into offline_donation_voids (donation_id, voided_by)
    select id, $2 from offline_donations where id=$1
    on conflict (donation_id) do nothing returning donation_id`, [id, userId]);
  if (!result.rows.length) {
    const existing = await run('select donation_id from offline_donation_voids where donation_id=$1', [id]);
    if (!existing.rows.length) throw new LedgerError('Donation not found.', 404);
  }
  return { id, voided: true };
}

async function acknowledge(id, acknowledgedOn, userId, run, now) {
  // An acknowledgment is set once, so a mistyped date could never be corrected.
  if (date(acknowledgedOn) > chicagoToday(now)) {
    throw new LedgerError('The acknowledgment date cannot be in the future.');
  }
  const result = await run(`
    insert into offline_donation_acknowledgments (donation_id, acknowledged_on, acknowledged_by)
    select id, $2, $3 from offline_donations d
    where id=$1 and received_date <= $2
      and not exists (select 1 from offline_donation_voids where donation_id=d.id)
    on conflict (donation_id) do nothing returning donation_id`, [id, acknowledgedOn, userId]);
  if (!result.rows.length) {
    const existing = await run(`
      select to_char(a.acknowledged_on,'YYYY-MM-DD') as "acknowledgedOn", v.donation_id is not null as voided,
        to_char(d.received_date,'YYYY-MM-DD') as "receivedDate"
      from offline_donations d
      left join offline_donation_acknowledgments a on a.donation_id=d.id
      left join offline_donation_voids v on v.donation_id=d.id
      where d.id=$1`, [id]);
    const row = existing.rows[0];
    if (!row) throw new LedgerError('Donation not found.', 404);
    if (row.acknowledgedOn === acknowledgedOn) return { id, acknowledgedOn };
    if (row.acknowledgedOn) throw new LedgerError(`Donation was already acknowledged on ${row.acknowledgedOn}.`, 409);
    if (row.voided) throw new LedgerError('Donation is voided.', 409);
    throw new LedgerError(`The acknowledgment date cannot be before the donation was received (${row.receivedDate}).`);
  }
  return { id, acknowledgedOn };
}

export async function saveDonation(event, payload, run = query, now = new Date()) {
  const auth = extractAuthContext(event);
  requireAdmin(auth);
  const body = payload ?? {};
  checkId(body.id);
  if (body.action === 'void') return voidDonation(body.id, auth.userId, run);
  if (body.action === 'acknowledge') return acknowledge(body.id, body.acknowledgedOn, auth.userId, run, now);
  if (body.action !== undefined) throw new LedgerError('Unknown donation action.');

  if (date(body.receivedDate) > chicagoToday(now)) throw new LedgerError('The date received cannot be in the future.');
  if (!Number.isInteger(body.amountCents) || body.amountCents < 1 || body.amountCents > 2147483647) {
    throw new LedgerError('Enter a positive amount up to $21,474,836.47.');
  }
  if (!METHODS.includes(body.method)) throw new LedgerError(`Choose a method: ${METHODS.join(', ')}.`);
  const checkNumber = optional(body.checkNumber, 50, 'Enter a check number up to 50 characters.');
  if (checkNumber && body.method !== 'check') throw new LedgerError('Only a check can have a check number.');
  const donorName = optional(body.donorName, 200, 'Enter the donor name, up to 200 characters, or leave it out if anonymous.');
  const donorEmail = email(body.donorEmail);
  if (donorEmail && !donorName) throw new LedgerError('Enter the donor name to go with the donor email.');
  const note = optional(body.note, 500, 'Enter a note up to 500 characters.');

  const values = [body.id, body.receivedDate, body.amountCents, body.method, checkNumber, donorName, donorEmail,
    note, auth.userId];
  const result = await run(`
    insert into offline_donations
      (id, received_date, amount_cents, method, check_number, donor_name, donor_email, note, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (id) do nothing returning id`, values);
  if (!result.rows.length) {
    const replay = await run(`
      select id from offline_donations where id=$1 and received_date=$2 and amount_cents=$3 and method=$4
      and check_number is not distinct from $5 and donor_name is not distinct from $6
      and donor_email is not distinct from $7 and note is not distinct from $8 and created_by=$9`, values);
    if (!replay.rows.length) throw new LedgerError('Donation ID already used. Refresh to review saved donations.', 409);
  }
  return { id: body.id };
}

/** Every donation received in the range, voided ones included; totalCents counts active ones only. */
export async function readDonations(event, run = query) {
  requireAdmin(extractAuthContext(event));
  const { from, to } = event.queryStringParameters ?? {};
  if (date(from) > date(to)) throw new LedgerError('Invalid date range.');
  const { rows } = await run(`
    select d.id, to_char(d.received_date,'YYYY-MM-DD') as "receivedDate", d.amount_cents as "amountCents",
      d.method, d.check_number as "checkNumber", d.donor_name as "donorName", d.donor_email as "donorEmail", d.note,
      to_char(a.acknowledged_on,'YYYY-MM-DD') as "acknowledgedOn",
      v.voided_at as "voidedAt", v.voided_by as "voidedBy"
    from offline_donations d
    left join offline_donation_voids v on v.donation_id=d.id
    left join offline_donation_acknowledgments a on a.donation_id=d.id
    where d.received_date between $1 and $2
    order by d.received_date desc, d.created_at desc`, [from, to]);
  return { donations: rows, totalCents: rows.reduce((sum, row) => sum + (row.voidedAt ? 0 : row.amountCents), 0) };
}
