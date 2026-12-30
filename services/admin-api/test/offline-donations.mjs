import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { handler } from '../src/handlers/api.mjs';
import { getRevenueSummary } from '../src/services/finance.mjs';
import { readDonations, saveDonation } from '../src/services/offline-donations.mjs';

const event = { requestContext: { authorizer: { userId: 'a', isAdmin: true } } };
const denied = { requestContext: { authorizer: { userId: 'b' } } };
const none = async () => ({ rows: [] });
const untouched = async () => { throw new Error('should not query'); };
// 03:00 UTC on April 4 is still April 3 in Chicago.
const now = new Date('2026-04-04T03:00:00Z');
const gift = {
  id: crypto.randomUUID(), receivedDate: '2026-04-01', amountCents: 25000, method: 'check', checkNumber: ' 1042 ',
  donorName: ' Pat Example ', donorEmail: 'pat@example.org', note: ' Mailed in '
};
const save = (change, run = untouched) => saveDonation(event, { ...gift, ...change }, run, now);

// Admins only, checked before anything else.
await assert.rejects(saveDonation(denied, gift, untouched, now), /Forbidden/);
await assert.rejects(saveDonation(denied, { id: gift.id, action: 'void' }, untouched, now), /Forbidden/);
await assert.rejects(readDonations(denied, untouched), /Forbidden/);
await assert.rejects(readDonations({}, untouched), /Missing userId/);

for (const change of [{ id: 'nope' }, { receivedDate: '2026-02-29' }, { receivedDate: '2026-04-04' }, { amountCents: 0 },
  { amountCents: -100 }, { amountCents: 1.5 }, { amountCents: '100' }, { amountCents: 2147483648 }, { method: 'card' },
  { method: undefined }, { checkNumber: 'x'.repeat(51) }, { checkNumber: 1042 }, { method: 'cash' }, { donorName: ' ' },
  { donorName: 'x'.repeat(201) }, { donorEmail: 'nope' }, { donorName: undefined }, { note: 'a\0b' },
  { note: 'x'.repeat(501) }, { action: 'erase' }]) {
  await assert.rejects(save(change), { status: 400 }, JSON.stringify(change));
}
await assert.rejects(saveDonation(event, null, untouched), { status: 400 });

// Saves trimmed values as the caller. Only the date, amount and method are required.
const stored = rows => async (_, params) => { rows.push(params); return { rows: [{ id: gift.id }] }; };
const saved = [];
assert.deepEqual(await save({}, stored(saved)), { id: gift.id });
await save({ receivedDate: '2026-04-03', method: 'cash', checkNumber: '', donorName: null, donorEmail: undefined, note: '' }, stored(saved));
assert.deepEqual(saved, [
  [gift.id, '2026-04-01', 25000, 'check', '1042', 'Pat Example', 'pat@example.org', 'Mailed in', 'a'],
  [gift.id, '2026-04-03', 25000, 'cash', null, null, null, null, 'a']
]);
await assert.rejects(save({}, none), { status: 409 });
await assert.rejects(readDonations({ ...event, queryStringParameters: { from: '2026-02-01', to: '2026-01-01' } }, untouched), { status: 400 });
await assert.rejects(readDonations({ ...event, queryStringParameters: null }, untouched), { status: 400 });

// The routes are wired, and echo the correlation ID on a refusal. A full proxy event, as the MCP server sends.
for (const [httpMethod, caller, status] of [['PUT', event, 400], ['GET', event, 400], ['PUT', denied, 403], ['GET', denied, 403]]) {
  const path = '/admin/finance/offline-donations';
  const response = await handler({
    resource: '/{proxy+}', path, httpMethod, headers: { 'x-correlation-id': 'corr-test' }, multiValueHeaders: {},
    queryStringParameters: null, multiValueQueryStringParameters: null, pathParameters: null, stageVariables: null,
    requestContext: { ...caller.requestContext, httpMethod, path, resourcePath: '/{proxy+}', requestId: 'test', stage: 'test' },
    body: httpMethod === 'PUT' ? '{}' : null, isBase64Encoded: false
  }, {});
  assert.equal(response.statusCode, status);
  assert.equal(response.headers['x-correlation-id'], 'corr-test');
}

