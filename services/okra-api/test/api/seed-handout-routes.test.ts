import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conditionFailed, createFakeSeedTable } from '../helpers/fake-seed-table';

const table = vi.hoisted(() => ({ current: null as any }));
const pins = vi.hoisted(() => ({ rows: new Map<string, any>(), down: false }));

// The pin store's version rules (seed-shipment-pins.mjs); the SQL itself is
// covered by test/db/seed-shipment-pins.db.test.ts.
const query = vi.hoisted(() => async (sql: string, params: any[] = []) => {
  if (pins.down) throw new Error('pin store down');
  if (sql.includes('WITH prev')) {
    const [id, version] = params;
    const prev = pins.rows.get(id);
    if (prev && prev.source_version > version) return { rows: [], rowCount: 0 };
    pins.rows.set(id, { request_id: id, source_version: version, visible: false });
    return { rows: [{ was_visible: prev?.visible ?? null }], rowCount: 1 };
  }
  if (sql.includes('INSERT INTO seed_shipment_pins')) {
    const [id, first_name, locality, country, lat, lng, sent_at, source_version, precision] = params;
    const prev = pins.rows.get(id);
    if (prev && prev.source_version >= source_version) return { rows: [], rowCount: 0 };
    pins.rows.set(id, { request_id: id, first_name, locality, country, lat, lng, sent_at, source_version, precision, visible: true });
    return { rows: [], rowCount: 1 };
  }
  // The public stats page's garden counts; only its packet total matters here.
  if (sql.includes('COUNT(*)')) return { rows: [{ total_pins: 0, country_count: 0, contributor_count: 0 }], rowCount: 1 };
  if (sql.includes('ANY($1)')) return { rows: params[0].map((id: string) => pins.rows.get(id)).filter((p: any) => p?.visible) };
  return { rows: [], rowCount: 0 };
});

