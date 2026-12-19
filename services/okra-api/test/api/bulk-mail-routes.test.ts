import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSeedTable } from '../helpers/fake-seed-table';

const table = vi.hoisted(() => ({ current: null as any }));
const mockQuery = vi.hoisted(() => vi.fn());

vi.mock('../../scripts/db-client.mjs', () => ({
  createDbClient: vi.fn(() => ({ connect: vi.fn(), query: mockQuery, end: vi.fn() })),
}));
vi.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: vi.fn(() => ({})) }));
vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: vi.fn(() => ({ send: (command: any) => table.current.send(command) })) },
  BatchGetCommand: vi.fn((input: any) => ({ input, _type: 'BatchGetCommand' })),
  GetCommand: vi.fn((input: any) => ({ input, _type: 'GetCommand' })),
  ScanCommand: vi.fn((input: any) => ({ input, _type: 'ScanCommand' })),
  TransactWriteCommand: vi.fn((input: any) => ({ input, _type: 'TransactWriteCommand' })),
  UpdateCommand: vi.fn((input: any) => ({ input, _type: 'UpdateCommand' })),
}));
vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: vi.fn(() => ({ send: vi.fn() })),
  PutEventsCommand: vi.fn((input: any) => ({ input })),
}));

import { checkSeedRequestAddress, evaluateAddressCheck } from '../../src/services/address-check.mjs';
import { handler } from '../../src/handlers/admin-api.mjs';
import { cancelBulkMailBatch, closeBulkMailBatch, sendBulkMailBatch } from '../../src/services/bulk-mail-batches.mjs';

function event(method: string, path: string, { query = null as Record<string, string> | null, body = undefined as unknown, sub = 'admin-sub' } = {}) {
  return {
    resource: '/{proxy+}',
    path: `/okra-admin${path}`,
    httpMethod: method,
    headers: { 'content-type': 'application/json' },
    multiValueHeaders: {},
    queryStringParameters: query,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    requestContext: {
      requestId: 'req-test',
      stage: 'api',
      identity: { sourceIp: '127.0.0.1', userAgent: 'vitest' },
      authorizer: sub ? { sub, email: 'admin@example.com' } : {},
    },
    body: body === undefined ? null : JSON.stringify(body),
    isBase64Encoded: false,
  };
}

