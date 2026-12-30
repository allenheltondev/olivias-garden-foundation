import { extractAuthContext, requireAdmin } from './auth.mjs';
import { query } from './db.mjs';
import { LedgerError, checkId, date } from './ledger.mjs';

// Donated goods, services and use of facilities, recorded at fair market value.
// A contribution is immutable once saved: retries with the same ID and details
// succeed, a correction voids the original and records a new ID.
export const CATEGORIES = ['goods', 'services', 'facilities', 'other'];

export function text(value, max, message) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new LedgerError(message);
  }
  return value.trim();
}

export function email(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    throw new LedgerError('Enter a valid donor email or leave it blank.');
  }
  return value.trim();
}

async function voidContribution(id, userId, run) {
  const result = await run(`
    insert into in_kind_contribution_voids (contribution_id, voided_by)
    select id, $2 from in_kind_contributions where id=$1
    on conflict (contribution_id) do nothing returning contribution_id`, [id, userId]);
  if (!result.rows.length) {
    const existing = await run('select contribution_id from in_kind_contribution_voids where contribution_id=$1', [id]);
    if (!existing.rows.length) throw new LedgerError('Contribution not found.', 404);
  }
  return { id, voided: true };
}

// The foundation keeps its books on Chicago calendar days (as the admin app does).
const chicagoDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
});

async function acknowledge(id, acknowledgedOn, userId, run, now) {
  date(acknowledgedOn);
  // An acknowledgment is set once, so a mistyped date could never be corrected.
  if (acknowledgedOn > chicagoDay.format(now)) {
    throw new LedgerError('The acknowledgment date cannot be in the future.');
  }
  const result = await run(`
    insert into in_kind_contribution_acknowledgments (contribution_id, acknowledged_on, acknowledged_by)
    select id, $2, $3 from in_kind_contributions c
    where id=$1 and received_date <= $2
      and not exists (select 1 from in_kind_contribution_voids where contribution_id=c.id)
    on conflict (contribution_id) do nothing returning contribution_id`, [id, acknowledgedOn, userId]);
  if (!result.rows.length) {
    const existing = await run(`
      select to_char(a.acknowledged_on,'YYYY-MM-DD') as "acknowledgedOn", v.contribution_id is not null as voided,
        to_char(c.received_date,'YYYY-MM-DD') as "receivedDate"
      from in_kind_contributions c
      left join in_kind_contribution_acknowledgments a on a.contribution_id=c.id
      left join in_kind_contribution_voids v on v.contribution_id=c.id
      where c.id=$1`, [id]);
    const row = existing.rows[0];
    if (!row) throw new LedgerError('Contribution not found.', 404);
    if (row.acknowledgedOn === acknowledgedOn) return { id, acknowledgedOn };
    if (row.acknowledgedOn) throw new LedgerError(`Contribution was already acknowledged on ${row.acknowledgedOn}.`, 409);
    if (row.voided) throw new LedgerError('Contribution is voided.', 409);
    throw new LedgerError(`The acknowledgment date cannot be before the contribution was received (${row.receivedDate}).`);
  }
  return { id, acknowledgedOn };
}

export async function saveContribution(event, payload, run = query, now = new Date()) {
  const auth = extractAuthContext(event);
  requireAdmin(auth);
  const body = payload ?? {};
  checkId(body.id);
  if (body.action === 'void') return voidContribution(body.id, auth.userId, run);
  if (body.action === 'acknowledge') return acknowledge(body.id, body.acknowledgedOn, auth.userId, run, now);
  if (body.action !== undefined) throw new LedgerError('Unknown contribution action.');

  date(body.receivedDate);
  const donorName = text(body.donorName, 200, 'Enter the donor name, up to 200 characters.');
  const donorEmail = email(body.donorEmail);
  if (!CATEGORIES.includes(body.category)) throw new LedgerError(`Choose a category: ${CATEGORIES.join(', ')}.`);
  const description = text(body.description, 500, 'Describe what was contributed, up to 500 characters.');
  const valuationBasis = text(body.valuationBasis, 500, 'Explain how the value was determined, up to 500 characters.');
  if (!Number.isInteger(body.valueCents) || body.valueCents < 1 || body.valueCents > 2147483647) {
    throw new LedgerError('Enter a positive fair market value up to $21,474,836.47.');
  }
  const values = [body.id, body.receivedDate, donorName, donorEmail, body.category, description,
    body.valueCents, valuationBasis, auth.userId];
  const result = await run(`
    insert into in_kind_contributions
      (id, received_date, donor_name, donor_email, category, description, value_cents, valuation_basis, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (id) do nothing returning id`, values);
  if (!result.rows.length) {
    const replay = await run(`
      select id from in_kind_contributions where id=$1 and received_date=$2 and donor_name=$3
      and donor_email is not distinct from $4 and category=$5 and description=$6
      and value_cents=$7 and valuation_basis=$8 and created_by=$9`, values);
    if (!replay.rows.length) throw new LedgerError('Contribution ID already used. Refresh to review saved contributions.', 409);
  }
  return { id: body.id };
}

export async function readContributions(event, run = query) {
  requireAdmin(extractAuthContext(event));
  const { from, to } = event.queryStringParameters ?? {};
  if (date(from) > date(to)) throw new LedgerError('Invalid date range.');
  const { rows } = await run(`
    select c.id, to_char(c.received_date,'YYYY-MM-DD') as "receivedDate", c.donor_name as "donorName",
      c.donor_email as "donorEmail", c.category, c.description, c.value_cents as "valueCents",
      c.valuation_basis as "valuationBasis",
      to_char(a.acknowledged_on,'YYYY-MM-DD') as "acknowledgedOn",
      v.voided_at as "voidedAt", v.voided_by as "voidedBy"
    from in_kind_contributions c
    left join in_kind_contribution_voids v on v.contribution_id=c.id
    left join in_kind_contribution_acknowledgments a on a.contribution_id=c.id
    where c.received_date between $1 and $2
    order by c.received_date desc, c.created_at desc`, [from, to]);
  return { contributions: rows };
}
