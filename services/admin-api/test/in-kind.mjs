import assert from 'node:assert/strict';
import { readContributions, saveContribution } from '../src/services/in-kind.mjs';

const event = { requestContext: { authorizer: { userId: 'a', isAdmin: true } } };
const denied = { requestContext: { authorizer: { userId: 'b' } } };
const none = async () => ({ rows: [] });
const gift = {
  id: crypto.randomUUID(), receivedDate: '2026-04-01', donorName: ' Rio Farm Supply ', donorEmail: 'rio@example.org',
  category: 'goods', description: 'Twenty bags of compost', valueCents: 24000, valuationBasis: 'Retail price on donor invoice'
};

await assert.rejects(saveContribution(denied, gift), /Forbidden/);
await assert.rejects(readContributions(denied), /Forbidden/);
await assert.rejects(readContributions({}), /Missing userId/);
for (const change of [{ id: 'nope' }, { receivedDate: '2026-02-29' }, { donorName: ' ' }, { donorName: 'x'.repeat(201) },
  { donorEmail: 'not-an-email' }, { category: 'cash' }, { description: '' }, { description: 'a\0b' },
  { valueCents: 0 }, { valueCents: 1.5 }, { valueCents: '100' }, { valuationBasis: undefined }]) {
  await assert.rejects(saveContribution(event, { ...gift, ...change }, none), { status: 400 });
}

// Saves trimmed values as the caller; an identical retry succeeds, a different one conflicts.
let saved;
assert.deepEqual(await saveContribution(event, gift, async (sql, params) => {
  saved = params;
  return { rows: [{ id: gift.id }] };
}), { id: gift.id });
assert.deepEqual(saved, [gift.id, '2026-04-01', 'Rio Farm Supply', 'rio@example.org', 'goods',
  'Twenty bags of compost', 24000, 'Retail price on donor invoice', 'a']);
let calls = 0;
assert.deepEqual(await saveContribution(event, gift, async () => ({
  rows: ++calls === 1 ? [] : [{ id: gift.id }]
})), { id: gift.id });
assert.equal(calls, 2);
await assert.rejects(saveContribution(event, gift, none), { status: 409 });
// The email is optional.
await saveContribution(event, { ...gift, donorEmail: '' }, async (_, params) => {
  assert.equal(params[3], null);
  return { rows: [{ id: gift.id }] };
});

// Voids are recorded once, by the first admin; later voids replay.
const cancel = { id: gift.id, action: 'void' };
await assert.rejects(saveContribution(denied, cancel, none), /Forbidden/);
await assert.rejects(saveContribution(event, cancel, none), { status: 404 });
await assert.rejects(saveContribution(event, { ...cancel, action: 'erase' }, none), { status: 400 });
const audit = [];
const voidQuery = async (sql, args) => {
  if (sql.includes('insert')) {
    if (audit.length) return none();
    audit.push(args);
  }
  return { rows: [{ contribution_id: gift.id }] };
};
for (const userId of ['first', 'second']) {
  const admin = { requestContext: { authorizer: { isAdmin: true, userId } } };
  assert.deepEqual(await saveContribution(admin, cancel, voidQuery), { id: gift.id, voided: true });
}
assert.deepEqual(audit, [[gift.id, 'first']]);

// Acknowledgments are set once; the same date replays, a different date or a void conflicts.
const ack = { id: gift.id, action: 'acknowledge', acknowledgedOn: '2026-04-03' };
await assert.rejects(saveContribution(event, { ...ack, acknowledgedOn: '04/03/2026' }, none), { status: 400 });
assert.deepEqual(await saveContribution(event, ack, async (_, params) => {
  assert.deepEqual(params, [gift.id, '2026-04-03', 'a']);
  return { rows: [{ contribution_id: gift.id }] };
}), { id: gift.id, acknowledgedOn: '2026-04-03' });
const existing = row => async sql => sql.includes('insert') ? none() : { rows: row ? [row] : [] };
assert.deepEqual(await saveContribution(event, ack, existing({ acknowledgedOn: '2026-04-03', voided: false })),
  { id: gift.id, acknowledgedOn: '2026-04-03' });
await assert.rejects(saveContribution(event, ack, existing({ acknowledgedOn: '2026-04-02', voided: false })),
  { status: 409, message: /2026-04-02/ });
await assert.rejects(saveContribution(event, ack, existing({ acknowledgedOn: null, voided: true })), { status: 409 });
await assert.rejects(saveContribution(event, ack, existing(null)), { status: 404 });

// A future date (by the Chicago calendar) never reaches the database, so the gift stays pending.
// 03:00 UTC on April 4 is still April 3 in Chicago.
const lateEvening = new Date('2026-04-04T03:00:00Z');
const untouched = async () => { throw new Error('should not query'); };
await assert.rejects(saveContribution(event, { ...ack, acknowledgedOn: '2026-04-04' }, untouched, lateEvening),
  { status: 400, message: /future/ });
assert.deepEqual(await saveContribution(event, ack, async () => ({ rows: [{ contribution_id: gift.id }] }), lateEvening),
  { id: gift.id, acknowledgedOn: '2026-04-03' });
// The insert requires received_date <= the date; an earlier date is a 400 that names the received date.
await assert.rejects(saveContribution(event, ack,
  existing({ acknowledgedOn: null, voided: false, receivedDate: '2026-04-05' }), new Date('2026-05-01T12:00:00Z')),
{ status: 400, message: /before the contribution was received \(2026-04-05\)/ });

// Listing needs a valid range and passes it through.
await assert.rejects(readContributions({ ...event, queryStringParameters: { from: '2026-02-01', to: '2026-01-01' } }, none),
  { status: 400 });
await assert.rejects(readContributions({ ...event, queryStringParameters: {} }, none), { status: 400 });
const listed = await readContributions({ ...event, queryStringParameters: { from: '2026-01-01', to: '2026-12-31' } },
  async (_, params) => {
    assert.deepEqual(params, ['2026-01-01', '2026-12-31']);
    return { rows: [{ id: gift.id }] };
  });
assert.deepEqual(listed, { contributions: [{ id: gift.id }] });
console.log('in-kind tests passed');
