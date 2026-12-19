import { PDFDocument } from 'pdf-lib';
import { extractAuthContext, requireAdmin } from './auth.mjs';
import { query } from './db.mjs';

export class LedgerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function date(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new LedgerError('Enter a valid calendar date.');
  }
  return value;
}

export function checkId(id) {
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    throw new LedgerError('Invalid entry ID.');
  }
}

// Identify the stored bytes rather than trusting a filename or supplied MIME type.
function receiptType(bytes) {
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff' && bytes.subarray(-2).toString('hex') === 'ffd9') return 'image/jpeg';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    && bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082') return 'image/png';
  if (bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'RIFF'
    && bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString('latin1', 8, 16).startsWith('WEBPVP8')) return 'image/webp';
  if (/^%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 8))
    && /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))) return 'application/pdf';
  throw new LedgerError('Choose a valid PDF, JPEG, PNG or WebP receipt.');
}

async function decodeReceipt(value) {
  if (typeof value !== 'string' || value.length > 2796204) throw new LedgerError('Expected a base64 receipt up to 2 MiB.');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > 2097152 || bytes.toString('base64') !== value) throw new LedgerError('Invalid or oversized receipt.');
  if (receiptType(bytes) === 'application/pdf') {
    try {
      const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
      if (pdf.getPages().length > 0) return bytes;
    } catch {
      // Keep parser errors and document contents out of logs and responses.
    }
    throw new LedgerError('Choose a readable, unencrypted PDF with at least one page.');
  }
  // Force a complete decode before the single immutable receipt slot is used.
  // Include every frame in the pixel budget and keep the original bytes for replays.
  const { default: sharp } = await import('sharp');
  try {
    await sharp(bytes, { limitInputPixels: 16_000_000, animated: true, failOn: 'warning' })
      .raw().toBuffer();
  } catch {
    throw new LedgerError('Choose a readable JPEG, PNG or WebP receipt up to 16 megapixels.');
  }
  return bytes;
}

async function attachReceipt(id, receipt, userId, run) {
  const bytes = await decodeReceipt(receipt);
  const inserted = await run(`
    insert into finance_entry_receipts (entry_id, receipt, attached_by)
    select id, $2, $3 from finance_entries e
    where id=$1 and kind='expense' and receipt is null
      and not exists (select 1 from finance_entry_voids where entry_id=e.id)
    on conflict (entry_id) do nothing returning entry_id`, [id, bytes, userId]);
  if (!inserted.rows.length) {
    const existing = await run(`
      select coalesce(e.receipt, r.receipt) = $2 as matches
      from finance_entries e left join finance_entry_receipts r on r.entry_id=e.id
      where e.id=$1 and e.kind='expense'`, [id, bytes]);
    if (!existing.rows.length) throw new LedgerError('Expense not found.', 404);
    if (!existing.rows[0].matches) throw new LedgerError('Expense is voided or already has a different receipt.', 409);
  }
  return { id, hasReceipt: true };
}

export async function saveEntry(event, payload, run = query) {
  const auth = extractAuthContext(event);
  requireAdmin(auth);
  const { id, kind, description, amountCents, receipt, entryDate } = payload ?? {};
  checkId(id);
  if (payload.action === 'attach_receipt') return attachReceipt(id, receipt, auth.userId, run);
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
  if (receipt != null && kind !== 'expense') throw new LedgerError('Only expenses can include a receipt.');
  const file = receipt == null ? null : await decodeReceipt(receipt);
  const values = [id, kind, entryDate, description.trim(), amountCents, file, auth.userId];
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
    const { rows } = await run(`
      select coalesce(e.receipt, r.receipt) as receipt
      from finance_entries e left join finance_entry_receipts r on r.entry_id=e.id
      where e.id=$1 and e.kind='expense'`, [receiptId]);
    if (!rows[0]?.receipt) throw new LedgerError('Receipt not found.', 404);
    return { receipt: rows[0].receipt.toString('base64'), mimeType: receiptType(rows[0].receipt) };
  }
  if (date(from) > date(to)) throw new LedgerError('Invalid date range.');
  const { rows } = await run(`
    select id, kind, to_char(entry_date,'YYYY-MM-DD') as "entryDate", description,
      amount_cents as "amountCents", (e.receipt is not null or r.entry_id is not null) as "hasReceipt",
      v.voided_at as "voidedAt", v.voided_by as "voidedBy"
    from finance_entries e left join finance_entry_voids v on v.entry_id=e.id
    left join finance_entry_receipts r on r.entry_id=e.id
    where entry_date between $1 and $2
    order by entry_date desc, created_at desc`, [from, to]);
  return { entries: rows };
}