async function call(method: string, path: string, options: Parameters<typeof event>[2] = {}) {
  const res: any = await handler(event(method, path, options) as any, {} as any);
  return { statusCode: res.statusCode, body: JSON.parse(res.body) };
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const batchA = 'aaaaaaaa-0000-4000-8000-000000000001';
const batchB = 'bbbbbbbb-0000-4000-8000-000000000002';

function seed(n: number, fields: Record<string, unknown> = {}) {
  table.current.store.set(id(n), {
    requestId: id(n),
    createdAt: `2026-12-${String(n).padStart(2, '0')}T15:00:00.000Z`,
    name: `Requester ${n}`,
    email: `r${n}@example.com`,
    fulfillmentMethod: 'mail',
    addressCheck: { status: 'verified' },
    shippingAddress: { line1: `${n} Main St`, city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
    statusVersion: 0,
    ...fields,
  });
}

const request = (n: number) => table.current.store.get(id(n));
const packetsSent = () => table.current.store.get('stats#seed-packets-sent')?.count ?? 0;

async function openBatch(batchId: string, fields: Record<string, unknown> = {}) {
  const res = await call('POST', '/requests/bulk-mail', { body: { batch_id: batchId, ...fields } });
  expect(res.statusCode).toBe(201);
  return res.body.batch;
}

beforeEach(() => {
  process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
  table.current = createFakeSeedTable();
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 1 });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('preparing a bulk mail batch', () => {
  it('opens a batch, and a retry with the same batch_id returns it unchanged', async () => {
    const batch = await openBatch(batchA, { label: 'December run', packets_prepared: 100 });
    expect(batch).toMatchObject({ id: batchA, status: 'preparing', label: 'December run', packetsPrepared: 100, envelopesPrepared: 0 });

    const retry = await call('POST', '/requests/bulk-mail', { body: { batch_id: batchA, packets_prepared: 5 } });
    expect(retry.statusCode).toBe(200);
    expect(retry.body).toMatchObject({ created: false, batch: { packetsPrepared: 100 } });
  });

  it('sets counts, adds to them, and never lets them go below zero', async () => {
    await openBatch(batchA);
    let res = await call('PATCH', `/requests/bulk-mail/${batchA}`, { body: { packets_prepared: 500 } });
    expect(res.statusCode).toBe(200);
    expect(res.body.batch).toMatchObject({ packetsPrepared: 500, envelopesPrepared: 0 });

    // Setting is idempotent; adding accumulates.
    await call('PATCH', `/requests/bulk-mail/${batchA}`, { body: { packets_prepared: 500 } });
    await call('PATCH', `/requests/bulk-mail/${batchA}`, { body: { add_envelopes: 120 } });
    res = await call('PATCH', `/requests/bulk-mail/${batchA}`, { body: { add_envelopes: 30 } });
    expect(res.body.batch).toMatchObject({ packetsPrepared: 500, envelopesPrepared: 150 });

    res = await call('PATCH', `/requests/bulk-mail/${batchA}`, { body: { add_envelopes: -151 } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_COUNT');
  });

  it('rejects bad input', async () => {
    await openBatch(batchA);
    const cases: Array<[string, string, unknown, number, string]> = [
      ['PATCH', `/requests/bulk-mail/${batchA}`, { packets_prepared: -1 }, 400, 'INVALID_BULK_MAIL_INPUT'],
      ['PATCH', `/requests/bulk-mail/${batchA}`, { packets_prepared: 2.5 }, 400, 'INVALID_BULK_MAIL_INPUT'],
      ['PATCH', `/requests/bulk-mail/${batchA}`, { packets_prepared: 1, add_packets: 1 }, 400, 'INVALID_BULK_MAIL_INPUT'],
      ['PATCH', `/requests/bulk-mail/${batchA}`, {}, 400, 'INVALID_BULK_MAIL_INPUT'],
      ['PATCH', `/requests/bulk-mail/${batchB}`, { packets_prepared: 1 }, 404, 'NOT_FOUND'],
      ['POST', '/requests/bulk-mail', { batch_id: 'not-a-uuid' }, 400, 'INVALID_BULK_MAIL_INPUT'],
      ['POST', `/requests/bulk-mail/${batchA}/close`, {}, 400, 'NOTHING_TO_CLOSE'],
      ['POST', `/requests/bulk-mail/${batchA}/close`, { count: 0 }, 400, 'INVALID_BULK_MAIL_INPUT'],
      ['POST', `/requests/bulk-mail/${batchA}/sends`, {}, 409, 'INVALID_STATE'],
      ['GET', `/requests/bulk-mail/${batchA}/addresses`, undefined, 409, 'INVALID_STATE'],
      ['GET', '/requests/bulk-mail/nope', undefined, 404, 'NOT_FOUND'],
    ];
    for (const [method, path, body, status, code] of cases) {
      const res = await call(method, path, { body });
      expect([method, path, res.statusCode, res.body.error?.code]).toEqual([method, path, status, code]);
    }
    expect((await call('GET', '/requests/bulk-mail', { query: { status: 'bogus' } })).statusCode).toBe(400);
  });

  it('lists batches, newest first, optionally by status', async () => {
    await openBatch(batchA);
    await new Promise((r) => setTimeout(r, 2));
    await openBatch(batchB);
    await call('POST', `/requests/bulk-mail/${batchA}/cancel`, { body: {} });
    const all = await call('GET', '/requests/bulk-mail');
    expect(all.body.data.map((b: any) => b.id)).toEqual([batchB, batchA]);
    const preparing = await call('GET', '/requests/bulk-mail', { query: { status: 'preparing' } });
    expect(preparing.body.data.map((b: any) => b.id)).toEqual([batchB]);
  });
});

describe('closing a batch', () => {
  beforeEach(() => {
    for (let n = 1; n <= 6; n += 1) seed(n);
    seed(7, { fulfillmentMethod: 'in_person', shippingAddress: null });
    seed(8, { requestStatus: 'waitlisted' });
    seed(9, { requestStatus: 'handled' });
  });

  it('sets aside the oldest open mailed requests, as many as envelopes, without marking them done', async () => {
    seed(2, { bulkMailBatchId: batchB }); // already in another batch
    await openBatch(batchA, { packets_prepared: 10, envelopes_prepared: 3 });

    const res = await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ complete: true, alreadyClosed: false });
    expect(res.body.batch).toMatchObject({ status: 'ready', targetCount: 3, requestCount: 3, shortfall: 0 });
    expect(res.body.batch.requestIds).toEqual([id(1), id(3), id(4)]);
    for (const n of [1, 3, 4]) {
      expect(request(n)).toMatchObject({ bulkMailBatchId: batchA });
      expect(request(n).requestStatus ?? 'open').toBe('open');
    }
    expect(packetsSent()).toBe(0);

    // Closing again returns the same list.
    const again = await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: { count: 5 } });
    expect(again.body).toMatchObject({ alreadyClosed: true, batch: { requestIds: [id(1), id(3), id(4)] } });

    // Counts are frozen once closed.
    const patch = await call('PATCH', `/requests/bulk-mail/${batchA}`, { body: { add_packets: 1 } });
    expect(patch.statusCode).toBe(409);
  });

  it('uses packets when no envelopes are recorded, or an explicit count, and reports a shortfall', async () => {
    await openBatch(batchA, { packets_prepared: 2 });
    const a = await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
    expect(a.body.batch.requestIds).toEqual([id(1), id(2)]);

    await openBatch(batchB, { packets_prepared: 1 });
    const b = await call('POST', `/requests/bulk-mail/${batchB}/close`, { body: { count: 50 } });
    expect(b.body.batch).toMatchObject({ targetCount: 50, requestCount: 4, shortfall: 46 });
    // Two batches never share a request.
    expect(b.body.batch.requestIds).toEqual([id(3), id(4), id(5), id(6)]);
  });

  it('pauses at its time budget and carries on when called again', async () => {
    await openBatch(batchA, { envelopes_prepared: 4 });
    const paused = await closeBulkMailBatch(batchA, {}, { deadline: 0 });
    expect(paused).toMatchObject({ complete: false, assigned: 0, target: 4, batch: { status: 'closing' } });

    const done = await closeBulkMailBatch(batchA, {});
    expect(done).toMatchObject({ complete: true, batch: { status: 'ready', requestIds: [id(1), id(2), id(3), id(4)] } });
  });

  it('takes only US addresses, leaving Canadian requests open to mail on their own', async () => {
    seed(1, { shippingAddress: { line1: '1 Rue Main', city: 'Ottawa', region: 'ON', postalCode: 'K1A 0B1', country: 'CA' } });
    await openBatch(batchA, { envelopes_prepared: 2 });
    const res = await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
    expect(res.body.batch.requestIds).toEqual([id(2), id(3)]);
    expect(res.body.passedOver).toEqual({ outsideUs: 1, tiers: { international: 1 }, duplicates: 0 });
    expect(request(1).bulkMailBatchId).toBeUndefined();
  });

  it('exports a mail shop list: oldest first, USPS states, split ZIPs, CRLF CSV, formulas defused', async () => {
    seed(1, { addressCheck: { status: 'verified', matchedPostalCode: '78701-1234' }, name: '=HYPERLINK("http://x")', shippingAddress: { line1: '1 Main St', line2: 'Apt 2, Rear', city: 'Austin', region: 'Texas', postalCode: '78701-1234', country: 'US' } });
    seed(2, { name: 'Ana  María de la Cruz Jr.', shippingAddress: { line1: '2 Elm St', city: 'Boston', region: 'ma', postalCode: '02108', country: 'US' }, addressCheck: { status: 'not_found' } });
    await openBatch(batchA, { label: 'December run!', envelopes_prepared: 2 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: { tiers: ['ready', 'risky'] } });

    const res = await call('GET', `/requests/bulk-mail/${batchA}/addresses`);
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.filename).toMatch(/^bulk-mail-\d{4}-\d{2}-\d{2}-december-run-2-pieces\.csv$/);
    expect(res.body.rows[1]).toMatchObject({
      sequence: 2, recordId: id(2), fullName: 'Ana María de la Cruz Jr.', firstName: 'Ana', lastName: 'Cruz Jr.',
      state: 'MA', zip5: '02108', zip4: '',
    });
    expect(res.body.issues).toEqual([{ recordId: id(2), name: 'Ana María de la Cruz Jr.', sequence: 2, issues: ['address check: not_found'] }]);
    expect(res.body.notes[0]).toMatch(/under the USPS Marketing Mail minimum of 200/);

    const lines = res.body.csv.split('\r\n');
    expect(lines[0]).toBe('Seq,Record ID,Full Name,First Name,Last Name,Address 1,Address 2,City,State,ZIP,ZIP+4');
    expect(lines[1]).toBe(`1,${id(1)},"'=HYPERLINK(""http://x"")","'=HYPERLINK(""http://x"")",,1 Main St,"Apt 2, Rear",Austin,TX,78701,1234`);
    expect(lines[2]).toBe(`2,${id(2)},Ana María de la Cruz Jr.,Ana,Cruz Jr.,2 Elm St,,Boston,MA,02108,`);
    expect(lines[3]).toBe('');
  });

  it('cancelling a ready batch frees its requests for the next one', async () => {
    await openBatch(batchA, { envelopes_prepared: 2 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
    const cancelled = await call('POST', `/requests/bulk-mail/${batchA}/cancel`, { body: { reason: 'Ran out of stamps' } });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.body).toMatchObject({ released: 2, batch: { status: 'cancelled', cancelReason: 'Ran out of stamps' } });
    expect(request(1).bulkMailBatchId).toBeUndefined();

    await openBatch(batchB, { envelopes_prepared: 2 });
    const b = await call('POST', `/requests/bulk-mail/${batchB}/close`, { body: {} });
    expect(b.body.batch.requestIds).toEqual([id(1), id(2)]);
    expect((await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} })).statusCode).toBe(409);
  });
});

