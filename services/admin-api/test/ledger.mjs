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
