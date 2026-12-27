import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSeedTable } from '../helpers/fake-seed-table';

const table = vi.hoisted(() => ({ current: null as any }));
const mockQuery = vi.hoisted(() => vi.fn());
const mockPutEvents = vi.hoisted(() => vi.fn());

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
  EventBridgeClient: vi.fn(() => ({ send: mockPutEvents })),
  PutEventsCommand: vi.fn((input: any) => ({ input })),
}));

import { handler } from '../../src/handlers/admin-api.mjs';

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

function seed(n: number, fields: Record<string, unknown> = {}) {
  table.current.store.set(id(n), {
    requestId: id(n),
    createdAt: `2026-12-0${n}T15:00:00.000Z`,
    name: `Requester ${n}`,
    email: `r${n}@example.com`,
    fulfillmentMethod: 'mail',
    shippingAddress: { line1: '1 Main St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
    statusVersion: 0,
    ...fields,
  });
}

function waitlisted(n: number, fields: Record<string, unknown> = {}) {
  seed(n, { requestStatus: 'waitlisted', waitlistedAt: `2026-12-0${n}T15:00:00.000Z`, ...fields });
}

beforeEach(() => {
  process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
  table.current = createFakeSeedTable();
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  mockPutEvents.mockReset();
  mockPutEvents.mockResolvedValue({ FailedEntryCount: 0 });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET/PUT /settings/seed-fulfillment', () => {
  it('returns the defaults before anything is saved', async () => {
    const { statusCode, body } = await call('GET', '/settings/seed-fulfillment');
    expect(statusCode).toBe(200);
    expect(body.settings).toMatchObject({ version: 0, costPerPacketCents: 89, costBasis: 'estimate', monthlyBudgetCents: null, waitlistEnabled: false });
    expect(body.history).toHaveLength(1);
  });

  it('saves without a deploy and lists the change in the history, newest first', async () => {
    const saved = await call('PUT', '/settings/seed-fulfillment', {
      body: { expected_version: 0, postage_cents: 90, monthly_budget_cents: 50_000, note: 'New postage rate' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({ changed: true, settings: { version: 1, costPerPacketCents: 97, monthlyBudgetCents: 50_000, changedByEmail: 'admin@example.com' } });
    const { body } = await call('GET', '/settings/seed-fulfillment');
    expect(body.history.map((v: any) => v.version)).toEqual([1, 0]);
    expect(body.history[0]).toMatchObject({ note: 'New postage rate', changedFields: ['postageCents', 'monthlyBudgetCents'] });
  });

  it('rejects negative or fractional money with 400', async () => {
    const { statusCode, body } = await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, packaging_cents: -7 } });
    expect(statusCode).toBe(400);
    expect(body.error.code).toBe('INVALID_SETTINGS');
    expect((await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, monthly_budget_cents: 1.5 } })).statusCode).toBe(400);
  });

  it('answers a stale edit with 409', async () => {
    await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, postage_cents: 90 } });
    const { statusCode, body } = await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, postage_cents: 95 } });
    expect(statusCode).toBe(409);
    expect(body.error.code).toBe('SETTINGS_CONFLICT');
  });

  it('needs an admin identity to record who changed it', async () => {
    expect((await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, postage_cents: 90 }, sub: '' })).statusCode).toBe(403);
  });

  it('checks budget alerts right after a change', async () => {
    seed(1);
    seed(2);
    await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, monthly_budget_cents: 100 } });
    expect(mockPutEvents).toHaveBeenCalled();
    const detail = JSON.parse(mockPutEvents.mock.calls[0][0].input.Entries[0].Detail);
    expect(detail).toMatchObject({ thresholdPercent: 75, monthlyBudgetCents: 100 });
  });
});