describe('marking a batch sent', () => {
  beforeEach(async () => {
    for (let n = 1; n <= 4; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 3 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
  });

  it('marks every open request in the batch done, once, and skips ones cancelled since', async () => {
    await call('POST', `/requests/${id(2)}/statuses`, { body: { status: 'cancelled', review_notes: 'duplicate' } });

    const res = await call('POST', `/requests/bulk-mail/${batchA}/sends`, {
      body: { map_locations: { [id(1)]: { lat: 30.27, lng: -97.74 } } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ complete: true, remaining: 0, batch: { status: 'sent', sentCount: 2, skippedCount: 1 } });
    expect(res.body.marked.map((m: any) => m.id)).toEqual([id(1), id(3)]);
    expect(res.body.skipped).toEqual([{ id: id(2), name: 'Requester 2', reason: 'request is cancelled' }]);
    expect(request(1).requestStatus).toBe('handled');
    expect(request(3).requestStatus).toBe('handled');
    expect(request(4).requestStatus ?? 'open').toBe('open');
    expect(packetsSent()).toBe(2);
    // The pin for the one with a location went to the map store.
    expect(mockQuery.mock.calls.some(([sql, params]) => String(sql).includes('INSERT INTO seed_shipment_pins') && params[0] === id(1))).toBe(true);

    // Saying it again changes nothing.
    const again = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: {} });
    expect(again.body).toMatchObject({ complete: true, alreadySent: true, marked: [] });
    expect(packetsSent()).toBe(2);

    // A sent batch can't be cancelled.
    expect((await call('POST', `/requests/bulk-mail/${batchA}/cancel`, { body: {} })).statusCode).toBe(409);
  });

  it('can go a few at a time, and only finishes when none are left', async () => {
    const first = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: { request_ids: [id(1), id(4)] } });
    expect(first.body).toMatchObject({ complete: false, remaining: 2, batch: { status: 'sending' } });
    expect(first.body.skipped).toEqual([{ id: id(4), reason: 'not in this batch' }]);

    const paused = await sendBulkMailBatch(batchA, 'admin-sub', {}, { deadline: 0 });
    expect(paused).toMatchObject({ complete: false, remaining: 2, marked: [] });

    const rest = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: {} });
    expect(rest.body).toMatchObject({ complete: true, remaining: 0, batch: { status: 'sent', sentCount: 3 } });
    expect(packetsSent()).toBe(3);
  });

  it('a done request reopened later leaves the batch and can join the next one', async () => {
    await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: {} });
    expect(request(1).bulkMailBatchId).toBe(batchA);

    const reopened = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'open' } });
    expect(reopened.statusCode).toBe(200);
    expect(request(1).bulkMailBatchId).toBeUndefined();

    await openBatch(batchB, { envelopes_prepared: 5 });
    const b = await call('POST', `/requests/bulk-mail/${batchB}/close`, { body: {} });
    expect(b.body.batch.requestIds).toEqual([id(1), id(4)]);

    const detail = await call('GET', `/requests/bulk-mail/${batchA}`);
    expect(detail.body.counts).toMatchObject({ handled: 2, leftBatch: 1 });
  });

  it('shows the batch with its requests and where each stands', async () => {
    const res = await call('GET', `/requests/bulk-mail/${batchA}`);
    expect(res.statusCode).toBe(200);
    expect(res.body.batch).toMatchObject({ status: 'ready', requestCount: 3 });
    expect(res.body.counts).toMatchObject({ open: 3, handled: 0, leftBatch: 0 });
    expect(res.body.requests.map((r: any) => [r.id, r.bulkMailBatchId])).toEqual([[id(1), batchA], [id(2), batchA], [id(3), batchA]]);
  });
});

/** The batch's durable list and the requests' tags always agree. */
function expectMembershipConsistent(batchId: string) {
  const batch = table.current.store.get(`bulkmail#${batchId}`);
  const listed = [...(batch.requestIds ?? [])].sort();
  const tagged = [...table.current.store.values()]
    .filter((item: any) => item.createdAt && item.bulkMailBatchId === batchId)
    .map((item: any) => item.requestId)
    .sort();
  expect(new Set(listed).size).toBe(listed.length);
  expect(tagged).toEqual(listed);
  return listed;
}

