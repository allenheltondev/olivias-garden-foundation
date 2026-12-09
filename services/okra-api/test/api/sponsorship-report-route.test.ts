import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const mockDynamoSend = vi.hoisted(() => vi.fn());
const mockQuery = vi.hoisted(() => vi.fn());
const mockEnd = vi.hoisted(() => vi.fn());

vi.mock('../../scripts/db-client.mjs', () => ({
  createDbClient: vi.fn(() => ({ connect: vi.fn(), query: mockQuery, end: mockEnd })),
}));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn(() => ({})),
}));

vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: vi.fn(() => ({ send: mockDynamoSend })) },
  GetCommand: vi.fn((input: any) => ({ input, _type: 'GetCommand' })),
  ScanCommand: vi.fn((input: any) => ({ input, _type: 'ScanCommand' })),
  TransactWriteCommand: vi.fn((input: any) => ({ input, _type: 'TransactWriteCommand' })),
  UpdateCommand: vi.fn((input: any) => ({ input, _type: 'UpdateCommand' })),
}));

vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: vi.fn(() => ({ send: vi.fn() })),
  PutEventsCommand: vi.fn((params: any) => params),
}));

import { handler } from '../../src/handlers/admin-api.mjs';

function event(queryStringParameters: Record<string, string> | null = null) {
  return {
    resource: '/{proxy+}',
    path: '/okra-admin/reports/sponsorships',
    httpMethod: 'GET',
    headers: {},
    multiValueHeaders: {},
    queryStringParameters,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    requestContext: {
      requestId: 'req-test',
      stage: 'api',
      identity: { sourceIp: '127.0.0.1', userAgent: 'vitest' },
      authorizer: { sub: 'admin-cognito-sub-1' },
    },
    body: null,
    isBase64Encoded: false,
  };
}

function parse(res: any) {
  return { statusCode: res.statusCode, body: JSON.parse(res.body) };
}


describe('GET /okra-admin/reports/sponsorships', () => {
  beforeEach(() => {
    process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
    mockDynamoSend.mockReset();
    mockQuery.mockReset();
    mockEnd.mockReset();
    mockDynamoSend.mockResolvedValue({ Item: undefined });
    mockQuery.mockImplementation(async (text: string) => (text.includes('count(*)')
      ? { rows: [{ count: 0 }] }
      : text.includes('from donation_checkout_sessions s')
      ? { rows: [{ stripe_checkout_session_id: 'cs_1', settled: true, pending: false }] }
      : { rows: [{ donation_kind: 'sponsorship', sponsor_type: 'organization', anonymous: false, public_recognition_consent: false, payment_status: 'paid', amount_cents: 25000, refunded_amount_cents: 0, stripe_fee_cents: 755, paid_at: new Date('2026-12-02T00:00:00Z'), stripe_checkout_session_id: 'cs_1' }] }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.SEED_REQUESTS_TABLE_NAME;
  });

  it('returns aggregates with estimated packets from the shared packet cost', async () => {
    const res = parse(await handler(event({ from: '2026-12-01', to: '2027-01-01', granularity: 'month' })));

    expect(res.statusCode).toBe(200);
    expect(res.body.sponsorships).toMatchObject({ settledGifts: 1, grossCents: 25000, netCents: 24245, estimatedFundedPackets: 272 });
    expect(res.body.sponsorships.impactBasis).toMatchObject({ basis: 'estimate', costPerPacketCents: 89 });
    expect(res.body.requestAssociated.settledGifts).toBe(0);
    expect(JSON.stringify(res.body)).not.toMatch(/example\.com|cs_1/);
  });

  it.each([
    [{ from: 'last week' }, 'from must be a date'],
    [{ granularity: 'quarter' }, 'granularity must be one of'],
  ])('rejects %j with 400', async (query, message) => {
    const res = parse(await handler(event(query)));
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'INVALID_REPORT_RANGE' });
    expect(res.body.error.message).toContain(message);
  });

  it('answers 503 when the sponsorship columns have not been migrated yet', async () => {
    mockQuery.mockRejectedValue(Object.assign(new Error('column does not exist'), { code: '42703' }));
    const res = parse(await handler(event({ from: '2026-12-01', to: '2027-01-01' })));
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('REPORT_UNAVAILABLE');
  });

  it('answers 500 without detail when the database fails', async () => {
    mockQuery.mockRejectedValue(new Error('connection reset'));
    const res = parse(await handler(event({ from: '2026-12-01', to: '2027-01-01' })));
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' });
  });
});