vi.mock('../../scripts/db-client.mjs', () => ({
  createDbClient: vi.fn(() => ({ connect: vi.fn(), query, end: vi.fn() })),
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

import { handler } from '../../src/handlers/admin-api.mjs';
import { handler as publicHandler } from '../../src/handlers/api.mjs';

/** The packet total the public site shows, from GET /okra/stats. */
async function publicPacketTotal() {
  const path = '/okra/stats';
  const res: any = await publicHandler({
    resource: '/{proxy+}', path, httpMethod: 'GET', headers: {}, multiValueHeaders: {},
    queryStringParameters: null, multiValueQueryStringParameters: null, pathParameters: null, stageVariables: null,
    requestContext: { requestId: 'req-stats', path, stage: 'api', identity: { sourceIp: '127.0.0.1', userAgent: 'vitest' } },
    body: null, isBase64Encoded: false,
  } as any, {} as any);
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body).seed_packets_sent;
}

async function call(method: string, path: string, { query: qs = null as Record<string, string> | null, body = undefined as unknown, sub = 'admin-sub' } = {}) {
  const res: any = await handler({
    resource: '/{proxy+}',
    path: `/okra-admin${path}`,
    httpMethod: method,
    headers: { 'content-type': 'application/json', 'x-correlation-id': 'corr-1' },
    multiValueHeaders: {},
    queryStringParameters: qs,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    requestContext: {
      requestId: 'req-test', stage: 'api', identity: { sourceIp: '127.0.0.1' },
      authorizer: sub ? { sub, email: 'admin@example.com' } : {},
    },
    body: body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
    isBase64Encoded: false,
  } as any, {} as any);
  return { statusCode: res.statusCode, body: JSON.parse(res.body) };
}

const ID = '8f1c2a4e-6b3d-4c9f-8a21-5d7e9b0c3f16';
const ID2 = '8f1c2a4e-6b3d-4c9f-8a21-5d7e9b0c3f17';
const KEY = `seed-handout#${ID}`;
const market = { id: ID, handed_out_on: '2026-12-05', packets: 40, description: 'Farmers market table, McKinney' };
const placed = { ...market, city: 'mckinney', region: 'tx', country: 'us', map_location: { lat: 33.19764, lng: -96.61541 } };
const record = (body: unknown = market, options = {}) => call('POST', '/seed-handouts', { body, ...options });
const voidIt = (id = ID, options = {}) => call('POST', `/seed-handouts/${id}/void`, { body: {}, ...options });
const list = (from = '2026-12-01', to = '2026-12-31') => call('GET', '/seed-handouts', { query: { from, to } });
const counted = () => ['stats#seed-packets-sent', 'stats#seed-packets-handed-out'].map((key) => table.current.store.get(key)?.count ?? 0);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-11T18:00:00.000Z'), toFake: ['Date'] });
  process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
  delete process.env.SHARED_USER_POOL_ID;
  table.current = createFakeSeedTable();
  pins.rows.clear();
  pins.down = false;
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('recording a hand-out', () => {
  it('saves it, counts its packets, and logs the correlation id', async () => {
    const res = await record({ ...market, notes: '  Cold day  ' });
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({
      created: true,
      handout: {
        id: ID, handedOutOn: '2026-12-05', packets: 40, description: 'Farmers market table, McKinney', notes: 'Cold day',
        city: null, region: null, country: null, recordedAt: '2026-12-11T18:00:00.000Z', voidedAt: null, mapPin: null,
      },
    });
    expect(counted()).toEqual([40, 40]);
    // No createdAt: every scan for seed requests filters on it.
    expect(table.current.store.get(KEY)).not.toHaveProperty('createdAt');
    expect(vi.mocked(console.info).mock.calls.join()).toContain('"correlationId":"corr-1"');
  });

  it('replays the same id without counting again, whatever the letter case or spacing', async () => {
    await record();
    const replay = await record({ ...market, id: ID.toUpperCase(), description: ' Farmers market table, McKinney ', notes: null });
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toMatchObject({ created: false, handout: { id: ID, packets: 40 } });
    expect(counted()).toEqual([40, 40]);
  });

  it.each([
    ['packets', { packets: 41 }], ['date', { handed_out_on: '2026-12-04' }], ['description', { description: 'Elsewhere' }],
    ['notes', { notes: 'New note' }], ['place', { city: 'Plano', country: 'US' }],
  ])('refuses an id reused with a different %s', async (_what, change) => {
    await record();
    const res = await record({ ...market, ...change });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('HANDOUT_ID_REUSED');
    expect(counted()).toEqual([40, 40]);
  });

  it.each([
    ['a missing id', { id: undefined }], ['a non-UUID id', { id: 'market-1' }],
    ['a missing date', { handed_out_on: undefined }], ['an impossible date', { handed_out_on: '2026-02-30' }],
    ['a future date', { handed_out_on: '2026-12-12' }],
    ['no packets', { packets: 0 }], ['part of a packet', { packets: 1.5 }], ['packets as text', { packets: '5' }], ['too many packets', { packets: 10_001 }],
    ['a blank description', { description: '  ' }], ['a long description', { description: 'x'.repeat(201) }],
    ['long notes', { notes: 'x'.repeat(1001) }],
    ['a city without a country', { city: 'McKinney' }], ['a country without a city', { country: 'US' }],
    ['a bad country', { city: 'McKinney', country: 'USA' }],
    ['a map location without a city', { map_location: { lat: 1, lng: 1 } }],
    ['a recipient', { recipient_name: 'Jane' }],
  ])('refuses %s', async (_what, change) => {
    const res = await record({ ...market, ...change });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_HANDOUT');
    expect(table.current.store.size).toBe(0);
  });

  it('refuses malformed JSON, a non-object body and a bad map location', async () => {
    expect((await record('{')).body.error.code).toBe('INVALID_BODY');
    expect((await record([])).body.error.code).toBe('INVALID_HANDOUT');
    expect((await record({ ...placed, map_location: { lat: 100, lng: 0 } })).body.error.code).toBe('INVALID_MAP_LOCATION');
  });

  it('takes today in the budget time zone, not UTC', async () => {
    vi.setSystemTime(new Date('2026-12-12T03:00:00.000Z')); // still Dec 11 in Chicago
    expect((await record({ ...market, handed_out_on: '2026-12-12' })).statusCode).toBe(400);
    expect((await record({ ...market, handed_out_on: '2026-12-11' })).statusCode).toBe(201);
  });

  it('needs an admin user', async () => {
    expect((await record(market, { sub: '' })).statusCode).toBe(403);
    expect((await voidIt(ID, { sub: '' })).statusCode).toBe(403);
    expect(table.current.store.size).toBe(0);
  });

  it('retries when another write held the counter, then says nothing was saved', async () => {
    const send = table.current.send;
    let failures = 1;
    table.current.send = (command: any) => (command._type === 'TransactWriteCommand' && failures-- > 0
      ? Promise.reject(conditionFailed('TransactionCanceledException')) : send(command));
    expect((await record()).statusCode).toBe(201);
    expect(counted()).toEqual([40, 40]);

    failures = 99;
    const busy = await record({ ...market, id: ID2 });
    expect([busy.statusCode, busy.body.error.code]).toEqual([409, 'CONFLICT']);
    expect(counted()).toEqual([40, 40]);
  });
});

describe('voiding a hand-out', () => {
  it('un-counts it once and keeps the record', async () => {
    await record();
    await record({ ...market, id: ID2, packets: 5 });
    const res = await voidIt();
    expect(res.statusCode).toBe(200);
    expect(res.body.handout).toMatchObject({ id: ID, packets: 40, voidedAt: '2026-12-11T18:00:00.000Z' });
    expect(counted()).toEqual([5, 5]);

    vi.setSystemTime(new Date('2026-12-11T19:00:00.000Z'));
    const replay = await voidIt();
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toEqual(res.body);
    expect(counted()).toEqual([5, 5]);
    expect(table.current.store.get(KEY)).toMatchObject({ voidedByCognitoSub: 'admin-sub', recordedByCognitoSub: 'admin-sub' });
  });

  it('moves the packet total the public site shows up when recorded and back when voided', async () => {
    expect(await publicPacketTotal()).toBe(0);
    await record({ ...market, packets: 100 });
    expect(await publicPacketTotal()).toBe(100);
    await record({ ...market, packets: 100 });
    expect(await publicPacketTotal()).toBe(100);
    await voidIt();
    expect(await publicPacketTotal()).toBe(0);
    await voidIt();
    expect(await publicPacketTotal()).toBe(0);
  });

  it('does not count a voided hand-out again when it is replayed', async () => {
    await record();
    await voidIt();
    const replay = await record();
    expect(replay.statusCode).toBe(200);
    expect(replay.body.handout.voidedAt).not.toBeNull();
    expect(counted()).toEqual([0, 0]);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    expect((await voidIt()).statusCode).toBe(404);
    expect((await voidIt('nope')).statusCode).toBe(404);
  });
});

describe('the map pin', () => {
  it('is anonymous and city-level, and comes down when voided', async () => {
    const res = await record(placed);
    expect(res.body.handout).toMatchObject({ city: 'McKinney', region: 'TX', country: 'US', mapPin: { locality: 'McKinney, TX', country: 'US' } });
    expect(pins.rows.get(KEY)).toMatchObject({
      first_name: null, lat: 33.2, lng: -96.62, precision: 'city', sent_at: '2026-12-05T12:00:00.000Z', visible: true,
    });
    expect((await voidIt()).body.handout.mapPin).toBeNull();
    expect(pins.rows.get(KEY).visible).toBe(false);
    // A replayed record can't bring it back.
    expect((await record(placed)).body.handout.mapPin).toBeNull();
    expect(pins.rows.get(KEY).visible).toBe(false);
  });

  it('can be added by a replay when the first call had no location or the pin store was down', async () => {
    const { map_location: _omit, ...unlocated } = placed;
    expect((await record(unlocated)).body.handout.mapPin).toBeNull();
    pins.down = true;
    const down = await record(placed);
    expect(down.statusCode).toBe(200);
    expect(down.body.handout).not.toHaveProperty('mapPin'); // unknown, not "none"
    pins.down = false;
    expect((await record(placed)).body.handout.mapPin).toEqual({ locality: 'McKinney, TX', country: 'US' });
    expect(counted()).toEqual([40, 40]);
  });

  it('that outlived a failed removal is hidden by the next list', async () => {
    await record(placed);
    pins.down = true;
    expect((await voidIt()).statusCode).toBe(200);
    expect(pins.rows.get(KEY).visible).toBe(true);
    pins.down = false;
    expect((await list()).body.data[0].mapPin).toBeNull();
    expect(pins.rows.get(KEY).visible).toBe(false);
  });
});

describe('listing hand-outs', () => {
  it('includes both end dates, newest first, and totals only active packets', async () => {
    const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
    for (const [i, day] of ['2026-11-30', '2026-12-01', '2026-12-03', '2026-12-05'].entries()) {
      await record({ ...market, id: ids[i], handed_out_on: day, packets: 10 ** i });
    }
    await voidIt(ids[2]);
    const { statusCode, body } = await list('2026-12-01', '2026-12-05');
    expect(statusCode).toBe(200);
    expect(body.data.map((h: any) => h.id)).toEqual([ids[3], ids[2], ids[1]]);
    expect(body).toMatchObject({ from: '2026-12-01', to: '2026-12-05', total: 3, activeHandouts: 2, activePackets: 1010 });
  });

  it.each([[{}], [{ from: '2026-12-01' }], [{ from: '2026-12-02', to: '2026-12-01' }], [{ from: 'soon', to: '2026-12-01' }]])('refuses the range %j', async (qs) => {
    const res = await call('GET', '/seed-handouts', { query: qs as any });
    expect([res.statusCode, res.body.error.code]).toEqual([400, 'INVALID_RANGE']);
  });
});

describe('where hand-outs count', () => {
  beforeEach(() => {
    const request = '00000000-0000-4000-8000-000000000001';
    table.current.store.set(request, {
      requestId: request, createdAt: '2026-12-02T15:00:00.000Z', name: 'R', fulfillmentMethod: 'mail',
      shippingAddress: { line1: '1 Main St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' }, statusVersion: 0,
    });
  });

  it('is beside the requests in the fulfillment report, with no cost', async () => {
    const report = async () => (await call('GET', '/reports/seed-fulfillment', { query: { from: '2026-12-01', to: '2027-01-01' } })).body;
    await call('POST', '/requests/00000000-0000-4000-8000-000000000001/statuses', { body: { status: 'handled' } });
    const before = await report();
    expect(before.totals).toMatchObject({ fulfilled: 1, handedOut: { handouts: 0, packets: 0 }, packetsDistributed: 1 });

    await record();
    await record({ ...market, id: ID2, packets: 7 });
    await voidIt(ID2);
    const after = await report();
    expect(after.totals).toEqual({ ...before.totals, handedOut: { handouts: 1, packets: 40 }, packetsDistributed: 41 });
    expect(after.budget).toEqual(before.budget);
    expect(after.current).toEqual(before.current);
  });

  it('is in the dashboard packet total but not in the queue', async () => {
    await call('POST', '/requests/00000000-0000-4000-8000-000000000001/statuses', { body: { status: 'handled' } });
    await record();
    expect((await call('GET', '/stats')).body).toMatchObject({ seedPacketsDistributed: 41, seedPacketsHandedOut: 40, openSeedRequestCount: 0 });
    for (const [status, total] of [['open', 0], ['handled', 1]]) {
      expect((await call('GET', '/requests', { query: { status: String(status) } })).body.total).toBe(total);
    }
  });
});