describe('review fixes', () => {
  it('a single-field or label-only update sends DynamoDB only the names it uses', async () => {
    await openBatch(batchA);
    // The fake table rejects unused expression names and values, as DynamoDB does.
    for (const body of [{ packets_prepared: 500 }, { envelopes_prepared: 2 }, { add_packets: 5 }, { label: 'Only a label' }]) {
      const res = await call('PATCH', `/requests/bulk-mail/${batchA}`, { body });
      expect([body, res.statusCode]).toEqual([body, 200]);
    }
    const { body } = await call('GET', `/requests/bulk-mail/${batchA}`);
    expect(body.batch).toMatchObject({ packetsPrepared: 505, envelopesPrepared: 2, label: 'Only a label' });
  });

  it('two closers of one batch at once never overfill it or leave a tag outside its list', async () => {
    for (let n = 1; n <= 8; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 3 });
    const results = await Promise.all([closeBulkMailBatch(batchA, {}), closeBulkMailBatch(batchA, {}), closeBulkMailBatch(batchA, {})]);
    expect(results.some((r: any) => r.complete)).toBe(true);
    const listed = expectMembershipConsistent(batchA);
    expect(listed).toHaveLength(3);
    expect(table.current.store.get(`bulkmail#${batchA}`).batchStatus).toBe('ready');
  });

  it('two batches closing at once never share a request', async () => {
    for (let n = 1; n <= 5; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 3 });
    await openBatch(batchB, { envelopes_prepared: 3 });
    await Promise.all([closeBulkMailBatch(batchA, {}), closeBulkMailBatch(batchB, {})]);
    const a = expectMembershipConsistent(batchA);
    const b = expectMembershipConsistent(batchB);
    expect(a.filter((x) => b.includes(x))).toEqual([]);
    expect(a.length + b.length).toBe(5);
  });

  it('a close resumed after a stale scan keeps its earlier members and does not double count them', async () => {
    for (let n = 1; n <= 4; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 3 });
    await closeBulkMailBatch(batchA, {}, { deadline: 0 }); // now closing, nothing taken
    // A call that takes exactly one before its time runs out.
    let ticks = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (ticks++ === 0 ? 0 : 2000));
    const partial = await closeBulkMailBatch(batchA, {}, { deadline: 1000 });
    now.mockRestore();
    expect(partial).toMatchObject({ complete: false, assigned: 1 });
    // Then hide that tag from the next scan, as a stale read would.
    const realSend = table.current.send;
    table.current.send = async (command: any) => {
      const out = await realSend(command);
      if (command._type === 'ScanCommand' && out.Items) {
        return { Items: out.Items.map((item: any) => { const copy = { ...item }; delete copy.bulkMailBatchId; return copy; }) };
      }
      return out;
    };
    const done = await closeBulkMailBatch(batchA, {});
    table.current.send = realSend;
    expect(done.complete).toBe(true);
    expect(expectMembershipConsistent(batchA)).toEqual([id(1), id(2), id(3)]);
  });

  it('a close still running after a cancel can not set anything more aside', async () => {
    for (let n = 1; n <= 4; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 3 });
    const paused = await closeBulkMailBatch(batchA, {}, { deadline: 0 });
    expect(paused.complete).toBe(false);
    const cancelled = await call('POST', `/requests/bulk-mail/${batchA}/cancel`, { body: {} });
    expect(cancelled.body).toMatchObject({ complete: true, released: 0 });

    await expect(closeBulkMailBatch(batchA, {})).rejects.toThrow(/cancelled/);
    for (let n = 1; n <= 4; n += 1) expect(request(n).bulkMailBatchId).toBeUndefined();
  });

  it('marking sent leaves alone a request that left the batch and joined another', async () => {
    for (let n = 1; n <= 3; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 2 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
    // Request 1 is cancelled, reopened (leaving batch A) and taken by batch B.
    await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'cancelled' } });
    await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'open' } });
    await openBatch(batchB, { envelopes_prepared: 1 });
    await call('POST', `/requests/bulk-mail/${batchB}/close`, { body: {} });
    expect(request(1).bulkMailBatchId).toBe(batchB);

    const res = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: {} });
    expect(res.body.marked.map((m: any) => m.id)).toEqual([id(2)]);
    expect(res.body.skipped).toEqual([{ id: id(1), reason: 'left the batch (reopened)' }]);
    expect(request(1).requestStatus ?? 'open').toBe('open');
  });

  it('marking sent re-checks membership in the write itself', async () => {
    for (let n = 1; n <= 2; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 2 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });
    // The request leaves the batch between the scan and the write.
    const realSend = table.current.send;
    let moved = false;
    table.current.send = async (command: any) => {
      if (!moved && command._type === 'TransactWriteCommand' && command.input.TransactItems[0].Update?.Key.requestId === id(1)) {
        moved = true;
        table.current.store.set(id(1), { ...request(1), bulkMailBatchId: batchB });
      }
      return realSend(command);
    };
    const res = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: {} });
    table.current.send = realSend;
    expect(res.body.marked.map((m: any) => m.id)).toEqual([id(2)]);
    expect(res.body.skipped.map((x: any) => x.id)).toEqual([id(1)]);
    expect(request(1).requestStatus ?? 'open').toBe('open');
  });

  it('finalize_only marks nothing, and completes a batch with nothing left to send', async () => {
    for (let n = 1; n <= 2; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 2 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });

    const early = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: { finalize_only: true } });
    expect(early.body).toMatchObject({ complete: false, marked: [], remaining: 2 });
    expect(request(1).requestStatus ?? 'open').toBe('open');

    await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: { request_ids: [id(1), id(2)] } });
    const late = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: { finalize_only: true } });
    expect(late.body).toMatchObject({ complete: true, batch: { status: 'sent' } });

    const bad = await call('POST', `/requests/bulk-mail/${batchA}/sends`, { body: { finalize_only: true, request_ids: [id(1)] } });
    expect(bad.statusCode).toBe(400);
  });

  it('cancelling a big batch releases in resumable steps', async () => {
    for (let n = 1; n <= 30; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 30 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });

    const paused = await cancelBulkMailBatch(batchA, 'admin-sub', 'too many', { deadline: 0 });
    expect(paused).toMatchObject({ complete: false, released: 0, remaining: 30, batch: { status: 'cancelled', releaseRemaining: 30 } });
    const done = await call('POST', `/requests/bulk-mail/${batchA}/cancel`, { body: {} });
    expect(done.body).toMatchObject({ complete: true, released: 30, remaining: 0, batch: { releaseRemaining: 0 } });
    for (let n = 1; n <= 30; n += 1) expect(request(n).bulkMailBatchId).toBeUndefined();
  });

  it('a request set aside for a batch can not be marked done on its own', async () => {
    for (let n = 1; n <= 2; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 1 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });

    const res = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled' } });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.message).toMatch(/set aside for bulk mail batch/);
    expect(request(1).requestStatus ?? 'open').toBe('open');
    expect(packetsSent()).toBe(0);
    // One in no batch still can be.
    expect((await call('POST', `/requests/${id(2)}/statuses`, { body: { status: 'handled' } })).statusCode).toBe(200);
  });

  it('a batch reserving a request while it is being marked done on its own wins or loses cleanly', async () => {
    seed(1);
    await openBatch(batchA, { envelopes_prepared: 1 });
    await closeBulkMailBatch(batchA, {}, { deadline: 0 }); // closing, nothing taken yet
    // The batch takes the request after the single mark has read it, before it writes.
    const realSend = table.current.send;
    let raced = false;
    table.current.send = async (command: any) => {
      const update = command.input?.TransactItems?.[0]?.Update;
      if (!raced && command._type === 'TransactWriteCommand' && update?.ExpressionAttributeValues?.[':handled']) {
        raced = true;
        table.current.send = realSend;
        expect((await closeBulkMailBatch(batchA, {})).complete).toBe(true);
      }
      return realSend(command);
    };
    const res = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled' } });
    table.current.send = realSend;
    expect(raced).toBe(true);
    expect(res.statusCode).toBe(409);
    expect(request(1).requestStatus ?? 'open').toBe('open');
    expect(expectMembershipConsistent(batchA)).toEqual([id(1)]);
    expect(packetsSent()).toBe(0);
  });

  it('retries a reservation cancelled by a conflict, and stops without closing short when it keeps happening', async () => {
    for (let n = 1; n <= 3; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 2 });
    const realSend = table.current.send;
    let conflicts = 1;
    table.current.send = async (command: any) => {
      if (command._type === 'TransactWriteCommand' && command.input.TransactItems[1]?.Update?.ExpressionAttributeValues?.[':closingStatus'] && conflicts > 0) {
        conflicts -= 1;
        const err: any = new Error('Transaction cancelled, please refer cancellation reasons for specific reasons [None, TransactionConflict]');
        err.name = 'TransactionCanceledException';
        err.CancellationReasons = [{ Code: 'None' }, { Code: 'TransactionConflict' }];
        throw err;
      }
      return realSend(command);
    };
    const once = await closeBulkMailBatch(batchA, {});
    expect(once).toMatchObject({ complete: true, batch: { requestIds: [id(1), id(2)], shortfall: 0 } });

    await openBatch(batchB, { envelopes_prepared: 1 });
    conflicts = Infinity;
    const stuck = await closeBulkMailBatch(batchB, {});
    expect(stuck).toMatchObject({ complete: false, retryable: true, assigned: 0, batch: { status: 'closing' } });
    expect(table.current.store.get(`bulkmail#${batchB}`).batchStatus).toBe('closing');
    conflicts = 0;
    expect(await closeBulkMailBatch(batchB, {})).toMatchObject({ complete: true, batch: { requestIds: [id(3)], shortfall: 0 } });
    table.current.send = realSend;
  });

  it('a member cancelled and reopened while its batch is closing never rejoins it, so no address is listed twice', async () => {
    for (let n = 1; n <= 4; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 2 });
    let ticks = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (ticks++ === 0 ? 0 : 2000));
    expect(await closeBulkMailBatch(batchA, {}, { deadline: 1000 })).toMatchObject({ complete: false, assigned: 1 });
    clock.mockRestore();

    // Request 1 is taken out of the batch while it is still closing.
    await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'cancelled' } });
    await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'open' } });
    expect(request(1).bulkMailBatchId).toBeUndefined();

    const done = await closeBulkMailBatch(batchA, {});
    expect(done.complete).toBe(true);
    const ids = done.batch.requestIds;
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([id(1), id(2)]);
    expect(request(1).bulkMailBatchId).toBeUndefined();

    const res = await call('GET', `/requests/bulk-mail/${batchA}/addresses`);
    expect(res.body.rows.map((r: any) => r.recordId)).toEqual([id(2)]);
    expect(res.body.excluded).toEqual([{ id: id(1), reason: 'left the batch (reopened)' }]);
    const recordIds = res.body.csv.trim().split('\r\n').slice(1).map((line: string) => line.split(',')[1]);
    expect(new Set(recordIds).size).toBe(recordIds.length);
  });

  it('the reservation itself refuses a request already on the list', async () => {
    for (let n = 1; n <= 2; n += 1) seed(n);
    await openBatch(batchA, { envelopes_prepared: 2 });
    await closeBulkMailBatch(batchA, {}, { deadline: 0 });
    // Request 1 is on the list but untagged; a stale read offers it again.
    table.current.store.get(`bulkmail#${batchA}`).requestIds = [id(1)];
    const realSend = table.current.send;
    let stale = true;
    table.current.send = async (command: any) => {
      const out = await realSend(command);
      // The first batch read after the scan is stale too, so the candidate filter can't catch it.
      if (stale && command._type === 'GetCommand' && command.input.Key.requestId === `bulkmail#${batchA}`) {
        stale = false;
        return { Item: { ...out.Item, requestIds: [] } };
      }
      return out;
    };
    const done = await closeBulkMailBatch(batchA, {});
    table.current.send = realSend;
    expect(done.batch.requestIds).toEqual([id(1), id(2)]);
    expect(request(1).bulkMailBatchId).toBeUndefined();
  });
});

