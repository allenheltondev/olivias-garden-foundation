import { extractAuthContext, requireAdmin } from './auth.mjs';
import { query } from './db.mjs';

export class LedgerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function date(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new LedgerError('Enter a valid calendar date.');
  }
  return value;
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    throw new LedgerError('Invalid entry ID.');
  }
}

export async function saveEntry(event, payload, run = query) {
  const auth = extractAuthContext(event);
  requireAdmin(auth);
  const { id, kind, description, amountCents, receipt, entryDate } = payload ?? {};
  checkId(id);
  if (payload.action === 'void') {
    const result = await run(`
      insert into finance_entry_voids (entry_id, voided_by)
      select id, $2 from finance_entries where id=$1
      on conflict (entry_id) do nothing returning entry_id`, [id, auth.userId]);
    if (!result.rows.length) {
      const existing = await run('select entry_id from finance_entry_voids where entry_id=$1', [id]);
      if (!existing.rows.length) throw new LedgerError('Entry not found.', 404);
    }
    return { id, voided: true };
  }
  if (payload.action !== undefined) throw new LedgerError('Unknown entry action.');
  date(entryDate);
  if (!['expense', 'income'].includes(kind) || typeof description !== 'string'
    || !description.trim() || description.length > 200 || description.includes('\0')) {
    throw new LedgerError('Choose income or expense and enter a description up to 200 characters.');
  }
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > 2147483647) {
    throw new LedgerError('Enter a positive amount up to $21,474,836.47.');
  }
  let image = null;
  if (receipt != null) {
    if (kind !== 'expense' || typeof receipt !== 'string' || receipt.length > 2796204) {
      throw new LedgerError('Only expenses can include a JPEG receipt up to 2 MB.');
    }
    image = Buffer.from(receipt, 'base64');
    if (image.length > 2097152 || image.toString('base64') !== receipt
      || image.subarray(0, 3).toString('hex') !== 'ffd8ff' || image.subarray(-2).toString('hex') !== 'ffd9') {
      throw new LedgerError('Invalid JPEG receipt.');
    }
  }
  const values = [id, kind, entryDate, description.trim(), amountCents, image, auth.userId];
  const result = await run(`
    insert into finance_entries (id, kind, entry_date, description, amount_cents, receipt, created_by)
    values ($1,$2,$3,$4,$5,$6,$7) on conflict (id) do nothing returning id`, values);
  if (!result.rows.length) {
    const replay = await run(`
      select id from finance_entries where id=$1 and kind=$2 and entry_date=$3
      and description=$4 and amount_cents=$5 and receipt is not distinct from $6 and created_by=$7`, values);
    if (!replay.rows.length) throw new LedgerError('Entry ID already used. Refresh to review saved entries.', 409);
  }
  return { id };
}

export async function readEntries(event, run = query) {
  requireAdmin(extractAuthContext(event));
  const { from, to, receiptId } = event.queryStringParameters ?? {};
  if (receiptId !== undefined) {
    checkId(receiptId);
    const { rows } = await run('select receipt from finance_entries where id=$1', [receiptId]);
    if (!rows[0]?.receipt) throw new LedgerError('Receipt not found.', 404);
    return { receipt: rows[0].receipt.toString('base64') };
  }
  if (date(from) > date(to)) throw new LedgerError('Invalid date range.');
  const { rows } = await run(`
    select id, kind, to_char(entry_date,'YYYY-MM-DD') as "entryDate", description,
      amount_cents as "amountCents", receipt is not null as "hasReceipt",
      v.voided_at as "voidedAt", v.voided_by as "voidedBy"
    from finance_entries left join finance_entry_voids v on v.entry_id=id
    where entry_date between $1 and $2
    order by entry_date desc, created_at desc`, [from, to]);
  return { entries: rows };
}
