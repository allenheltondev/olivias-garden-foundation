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
  GetCommand: vi.fn((input: any) => ({ input, _type: 'GetCommand' })),
  ScanCommand: vi.fn((input: any) => ({ input, _type: 'ScanCommand' })),
  TransactWriteCommand: vi.fn((input: any) => ({ input, _type: 'TransactWriteCommand' })),
  UpdateCommand: vi.fn((input: any) => ({ input, _type: 'UpdateCommand' })),
}));
vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: vi.fn(() => ({ send: vi.fn() })),
  PutEventsCommand: vi.fn((input: any) => ({ input })),
}));

import { handler } from '../../src/handlers/admin-api.mjs';
import { closeBulkMailBatch, sendBulkMailBatch } from '../../src/services/bulk-mail-batches.mjs';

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
    expect(res.body.passedOver).toEqual({ outsideUs: 1 });
    expect(request(1).bulkMailBatchId).toBeUndefined();
  });

  it('exports a mail shop list: oldest first, USPS states, split ZIPs, CRLF CSV, formulas defused', async () => {
    seed(1, { name: '=HYPERLINK("http://x")', shippingAddress: { line1: '1 Main St', line2: 'Apt 2, Rear', city: 'Austin', region: 'Texas', postalCode: '78701-1234', country: 'US' } });
    seed(2, { name: 'Ana  María de la Cruz Jr.', shippingAddress: { line1: '2 Elm St', city: 'Boston', region: 'ma', postalCode: '02108', country: 'US' }, addressCheck: { status: 'not_found' } });
    await openBatch(batchA, { label: 'December run!', envelopes_prepared: 2 });
    await call('POST', `/requests/bulk-mail/${batchA}/close`, { body: {} });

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