describe('mail house reconciliation', () => {
  const root = '/requests/bulk-mail';
  const post = (path: string, body: unknown) => call('POST', root + '/' + path, { body });
  const authorization = { application: '123', crid: '01234567', bmeu_zip: '01234' };
  const mailing = { vendor: 'Shop', induction: '2026-02-10', postage_class: 'Marketing', permit: 'A',
    rate_mills: 141, postage_cents: 42, service_cents: 200, nonprofit: true };

  it('sizes and exports only available ready and corrected households by default', async () => {
    seed(1);
    seed(2, { addressCheck: { status: 'mismatch', matchedAddress: '20 Elm Rd, Dallas, Texas 75201-0022, United States' } });
    seed(3, { addressCheck: { status: 'street_not_found' } });
    seed(4, { addressCheck: null });
    seed(5, { shippingAddress: { line1: '5 Main St', city: 'Toronto', region: 'Ontario', country: 'CA', postalCode: 'm5v3a8' } });
    seed(6, { shippingAddress: request(1).shippingAddress });
    expect((await call('GET', root + '/operations')).body.readiness).toMatchObject({
      tiers: { ready: 2, corrected: 1, risky: 1, unchecked: 1, international: 1 },
      defaultBatchSize: 2, duplicates: [{ id: id(6), keeperId: id(1) }],
    });
    await openBatch(batchA, { envelopes_prepared: 6 });
    expect((await post(batchA + '/close', { tiers: [] })).statusCode).toBe(400);
    expect((await call('GET', root + '/operations')).body.remaining).toBe(2);
    const closed = await post(batchA + '/close', {});
    expect(closed.body.batch.requestIds).toEqual([id(1), id(2)]);
    expect(closed.body.passedOver).toMatchObject({ tiers: { unchecked: 1, risky: 1, international: 1 }, duplicates: 1 });
    expect((await post(batchA + '/close', { tiers: ['risky'] })).statusCode).toBe(400);
    expect((await post(batchA + '/close', { tiers: ['corrected', 'ready'] })).statusCode).toBe(200);
    expect((await call('GET', root + '/' + batchA + '/addresses')).body.csv).toContain('20 Elm Rd,,Dallas,TX,75201,0022');
    expect(request(2).shippingAddress.line1).toBe('2 Main St');
    for (const n of [3, 4, 5, 6]) {
      expect(request(n).bulkMailBatchId).toBeUndefined();
      expect(request(n).requestStatus ?? 'open').toBe('open');
    }
    await openBatch(batchB, { envelopes_prepared: 4 });
    expect((await post(batchB + '/close', { tiers: ['unchecked', 'international'] })).body.batch.requestIds).toEqual([id(4), id(5)]);
    expect((await call('GET', root + '/' + batchB + '/addresses')).body.csv).toContain('Toronto,ON,M5V 3A8,,CA');
    await post('authorization', { ...authorization, number: '900', approved: '2026-01-15' });
    expect((await post(batchB + '/sends', { mailing })).statusCode).toBe(409);
  });

  it('snapshots approval and actual terms, counts later returns once and rejects a foreign row atomically', async () => {
    for (let n = 1; n <= 4; n++) seed(n);
    await openBatch(batchA, { envelopes_prepared: 3 });
    await post(batchA + '/close', {});
    expect((await post('authorization', authorization)).body.authorization).toEqual(authorization);
    expect((await post(batchA + '/sends', { mailing })).statusCode).toBe(409);
    await post('authorization', { ...authorization, number: '900', approved: '2026-01-15' });
    const sent = await post(batchA + '/sends', { mailing });
    expect(sent.body.batch).toMatchObject({ authorization: { number: '900' }, mailing, results: { mailed: 3 } });
    const address = { line1: '12 A', city: 'Boston', region: 'MA', postalCode: '02111', country: 'US' };
    const rows = [{ id: id(1), seq: 1, status: 'corrected', address },
      { id: id(2), seq: 2, status: 'dropped', reason: 'Vacant' }];
    const path = batchA + '/results';
    expect((await post(path, { rows: [...rows, { id: id(4), seq: 3, status: 'mailed' }] })).statusCode).toBe(409);
    expect(request(1).shippingAddress.city).toBe('Austin');
    expect((await post(path, { rows })).body).toMatchObject({ changed: 2, results: { mailed: 2, corrected: 1, dropped: 1 } });
    expect(request(1).shippingAddress).toMatchObject(address);
    expect(request(2).mailResult.reason).toBe('Vacant');
    const returns = [{ id: id(1), seq: 1, status: 'returned', reason: 'Moved' }];
    await post(path, { rows: returns });
    expect((await post(path, { rows: returns })).body).toMatchObject({ changed: 0, results: { mailed: 2, returned: 1 } });
    expect((await post(path, { rows })).body.changed).toBe(0);
    expect((await call('GET', root + '/operations')).body.authorization).toMatchObject({ lastUsed: mailing.induction, useBy: '2028-02-10' });
    expect((await post(path, { rows: [{ id: id(2), seq: 2, status: 'returned' }] })).statusCode).toBe(400);
  });

  it('rejects conflicting retries and only fills missing terms on explicit request', async () => {
    seed(1); seed(2);
    await openBatch(batchA, { envelopes_prepared: 2 });
    await post(batchA + '/close', {});
    const path = batchA + '/sends';
    await post(path, { request_ids: [id(1)] });
    const terms = { ...mailing, nonprofit: false };
    expect((await post(path, { mailing: terms })).statusCode).toBe(409);
    expect((await post(path, { mailing: terms, record_missing_terms: true })).body.batch.mailing).toEqual(terms);
    expect(request(2).requestStatus).toBeUndefined();
    const conflict = { ...terms, service_cents: 300 };
    expect((await post(path, { mailing: conflict })).statusCode).toBe(409);
    expect((await post(path, { mailing: terms })).body.complete).toBe(true);
    expect((await post(path, { mailing: conflict, record_missing_terms: true })).statusCode).toBe(409);
    expect((await post(path, { mailing: terms })).body.alreadySent).toBe(true);
  });

  it('uses progress totals, preserves the stocktake on replay and holds flagged requests open', async () => {
    seed(1); seed(2); seed(3);
    const stock = { revision: 1, envelopes: 1, cards: 2, sachets: 3 };
    await post('supplies', stock);
    await openBatch(batchA, { packets_prepared: 2, envelopes_prepared: 1 });
    expect((await post('supplies', stock)).body.supplies).toMatchObject({
      onHand: { envelopes: 0, cards: 1, sachets: 1 }, shortages: { envelopes: 2, cards: 1 },
    });
    const quality = { status: 'bad', source: 'audit', date: '2026-01-01' };
    expect((await post('audit', { rows: [{ id: id(1), quality }] })).statusCode).toBe(200);
    const closed = await post(batchA + '/close', { count: 4400, hold_flagged: true });
    expect(closed.body.batch).toMatchObject({ requestIds: [id(2), id(3)], heldBack: 1 });
    expect(request(1).bulkMailBatchId).toBeUndefined();
    expect((await call('GET', root + '/' + batchA + '/addresses')).body.csv).not.toContain(id(1));
    expect((await call('POST', root + '/audit', { sub: '', body: {} })).statusCode).toBe(403);
  });
});