// Replays, voids and the revenue report live in SQL, so check them on a real Postgres
// (see partners-db.mjs, which makes a missing database fail in CI).
async function databaseTests(url) {
  const schema = `offline_donations_test_${process.pid}_${Date.now()}`;
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    await db.query(`create schema ${schema}`);
    await db.query(`set search_path to ${schema}`);
    // Only the columns the revenue report reads; other services own these tables.
    await db.query(`
      create table donation_events (paid_at timestamptz, received_at timestamptz, donation_mode text,
        payment_status text, amount_cents integer, refunded_amount_cents integer default 0);
      create table store_orders (id integer, paid_at timestamptz, status text);
      create table store_order_items (order_id integer, product_kind text, total_cents integer);`);
    for (const file of ['0039_finance_entries.sql', '0044_offline_donations.sql']) {
      await db.query(await readFile(new URL(`../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    const run = (sql, params) => db.query(sql, params);
    const put = (body, caller = event) => saveDonation(caller, body, run, now);
    const list = async (from, to) => readDonations({ ...event, queryStringParameters: { from, to } }, run);

    // A replay changes nothing; the same ID with any different detail is refused.
    assert.deepEqual(await put(gift), { id: gift.id });
    assert.deepEqual(await put(gift), { id: gift.id });
    for (const change of [{ receivedDate: '2026-04-02' }, { amountCents: 1 }, { method: 'other', checkNumber: null },
      { checkNumber: null }, { donorName: 'Sam Example' }, { donorEmail: null }, { note: null }]) {
      await assert.rejects(put({ ...gift, ...change }), { status: 409 }, JSON.stringify(change));
    }
    const cash = { id: crypto.randomUUID(), receivedDate: '2026-03-31', amountCents: 2000, method: 'cash' };
    await put(cash);
    await put(cash);

    const both = await list('2026-03-31', '2026-04-01');
    assert.deepEqual(both.donations.map(row => row.id), [gift.id, cash.id]);
    assert.equal(both.totalCents, 27000);
    assert.deepEqual(both.donations[1], { ...cash, checkNumber: null, donorName: null, donorEmail: null, note: null,
      acknowledgedOn: null, voidedAt: null, voidedBy: null });
    assert.equal((await list('2026-04-01', '2026-04-01')).totalCents, 25000);

    // Revenue: offline gifts have their own field, land on their Chicago day, and are
    // counted once in totalCents. Ledger income stays out, since the admin page adds it.
    await db.query(`
      insert into donation_events (paid_at, donation_mode, payment_status, amount_cents)
        values ('2026-04-01T12:00Z','one_time','paid',5000), ('2026-04-01T12:00Z','recurring','paid',1500);
      insert into store_orders values (1,'2026-04-01T12:00Z','paid');
      insert into store_order_items values (1,'merchandise',2500);
      insert into finance_entries (id, kind, entry_date, description, amount_cents, created_by)
        values (gen_random_uuid(),'income','2026-04-01','Plant sale',900,'a');`);
    // Central midnights, as the Finance page sends them: March 31 through April 1.
    const revenue = (from = '2026-03-31T05:00:00Z', to = '2026-04-02T05:00:00Z', granularity = 'month') =>
      getRevenueSummary({ from, to, granularity, queryFn: run });
    const stripe = { donationOneTimeCents: 5000, donationRecurringCents: 1500, merchandiseCents: 2500 };
    const report = await revenue();
    assert.deepEqual(report.totals, { totalCents: 36000, ...stripe, donationOfflineCents: 27000 });
    assert.deepEqual(report.buckets, [
      { periodStart: '2026-03-01T06:00:00.000Z', totalCents: 2000, donationOneTimeCents: 0, donationRecurringCents: 0,
        donationOfflineCents: 2000, merchandiseCents: 0 },
      { periodStart: '2026-04-01T05:00:00.000Z', totalCents: 34000, ...stripe, donationOfflineCents: 25000 }
    ]);
    assert.equal((await revenue('2026-04-01T05:00:00Z')).totals.donationOfflineCents, 25000);
    assert.equal((await revenue('2026-03-31T05:00:00Z', '2026-04-01T05:00:00Z', 'day')).totals.donationOfflineCents, 2000);

    // Acknowledged once: the same date replays; other dates, and ones before the gift, are refused.
    const ack = { id: gift.id, action: 'acknowledge', acknowledgedOn: '2026-04-02' };
    await assert.rejects(put({ ...ack, acknowledgedOn: '2026-04-04' }), { status: 400, message: /future/ });
    await assert.rejects(put({ ...ack, acknowledgedOn: '2026-03-31' }), { status: 400, message: /received \(2026-04-01\)/ });
    await assert.rejects(put({ ...ack, id: crypto.randomUUID() }), { status: 404 });
    assert.deepEqual(await put(ack), { id: gift.id, acknowledgedOn: '2026-04-02' });
    assert.deepEqual(await put(ack), { id: gift.id, acknowledgedOn: '2026-04-02' });
    await assert.rejects(put({ ...ack, acknowledgedOn: '2026-04-03' }), { status: 409, message: /2026-04-02/ });

    // The first void is final and keeps the history; the gift leaves the totals.
    const cancel = { id: gift.id, action: 'void' };
    await assert.rejects(put({ ...cancel, id: crypto.randomUUID() }), { status: 404 });
    for (const userId of ['first', 'second']) {
      assert.deepEqual(await put(cancel, { requestContext: { authorizer: { isAdmin: true, userId } } }), { id: gift.id, voided: true });
    }
    const after = await list('2026-03-31', '2026-04-01');
    assert.equal(after.totalCents, 2000);
    assert.equal(after.donations[0].voidedBy, 'first');
    assert.equal(after.donations[0].acknowledgedOn, '2026-04-02');
    assert.deepEqual((await revenue()).totals, { totalCents: 11000, ...stripe, donationOfflineCents: 2000 });
    await put({ id: cash.id, action: 'void' });
    await assert.rejects(put({ ...ack, id: cash.id }), { status: 409, message: /voided/ });
  } finally {
    await db.query(`drop schema if exists ${schema} cascade`);
    await db.end();
  }
}

const url = process.env.ADMIN_TEST_DATABASE_URL;
if (url) await databaseTests(url);
console.log(`offline donation tests passed${url ? '' : ' (database part skipped: ADMIN_TEST_DATABASE_URL is not set)'}`);