describe('GET /reports/seed-fulfillment', () => {
  it('rejects a bad granularity', async () => {
    const { statusCode, body } = await call('GET', '/reports/seed-fulfillment', { query: { granularity: 'hour' } });
    expect(statusCode).toBe(400);
    expect(body.error.code).toBe('INVALID_REPORT_RANGE');
  });

  it('reports aggregates only, and still loads when donations are unavailable', async () => {
    seed(1);
    waitlisted(2);
    mockQuery.mockRejectedValue(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
    const { statusCode, body } = await call('GET', '/reports/seed-fulfillment', { query: { from: '2026-12-01', to: '2026-12-08', granularity: 'week' } });
    expect(statusCode).toBe(200);
    expect(body.donationsAvailable).toBe(false);
    expect(body.current).toMatchObject({ outstanding: { mailRequests: 1 }, waitlisted: { mailRequests: 1 } });
    expect(body.budget).toMatchObject({ budgetSet: false, thresholds: [] });
    expect(JSON.stringify(body)).not.toMatch(/@example\.com|Main St|Requester/);
  });
});

describe('GET /reports/seed-fulfillment/estimate', () => {
  it('estimates N packets with the current cost, or the cost in effect at a past time', async () => {
    const now = await call('GET', '/reports/seed-fulfillment/estimate', { query: { packets: '10' } });
    expect(now.body).toMatchObject({ basis: 'estimate', packets: 10, costPerPacketCents: 89, totalCents: 890, settingsVersion: 0 });
    await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, postage_cents: 100 } });
    expect((await call('GET', '/reports/seed-fulfillment/estimate', { query: { packets: '10' } })).body.totalCents).toBe(1070);
    const past = await call('GET', '/reports/seed-fulfillment/estimate', { query: { packets: '10', at: '2026-01-01' } });
    expect(past.body).toMatchObject({ totalCents: 890, settingsVersion: 0, at: '2026-01-01T00:00:00.000Z' });
  });

  it('rejects a bad packet count', async () => {
    expect((await call('GET', '/reports/seed-fulfillment/estimate', { query: { packets: '-1' } })).statusCode).toBe(400);
    expect((await call('GET', '/reports/seed-fulfillment/estimate', { query: { packets: 'ten' } })).statusCode).toBe(400);
  });
});

describe('marking done records the cost snapshot', () => {
  it('stores the estimate in effect and an optional actual cost, and undo removes both', async () => {
    seed(1);
    const done = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled', actual_cost_cents: 112 } });
    expect(done.statusCode).toBe(200);
    expect(done.body).toMatchObject({ requestStatus: 'handled', estimatedCostCents: 89, actualCostCents: 112 });
    expect(table.current.store.get(id(1))).toMatchObject({ estimatedCostCents: 89, costSettingsVersion: 0, actualCostCents: 112 });

    // A later cost change doesn't touch the snapshot.
    await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, postage_cents: 100 } });
    expect(table.current.store.get(id(1)).estimatedCostCents).toBe(89);

    const undone = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'open' } });
    expect(undone.statusCode).toBe(200);
    const item = table.current.store.get(id(1));
    expect(item).not.toHaveProperty('estimatedCostCents');
    expect(item).not.toHaveProperty('actualCostCents');

    // Done again: incurred at the cost in effect now.
    await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled' } });
    expect(table.current.store.get(id(1))).toMatchObject({ estimatedCostCents: 107, costSettingsVersion: 1 });
  });

  it('does not put a mailing cost on in-person exchanges', async () => {
    seed(1, { fulfillmentMethod: 'in_person', shippingAddress: undefined });
    const done = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled' } });
    expect(done.body).toMatchObject({ estimatedCostCents: null });
    expect(table.current.store.get(id(1))).not.toHaveProperty('estimatedCostCents');
  });

  it('validates the actual cost', async () => {
    seed(1);
    expect((await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled', actual_cost_cents: -5 } })).statusCode).toBe(400);
    expect((await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'cancelled', actual_cost_cents: 50 } })).statusCode).toBe(400);
  });
});