it('resumes a real 4400-piece close with bounded transactions and one household scan per attempt', async () => {
  for (let i = 1; i <= 4400; i++) seed(i);
  await openBatch(batchA, { envelopes_prepared: 4400 });
  let ticks = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => ticks++ * 100);
  const partial = await closeBulkMailBatch(batchA, {}, { deadline: 500 });
  clock.mockRestore();
  expect(partial).toMatchObject({ complete: false, assigned: 450 });
  const done = await closeBulkMailBatch(batchA, {}, { deadline: Infinity });
  expect(done.batch.requestCount).toBe(4400);
  expect(new Set(done.batch.requestIds).size).toBe(4400);
  const log = table.current.log;
  expect(log.filter((op: any) => op.type === 'ScanCommand')).toHaveLength(2);
  const transactions = log.filter((op: any) => op.type === 'TransactWriteCommand');
  expect(transactions).toHaveLength(49);
  // Upper estimate for the transactional batch-item writes, allowing 4 KiB
  // for metadata plus 40 bytes per UUID list entry.
  let units = 0;
  let assigned = 0;
  for (const { input } of transactions) {
    expect(input.TransactItems.length).toBeLessThanOrEqual(91);
    assigned += input.TransactItems.length - 1;
    units += 2 * Math.ceil((4096 + assigned * 40) / 1024);
  }
  expect(units).toBeLessThan(10000);
}, 30000);

