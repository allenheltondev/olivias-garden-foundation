import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import fixture from '../../../test/fixtures/receipt.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { readEntries, saveEntry } from '../src/services/ledger.mjs';

const event = { requestContext: { authorizer: { userId: 'a', isAdmin: true } } };
const entry = { id: crypto.randomUUID(), kind: 'expense', entryDate: '2026-04-01', amountCents: 125, description: 'Seeds' };
const denied = { requestContext: { authorizer: { userId: 'b' } } };
await assert.rejects(saveEntry(denied, entry), /Forbidden/);
await assert.rejects(readEntries(denied), /Forbidden/);
await assert.rejects(readEntries({}), /Missing userId/);
for (const change of [{ amountCents: 0 }, { amountCents: 1.5 }, { entryDate: '2026-02-29' },
  { description: ' ' }, { receipt: 'bad' }, { kind: 'income', receipt: 'bad' }]) {
  await assert.rejects(saveEntry(event, { ...entry, ...change }), { status: 400 });
}
const none = async () => ({ rows: [] });
await assert.rejects(saveEntry(event, entry, none), { status: 409 });
let calls = 0;
assert.deepEqual(await saveEntry(event, entry, async () => ({
  rows: ++calls === 1 ? [] : [{ id: entry.id }]
})), { id: entry.id });
assert.equal(calls, 2);
await assert.rejects(readEntries({ ...event, queryStringParameters: { receiptId: entry.id } }, none), { status: 404 });

const cancel = { action: 'void', id: entry.id };
await assert.rejects(saveEntry(denied, cancel, none), /Forbidden/);
await assert.rejects(saveEntry(event, cancel, none), { status: 404 });
await assert.rejects(saveEntry(event, { ...entry, action: 'erase' }, none), { status: 400 });
const audit = [];
const voidQuery = async (sql, args) => {
  if (sql.includes('insert')) {
    if (audit.length) return none();
    audit.push(args);
  }
  return { rows: [{ entry_id: entry.id }] };
};
for (const userId of ['first', 'second']) {
  const admin = { requestContext: { authorizer: { isAdmin: true, userId } } };
  assert.deepEqual(await saveEntry(admin, cancel, voidQuery), { id: entry.id, voided: true });
}
assert.deepEqual(audit, [[entry.id, 'first']]);

const pdf = Buffer.from(fixture.pdfBase64, 'base64');
const attachment = { id: entry.id, action: 'attach_receipt', receipt: pdf.toString('base64') };
await assert.rejects(saveEntry(denied, attachment), /Forbidden/);
await assert.rejects(saveEntry(event, attachment, none), { status: 404 });
for (const receipt of ['bad', Buffer.from('%PDF-1.7').toString('base64'), 'A'.repeat(2796205)]) {
  await assert.rejects(saveEntry(event, { ...attachment, receipt }, none), { status: 400 });
}
const attached = { id: entry.id, hasReceipt: true };
assert.deepEqual(await saveEntry(event, attachment, async (_, params) => {
  assert.deepEqual(params, [entry.id, pdf, 'a']);
  return { rows: [{ entry_id: entry.id }] };
}), attached);
const replay = matches => async sql => sql.includes('insert') ? none() : { rows: [{ matches }] };
assert.deepEqual(await saveEntry(event, attachment, replay(true)), attached);
await assert.rejects(saveEntry(event, attachment, replay(false)), { status: 409 });
for (const [mimeType, file] of [
  ['application/pdf', pdf],
  ['image/jpeg', Buffer.from(fixture.jpegBase64, 'base64')],
  ['image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')],
  ['image/webp', Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')]
]) {
  const receipt = file.toString('base64');
  await saveEntry(event, { ...entry, receipt }, async () => ({ rows: [{ id: entry.id }] }));
  await saveEntry(event, { ...attachment, receipt }, async () => ({ rows: [{ entry_id: entry.id }] }));
  const result = await readEntries({ ...event, queryStringParameters: { receiptId: entry.id } },
    async () => ({ rows: [{ receipt: file }] }));
  assert.deepEqual(result, { receipt, mimeType });
}

// A PDF header and trailer alone must never consume the only receipt slot.
const emptyDocument = await PDFDocument.create();
const noPages = await emptyDocument.save({ addDefaultPage: false });
// These pass the signature checks but cannot be decoded as receipts.
const brokenJpeg = Buffer.alloc(2097152);
brokenJpeg.set([255, 216, 255]);
brokenJpeg.set([255, 217], brokenJpeg.length - 2);
// Metadata alone succeeds on this PNG, but its IDAT stream is truncated.
const truncatedPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAMUlEQVR4AAAAAElFTkSuQmCC', 'base64');
assert.equal((await sharp(truncatedPng).metadata()).width, 32);
const largePng = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: 'white' } }).png().toBuffer();
assert.ok(largePng.length < 2097152);
for (const bytes of [
  Buffer.from('%PDF-1.7\n%%EOF'), Buffer.from(noPages),
  brokenJpeg, truncatedPng,
  Buffer.from('RIFF\x0c\0\0\0WEBPVP8 \0\0\0\0', 'latin1'), largePng
]) {
  for (const payload of [entry, attachment]) {
    let queries = 0;
    await assert.rejects(saveEntry(event, { ...payload, receipt: bytes.toString('base64') }, async () => {
      queries++;
      return { rows: [{ id: entry.id }] };
    }), { status: 400 });
    assert.equal(queries, 0);
  }
}