describe('the waitlist', () => {
  it('toggles intake without changing costs, budget, thresholds or existing queues', async () => {
    seed(1, { requestStatus: 'open' });
    waitlisted(2);
    const path = '/settings/seed-fulfillment';
    await call('PUT', path, { body: {
      expected_version: 0, postage_cents: 95, packaging_cents: 10,
      monthly_budget_cents: 50000, alert_thresholds_percent: [65, 85],
    } });
    let version = 1;
    for (const enabled of [true, true, false]) {
      const { body } = await call('PUT', path, { body: { expected_version: version, waitlist_enabled: enabled } });
      if (body.changed) version++;
      expect(body.settings).toMatchObject({
        waitlistEnabled: enabled, changedFields: ['waitlistEnabled'], changedByEmail: 'admin@example.com',
        costPerPacketCents: 105, monthlyBudgetCents: 50000, alertThresholdsPercent: [65, 85],
      });
      expect(table.current.store.get(id(1)).requestStatus).toBe('open');
      expect(table.current.store.get(id(2)).requestStatus).toBe('waitlisted');
    }
    expect(version).toBe(3);
  });

  it('lists waitlisted requests oldest first with positions; donations do not change the order', async () => {
    waitlisted(3);
    waitlisted(1, { donationRef: 'sr_paid_big_gift' });
    waitlisted(2);
    seed(4);
    const { statusCode, body } = await call('GET', '/requests/waitlist');
    expect(statusCode).toBe(200);
    expect(body.waitlistEnabled).toBe(false);
    expect(body.data.map((r: any) => [r.id, r.waitlistPosition])).toEqual([[id(1), 1], [id(2), 2], [id(3), 3]]);
    const listed = await call('GET', '/requests', { query: { status: 'waitlisted' } });
    expect(listed.body.total).toBe(3);
  });

  it('releases in FIFO order through the named request, and a retry releases nothing more', async () => {
    waitlisted(1);
    waitlisted(2);
    waitlisted(3);
    const first = await call('POST', '/requests/waitlist/releases', { body: { through_id: id(2) } });
    expect(first.statusCode).toBe(200);
    expect(first.body.released.map((r: any) => r.id)).toEqual([id(1), id(2)]);
    expect(first.body.remaining).toBe(1);
    expect(table.current.store.get(id(1))).toMatchObject({ requestStatus: 'open', releasedFromWaitlistByCognitoSub: 'admin-sub', statusVersion: 1 });
    expect(table.current.store.get(id(3)).requestStatus).toBe('waitlisted');

    const retry = await call('POST', '/requests/waitlist/releases', { body: { through_id: id(2) } });
    expect(retry.body).toMatchObject({ released: [], throughWasWaitlisted: false, complete: true, stoppedAt: null, remaining: 1 });
  });

  // Another writer changes `n` (its version moves on, it stays waitlisted)
  // just before each of our release writes, until `until()` says stop.
  function contend(n: number, until: () => boolean) {
    const original = table.current.send.bind(table.current);
    table.current.send = async (command: any) => {
      const touches = command._type === 'TransactWriteCommand'
        && command.input.TransactItems.some((t: any) => t.Update?.Key?.requestId === id(n));
      if (touches && !until()) {
        const row = table.current.store.get(id(n));
        table.current.store.set(id(n), { ...row, statusVersion: (row.statusVersion ?? 0) + 1 });
      }
      return original(command);
    };
  }

  it('stops at an older request it cannot release, releases nothing younger, and a retry carries on', async () => {
    waitlisted(1);
    waitlisted(2);
    waitlisted(3);
    let settled = false;
    contend(2, () => settled);

    const first = await call('POST', '/requests/waitlist/releases', { body: { through_id: id(3) } });

    expect(first.statusCode).toBe(200);
    expect(first.body).toMatchObject({ complete: false, stoppedAt: id(2), skipped: [], throughWasWaitlisted: true, remaining: 2 });
    expect(first.body.released.map((r: any) => r.id)).toEqual([id(1)]);
    expect(table.current.store.get(id(2)).requestStatus).toBe('waitlisted');
    expect(table.current.store.get(id(3)).requestStatus).toBe('waitlisted');

    settled = true;
    const retry = await call('POST', '/requests/waitlist/releases', { body: { through_id: id(3) } });

    expect(retry.body).toMatchObject({ complete: true, stoppedAt: null, remaining: 0 });
    expect(retry.body.released.map((r: any) => r.id)).toEqual([id(2), id(3)]);
    expect(Date.parse(table.current.store.get(id(2)).releasedFromWaitlistAt))
      .toBeLessThanOrEqual(Date.parse(table.current.store.get(id(3)).releasedFromWaitlistAt));
  });

  it('skips a request someone else cancelled meanwhile and keeps going', async () => {
    waitlisted(1);
    waitlisted(2);
    const original = table.current.send.bind(table.current);
    let cancelled = false;
    table.current.send = async (command: any) => {
      if (!cancelled && command._type === 'TransactWriteCommand') {
        cancelled = true;
        const row = table.current.store.get(id(1));
        table.current.store.set(id(1), { ...row, requestStatus: 'cancelled', statusVersion: row.statusVersion + 1 });
      }
      return original(command);
    };

    const { body } = await call('POST', '/requests/waitlist/releases', { body: { through_id: id(2) } });

    expect(body).toMatchObject({ complete: true, stoppedAt: null, skipped: [id(1)] });
    expect(body.released.map((r: any) => r.id)).toEqual([id(2)]);
  });

  it('releases older requests still waiting when the named one already left the waitlist', async () => {
    waitlisted(1);
    waitlisted(2);
    waitlisted(3);
    waitlisted(4);
    // Released out of order by an earlier build or another path: 3 left, 1 and 2 still wait.
    seed(3, { requestStatus: 'open', waitlistedAt: '2026-12-03T15:00:00.000Z', releasedFromWaitlistAt: '2026-12-05T00:00:00.000Z', statusVersion: 1 });

    const { body } = await call('POST', '/requests/waitlist/releases', { body: { through_id: id(3) } });

    expect(body).toMatchObject({ throughWasWaitlisted: false, complete: true, remaining: 1 });
    expect(body.released.map((r: any) => r.id)).toEqual([id(1), id(2)]);
    expect(table.current.store.get(id(4)).requestStatus).toBe('waitlisted');
  });

  it('releases each request once when two admins release at the same time', async () => {
    waitlisted(1);
    waitlisted(2);
    const [a, b] = await Promise.all([
      call('POST', '/requests/waitlist/releases', { body: { through_id: id(2) } }),
      call('POST', '/requests/waitlist/releases', { body: { through_id: id(2) } }),
    ]);
    const released = [...a.body.released, ...b.body.released].map((r: any) => r.id).sort();
    expect(released).toEqual([id(1), id(2)]);
  });

  it('requires through_id and caps a batch', async () => {
    expect((await call('POST', '/requests/waitlist/releases', { body: {} })).statusCode).toBe(400);
    for (let i = 0; i < 101; i += 1) {
      table.current.store.set(`aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, {
        requestId: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`,
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
        fulfillmentMethod: 'mail', requestStatus: 'waitlisted', statusVersion: 0,
      });
    }
    const tooMany = await call('POST', '/requests/waitlist/releases', { body: { through_id: 'aaaaaaaa-0000-4000-8000-000000000100' } });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.body.error.code).toBe('TOO_MANY_TO_RELEASE');
  });

  it('cannot mark a waitlisted request done before it is released', async () => {
    waitlisted(1);
    const { statusCode, body } = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'handled' } });
    expect(statusCode).toBe(409);
    expect(body.error.message).toMatch(/waitlist/);
  });

  it('cancelling from the waitlist then reopening puts it back in its place', async () => {
    waitlisted(1);
    waitlisted(2);
    expect((await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'cancelled' } })).statusCode).toBe(200);
    expect(table.current.store.get(id(1))).toMatchObject({ requestStatus: 'cancelled', cancelledFromStatus: 'waitlisted' });
    const reopened = await call('POST', `/requests/${id(1)}/statuses`, { body: { status: 'open' } });
    expect(reopened.body).toMatchObject({ requestStatus: 'waitlisted', previousStatus: 'cancelled' });
    const { body } = await call('GET', '/requests/waitlist');
    expect(body.data.map((r: any) => r.id)).toEqual([id(1), id(2)]);
  });

  it('turning the waitlist off keeps everyone on it, in order, until released', async () => {
    await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, waitlist_enabled: true } });
    waitlisted(1);
    waitlisted(2);
    const off = await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 1, waitlist_enabled: false } });
    expect(off.body.settings.waitlistEnabled).toBe(false);
    const { body } = await call('GET', '/requests/waitlist');
    expect(body).toMatchObject({ waitlistEnabled: false, total: 2 });
    expect(table.current.store.get(id(1)).requestStatus).toBe('waitlisted');
  });

  it('leaves open requests alone when the waitlist is turned on', async () => {
    seed(1);
    await call('PUT', '/settings/seed-fulfillment', { body: { expected_version: 0, waitlist_enabled: true } });
    expect(table.current.store.get(id(1))).not.toHaveProperty('requestStatus');
    expect((await call('GET', '/requests', { query: { status: 'open' } })).body.total).toBe(1);
  });
});