it('pages long escaped multibyte fields for default, compact and CSV responses', async () => {
  const ids = Array.from({ length: 5000 }, (_, i) => id(i + 1));
  const long = '街"'.repeat(100);
  for (let i = 1; i <= ids.length; i++) seed(i, {
    bulkMailBatchId: batchA, name: long, message: 'x'.repeat(1200),
    shippingAddress: { line1: long, line2: long, city: long.slice(0, 120), region: long.slice(0, 120),
      postalCode: '1'.repeat(20), country: 'US' },
  });
  table.current.store.set('bulkmail#' + batchA, {
    entityType: 'bulk_mail_batch', batchId: batchA, batchStatus: 'ready', requestIds: ids,
  });
  const path = '/requests/bulk-mail/' + batchA;
  const detail = await call('GET', path);
  const compact = await call('GET', path, { query: { compact: 'true' } });
  expect(detail.body.requests).toHaveLength(100);
  expect(compact.body.requests[0]).not.toHaveProperty('message');
  const exported = await call('GET', path + '/addresses');
  expect(exported.body.total).toBe(5000);
  expect(exported.body.rows).toHaveLength(100);
  for (const res of [detail, compact, exported]) {
    expect(res.body.nextOffset).toBe(100);
    expect(Buffer.byteLength(JSON.stringify({ body: JSON.stringify(res.body) }))).toBeLessThan(6 * 1024 * 1024);
  }
  const last = await call('GET', path + '/addresses', { query: { offset: '4900', revision: exported.body.revision } });
  expect(last.body.rows[0].sequence).toBe(4901);
  expect(last.body.nextOffset).toBeNull();
  expect((await call('GET', path, { query: { offset: '-1' } })).statusCode).toBe(400);
}, 30000);

it('invalidates export continuation after cancellation and preserves the next slot on restart', async () => {
  for (let i = 1; i <= 102; i++) seed(i, { createdAt: new Date(1700000000000 + i).toISOString() });
  await openBatch(batchA, { envelopes_prepared: 102 });
  await closeBulkMailBatch(batchA);
  const path = '/requests/bulk-mail/' + batchA;
  const first = await call('GET', path + '/addresses');
  expect(first.body.nextOffset).toBe(100);
  expect(first.body.revision).toMatch(/^[0-9a-f]{64}$/);
  await call('POST', '/requests/' + id(1) + '/statuses', { body: { status: 'cancelled' } });
  const next = (revision: string) => call('GET', path + '/addresses', { query: { offset: '100', revision } });
  expect((await next(first.body.revision)).statusCode).toBe(409);
  const fresh = await call('GET', path + '/addresses');
  expect(fresh.body.total).toBe(101);
  expect(fresh.body.rows[0]).toMatchObject({ sequence: 2, recordId: id(2) });
  expect(fresh.body.excluded[0].id).toBe(id(1));
  const last = await next(fresh.body.revision);
  expect(last.body.rows.map((r: any) => r.recordId)).toEqual([id(101), id(102)]);
  expect(last.body.nextOffset).toBeNull();
  const pending = await call('GET', path, { query: { pending: 'true' } });
  expect(pending.body.counts).toMatchObject({ cancelled: 1, open: 101 });
  expect(pending.body.requests[0].id).toBe(id(2));
  await call('POST', '/requests/' + id(1) + '/statuses', { body: { status: 'open' } });
  expect((await next(fresh.body.revision)).statusCode).toBe(409);
});

it('sends 4400 members in 20-ID calls without scanning unrelated history or rereading completed requests', async () => {
  for (let i = 1; i <= 10000; i++) seed(i, i <= 4400 ? {} : { requestStatus: 'handled' });
  await openBatch(batchA, { envelopes_prepared: 4400 });
  await closeBulkMailBatch(batchA, {}, { deadline: Infinity });
  const log = table.current.log;
  log.length = 0;
  let sent = 0;
  const path = '/requests/bulk-mail/' + batchA;
  for (let page = 0; page < 44; page++) {
    const detail = await call('GET', path, { query: { pending: 'true', compact: 'true' } });
    expect(detail.body.counts.open).toBe(4400 - sent);
    const ids = detail.body.requests.map((q: any) => q.id);
    expect(ids.length).toBe(100);
    for (let start = 0; start < 100; start += 20) {
      const result = await sendBulkMailBatch(batchA, 'operator', { requestIds: ids.slice(start, start + 20) });
      expect(result.marked).toHaveLength(20);
      sent += 20;
      expect(result.remaining).toBe(4400 - sent);
      expect(result.complete).toBe(sent === 4400);
    }
  }
  expect(packetsSent()).toBe(4400);
  expect(log.filter((op: any) => op.type === 'ScanCommand')).toHaveLength(0);
  const keys = log.filter((op: any) => op.type === 'BatchGetCommand')
    .flatMap((op: any) => op.input.RequestItems['seed-requests'].Keys);
  expect(keys.filter((key: any) => !key.requestId.startsWith('mail-status#'))).toHaveLength(8800);
  expect(keys.length).toBeLessThan(21000);
}, 60000);

