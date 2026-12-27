import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────────────────

let queryResponses: Record<string, any>;
const mockDynamoSend = vi.hoisted(() => vi.fn());

const mockClient = {
  connect: vi.fn(),
  query: vi.fn((text: string, _params?: any[]) => {
    for (const [pattern, response] of Object.entries(queryResponses)) {
      if (text.includes(pattern)) {
        if (typeof response === 'function') return response(text, _params);
        return response;
      }
    }
    return { rows: [], rowCount: 0 };
  }),
  end: vi.fn(),
};

vi.mock('../../scripts/db-client.mjs', () => ({
  createDbClient: vi.fn(() => mockClient),
}));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn(() => ({})),
}));

vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: vi.fn(() => ({ send: mockDynamoSend })),
  },
  GetCommand: vi.fn((input: any) => ({ input, _type: 'GetCommand' })),
  TransactWriteCommand: vi.fn((input: any) => ({ input, _type: 'TransactWriteCommand' })),
  UpdateCommand: vi.fn((input: any) => ({ input, _type: 'UpdateCommand' })),
}));

import { handler } from '../../src/handlers/api.mjs';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeRestApiEvent(path: string, method = 'GET') {
  return {
    resource: '/{proxy+}',
    path,
    httpMethod: method,
    headers: {},
    multiValueHeaders: {},
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    requestContext: {
      requestId: 'req-stats',
      path,
      stage: 'api',
      identity: { sourceIp: '127.0.0.1', userAgent: 'vitest' },
    },
    body: null,
    isBase64Encoded: false,
  };
}

function parseRes(res: any) {
  return {
    statusCode: res.statusCode,
    body: JSON.parse(res.body),
    headers: res.headers ?? {},
    multiValueHeaders: res.multiValueHeaders ?? {},
  };
}

// ─── Setup / Teardown ───────────────────────────────────────────────────────

beforeEach(() => {
  process.env.SEED_REQUESTS_TABLE_NAME = 'test-seed-requests';
  queryResponses = {};
  vi.clearAllMocks();
  mockDynamoSend.mockResolvedValue({ Item: { count: 12 } });
});

afterEach(() => {
  delete process.env.SEED_REQUESTS_TABLE_NAME;
});

// ═══════════════════════════════════════════════════════════════════════════
// GET /okra/sponsorship/impact: public, estimate-only
// ═══════════════════════════════════════════════════════════════════════════

function impactEvent(query: Record<string, string> | null = null) {
  return { ...makeRestApiEvent('/okra/sponsorship/impact'), queryStringParameters: query };
}

describe('GET /okra/sponsorship/impact', () => {
  it('estimates packets for every preset from the default packet cost, labelled as an estimate', async () => {
    mockDynamoSend.mockResolvedValue({});
    const { statusCode, body, headers } = parseRes(await handler(impactEvent() as any));

    expect(statusCode).toBe(200);
    expect(headers['cache-control']).toContain('no-store');
    expect(body).toMatchObject({ basis: 'estimate', waitlistEnabled: false, available: true, costPerPacketCents: 89 });
    expect(body.presets.map((p: any) => [p.amountCents, p.estimatedPackets])).toEqual([
      [10000, 108], [25000, 272], [50000, 545], [100000, 1090], [250000, 2727],
    ]);
  });

  it('follows the configured cost and includes a custom amount on request', async () => {
    mockDynamoSend.mockResolvedValue({ Item: { version: 2, waitlistEnabled: true, effectiveFrom: '2026-12-01T00:00:00.000Z', postageCents: 100, packagingCents: 0, alertThresholdsPercent: [75] } });
    const { body } = parseRes(await handler(impactEvent({ amountCents: '5000' }) as any));

    expect(body.waitlistEnabled).toBe(true);
    expect(body.costPerPacketCents).toBe(100);
    expect(body.custom).toMatchObject({ amountCents: 5000, estimatedPackets: Math.floor((5000 - 175) / 100) });
  });

  it('returns no packet numbers when the packet cost is zero', async () => {
    mockDynamoSend.mockResolvedValue({ Item: { version: 2, effectiveFrom: '2026-12-01T00:00:00.000Z', postageCents: 0, packagingCents: 0 } });
    const { statusCode, body } = parseRes(await handler(impactEvent() as any));

    expect(statusCode).toBe(200);
    expect(body.available).toBe(false);
    expect(body.presets.every((p: any) => p.estimatedPackets === null)).toBe(true);
  });

  it.each(['-5', '1.5', 'abc', '100000001'])('rejects amountCents=%s with 400', async (amountCents) => {
    const { statusCode, body } = parseRes(await handler(impactEvent({ amountCents }) as any));
    expect(statusCode).toBe(400);
    expect(body.error.code).toBe('INVALID_AMOUNT');
  });
});
