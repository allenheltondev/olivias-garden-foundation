import { z } from 'zod';
import { DESTRUCTIVE, READ, WRITE, ToolError, guarded } from '../shared.mjs';

const path = '/admin/finance/entries';
const day = z.iso.date().regex(/^[1-9]/).describe('Accounting date (YYYY-MM-DD).');
const id = z.guid().describe('Expense UUID from list_expenses.');
const receipt = z.string().max(2796204).describe('Raw base64 PDF, JPEG, PNG or WebP, at most 2 MiB decoded. Omit the data URL prefix.');

export function registerExpenseTools(r, { backends, logger }) {
  const admin = { backends, services: ['admin'] };
  const request = (options) => backends.request('admin', { path, ...options });

  // This API also serves manual income. Only expose expenses to this scope.
  async function expenses(from, to) {
    if (from > to) throw new ToolError('from must be on or before to.');
    const { entries } = await request({ query: { from, to } });
    return entries.filter(entry => entry.kind === 'expense');
  }

  async function readReceipt(receiptId) {
    const result = await request({ query: { receiptId } });
    if (!result.receipt) throw new ToolError('Receipt not found.');
    return { id: receiptId, data: result.receipt, mimeType: result.mimeType ?? 'image/jpeg' };
  }

  r.register('list_expenses', {
    title: 'List expenses',
    description: 'Expenses in an inclusive date range, newest first. Total in USD cents excludes voids. Use all to reconcile corrections. Receipts are fetched separately.',
    inputSchema: z.strictObject({
      from: day, to: day,
      status: z.enum(['active', 'voided', 'all']).default('active')
    }),
    annotations: READ
  }, guarded(async ({ from, to, status }) => {
    const rows = await expenses(from, to);
    const entries = rows.filter(row => status === 'all' || (status === 'voided') === Boolean(row.voidedAt));
    const totalCents = entries.reduce((sum, row) => sum + (row.voidedAt ? 0 : row.amountCents), 0);
    return { entries, totalCents };
  }, logger), admin);

  r.register('get_expense_receipt', {
    title: 'View an expense receipt',
    description: 'Return the PDF or image for an expense with hasReceipt, including a voided expense.',
    inputSchema: z.strictObject({ id }),
    annotations: READ
  }, guarded(({ id }) => readReceipt(id), logger, ({ id, data, mimeType }) => ({
    content: [mimeType === 'application/pdf'
      ? { type: 'resource', resource: { uri: `urn:uuid:${id}`, mimeType, blob: data } }
      : { type: 'image', mimeType, data }]
  })), admin);

  r.register('attach_expense_receipt', {
    title: 'Attach a receipt to an existing expense',
    description: 'Add a PDF or image to an active expense without a receipt. Retry with the same file and ID. Cannot replace an existing file.',
    inputSchema: z.strictObject({ id, receipt }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(({ id, receipt }) => request({
    method: 'PUT', body: { id, action: 'attach_receipt', receipt }
  }), logger), admin);

  r.register('record_expense', {
    title: 'Record an expense',
    description: 'Create an immutable USD expense. Generate a fresh UUID for each purchase. Retry with the same UUID and identical details. For corrections, confirm the original was voided and use a new UUID.',
    inputSchema: z.strictObject({
      id: z.guid().describe('Fresh UUID per expense. Reuse only for retries.'),
      entry_date: day,
      description: z.string().trim().min(1).max(200).refine(value => !value.includes('\0')),
      amount_cents: z.number().int().positive().max(2147483647),
      receipt: receipt.optional(),
      receipt_from_id: id.optional().describe('Copy the receipt from a previous expense when entering a correction.')
    }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(async ({ id, entry_date, amount_cents, description, receipt, receipt_from_id }) => {
    if (receipt !== undefined && receipt_from_id) throw new ToolError('Choose one receipt source.');
    return request({
      method: 'PUT',
      body: {
        id, kind: 'expense', entryDate: entry_date, description, amountCents: amount_cents,
        receipt: receipt_from_id ? (await readReceipt(receipt_from_id)).data : receipt
      }
    });
  }, logger), admin);

  r.register('void_expense', {
    title: 'Void an expense',
    description: 'Permanently void a confirmed expense by ID and original accounting date. History and receipt remain available. Corrections require a separate record_expense call.',
    inputSchema: z.strictObject({ id, entry_date: day }),
    annotations: DESTRUCTIVE
  }, guarded(async ({ id, entry_date }) => {
    // IDs and kinds are immutable. The ledger void endpoint accepts either kind.
    const rows = await expenses(entry_date, entry_date);
    const entry = rows.find(row => row.id === id.toLowerCase());
    if (!entry) throw new ToolError('No matching expense on that date. Check list_expenses before voiding.');
    if (entry.voidedAt) return { id: entry.id, voided: true };
    return request({ method: 'PUT', body: { id: entry.id, action: 'void' } });
  }, logger), admin);
}