it('retries only unprocessed BatchGet keys without treating them as exclusions', async () => {
  seed(1); seed(2);
  await openBatch(batchA, { envelopes_prepared: 2 });
  await closeBulkMailBatch(batchA);
  const send = table.current.send;
  const reads: number[] = [];
  table.current.send = async (command: any) => {
    const spec = command.input.RequestItems?.['seed-requests'];
    if (spec?.Keys[0].requestId === id(1)) {
      reads.push(spec.Keys.length);
      if (reads.length === 1) return {
        Responses: { 'seed-requests': [request(2)] },
        UnprocessedKeys: { 'seed-requests': { Keys: [spec.Keys[0]] } },
      };
    }
    return send(command);
  };
  const result = await call('GET', '/requests/bulk-mail/' + batchA + '/addresses');
  expect(reads).toEqual([2, 1]);
  expect(result.body.rows.map((r: any) => r.recordId)).toEqual([id(1), id(2)]);
});

it('holds street-only mismatches and preserves submitted numbers even in an explicit risky export', async () => {
  seed(1);
  const submitted = { ...request(1).shippingAddress, line1: '123 Main St', postalCode: '78702' };
  const verdict = evaluateAddressCheck(submitted, { ResultItems: [{
    PlaceType: 'Street', Address: { Street: 'Main St', Locality: 'Austin', Region: { Code: 'TX' },
      PostalCode: '78701', Label: 'Main St, Austin, TX 78701, USA' },
  }] });
  expect(verdict.status).toBe('mismatch');
  seed(1, { shippingAddress: submitted, addressCheck: verdict });
  seed(2, { addressCheck: { status: 'uncertain', matchedAddress: verdict.matchedAddress } });
  seed(3, { addressCheck: { ...verdict, matchedAddress: '99 Main St, Austin, TX 78701, USA' } });
  seed(4);
  await openBatch(batchA, { envelopes_prepared: 4 });
  expect((await closeBulkMailBatch(batchA)).batch.requestIds).toEqual([id(4)]);
  await openBatch(batchB, { envelopes_prepared: 3 });
  expect((await closeBulkMailBatch(batchB, { tiers: ['risky'] })).batch.requestIds).toEqual([id(1), id(2), id(3)]);
  const { body } = await call('GET', `/requests/bulk-mail/${batchB}/addresses`);
  expect(body.csv).toContain('123 Main St,,Austin,TX,78702,');
  expect(body.csv).toContain('2 Main St,,Austin,TX,78701,');
  expect(body.csv).toContain('3 Main St,,Austin,TX,78701,');
});

it('rejects a late verifier write after reserving an unchecked request', async () => {
  seed(1, { addressCheck: null });
  await openBatch(batchA, { envelopes_prepared: 1 });
  const path = `/requests/bulk-mail/${batchA}/addresses`;
  let before;
  const result = await checkSeedRequestAddress(id(1), {
    onlyMissing: true, docClient: table.current,
    geocode: async () => {
      await closeBulkMailBatch(batchA, { tiers: ['unchecked'] });
      before = (await call('GET', path)).body;
      return { ResultItems: [{ PlaceType: 'PointAddress', Address: {
        AddressNumber: '99', Street: 'Elm St', Locality: 'Austin', Region: { Code: 'TX' },
        PostalCode: '78701', Label: '99 Elm St, Austin, TX 78701, USA',
      } }] };
    },
  });
  expect(result).toBeNull();
  expect(request(1).addressCheck).toBeNull();
  expect(before.csv).toContain('1 Main St');
  expect((await call('GET', path)).body).toMatchObject({ csv: before.csv, revision: before.revision });
});

it('rechecks household keepers on resume when a correction still qualifies by tier', async () => {
  seed(1);
  seed(2, { addressCheck: null });
  seed(3);
  await openBatch(batchA, { envelopes_prepared: 101 });
  const tiers = ['ready', 'unchecked', 'corrected'];
  expect(await closeBulkMailBatch(batchA, { tiers }, { deadline: 0 })).toMatchObject({ complete: false });
  request(2).addressCheck = { status: 'mismatch', matchedAddress: '1 Main Street, Austin, TX 78701, USA' };
  const done = await closeBulkMailBatch(batchA);
  expect(done.batch.requestIds).toEqual([id(1), id(3)]);
  expect(request(2).bulkMailBatchId).toBeUndefined();
});

it('holds an older request corrected to a younger reservation on resume and in other batches', async () => {
  seed(1, { addressCheck: null });
  seed(2);
  seed(3);
  await openBatch(batchA, { envelopes_prepared: 2 });
  let ticks = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => ticks++ * 1000);
  const partial = await closeBulkMailBatch(batchA, {}, { deadline: 500 });
  clock.mockRestore();
  expect(partial.assigned).toBe(1);
  expect(request(2).bulkMailBatchId).toBe(batchA);
  request(1).addressCheck = { status: 'mismatch', matchedAddress: '2 Main St, Austin, TX 78701, USA' };
  const report = (await call('GET', '/requests/bulk-mail/operations')).body.readiness;
  expect(report).toMatchObject({ defaultBatchSize: 1, duplicates: [{ id: id(1), keeperId: id(2) }] });
  expect((await closeBulkMailBatch(batchA)).batch.requestIds).toEqual([id(2), id(3)]);
  await openBatch(batchB, { envelopes_prepared: 1 });
  expect((await closeBulkMailBatch(batchB)).batch.requestIds).toEqual([]);
  expect(request(1).bulkMailBatchId).toBeUndefined();
});

it('does not reserve a request newly flagged between selection and the conditional write', async () => {
  seed(1);
  seed(2);
  await openBatch(batchA, { envelopes_prepared: 1 });
  const send = table.current.send;
  table.current.send = async (command: any) => {
    const result = await send(command);
    if (command._type === 'ScanCommand') request(1).duplicateOf = id(9);
    return result;
  };
  expect((await closeBulkMailBatch(batchA)).batch.requestIds).toEqual([id(2)]);
  expect(request(1).bulkMailBatchId).toBeUndefined();
});
