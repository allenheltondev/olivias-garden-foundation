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
    path: '/okra-admin/reports/pay-it-forward',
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

const pageOne = {
  Items: [
    { requestId: 'r1', createdAt: '2026-12-01T10:00:00.000Z', donationRef: 'ref_a', email: 'pat@example.com', submissionContext: { referrer: 'https://chatgpt.com' } },
    { requestId: 'stats#seed-requests', createdAt: '2026-12-01T10:00:00.000Z' },
  ],
  LastEvaluatedKey: { requestId: 'r1' },
};
const pageTwo = {
  Items: [{ requestId: 'r2', createdAt: '2026-12-02T10:00:00.000Z', email: 'sam@example.com' }],
};

const paidGift = {
  seed_request_ref: 'ref_a',
  stripe_checkout_session_id: 'cs1',
  payment_status: 'paid',
  amount_cents: 500,
  refunded_amount_cents: 0,
  stripe_fee_cents: 45,
  paid_at: new Date('2026-12-01T10:05:00Z'),
  donor_key: 'abc',
};

describe('GET /okra-admin/reports/pay-it-forward', () => {
  beforeEach(() => {
    process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
    mockDynamoSend.mockReset();
    mockQuery.mockReset();
    mockEnd.mockReset();
    mockDynamoSend.mockResolvedValueOnce(pageOne).mockResolvedValueOnce(pageTwo);
    mockQuery.mockImplementation(async (text: string) => {
      if (text.includes('from donation_checkout_sessions')) {
        return { rows: [{ stripe_checkout_session_id: 'cs1', seed_request_ref: 'ref_a' }] };
      }
      if (text.includes('seed_request_ref = any')) return { rows: [paidGift] };
      return { rows: [paidGift] };
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.SEED_REQUESTS_TABLE_NAME;
  });

  it('scans requests in the range across pages, joins their gifts by ref and returns aggregates only', async () => {
    const res = parse(await handler(event({ from: '2026-11-30', to: '2026-12-14', granularity: 'week' })));

    expect(res.statusCode).toBe(200);
    const scans = mockDynamoSend.mock.calls.map(([command]) => command.input);
    expect(scans).toHaveLength(2);
    expect(scans[0]).toMatchObject({
      TableName: 'seed-requests',
      FilterExpression: '#createdAt >= :from AND #createdAt < :to',
      ExpressionAttributeValues: { ':from': '2026-11-30T00:00:00.000Z', ':to': '2026-12-14T00:00:00.000Z' },
    });
    expect(scans[1].ExclusiveStartKey).toEqual({ requestId: 'r1' });

    const [cohortSql, cohortParams] = mockQuery.mock.calls[0];
    expect(cohortSql).toContain("donation_kind = 'pay_it_forward'");
    expect(cohortParams).toEqual([['ref_a']]);
    const [settledSql, settledParams] = mockQuery.mock.calls[2];
    expect(settledSql).toContain("payment_status in ('paid', 'refunded')");
    expect(settledParams).toEqual([new Date('2026-11-30T00:00:00Z'), new Date('2026-12-14T00:00:00Z')]);
    expect(mockEnd).toHaveBeenCalledTimes(1);

    expect(res.body.range).toEqual({ from: '2026-11-30T00:00:00.000Z', to: '2026-12-14T00:00:00.000Z', granularity: 'week' });
    expect(res.body.cohort.totals).toMatchObject({
      requests: 2,
      eligibleRequests: 1,
      requestsWithCheckout: 1,
      convertedRequests: 1,
      eligibleConversionRate: 1,
      checkoutsStarted: 1,
      checkoutsCompleted: 1,
      grossCents: 500,
      netCents: 455,
    });
    expect(res.body.settlement.totals).toMatchObject({ settledGifts: 1, grossCents: 500 });
    expect(res.body.channels.find((row: any) => row.channel === 'ai')).toMatchObject({ requests: 1, convertedRequests: 1 });
    expect(res.body.channels.find((row: any) => row.channel === 'unknown')).toMatchObject({ requests: 1, eligibleRequests: 0 });
    expect(JSON.stringify(res.body)).not.toMatch(/example\.com|ref_a|cs1/);
  });

  it('skips the cohort queries when no request in the range was eligible', async () => {
    mockDynamoSend.mockReset();
    mockDynamoSend.mockResolvedValueOnce(pageTwo);

    const res = parse(await handler(event({ from: '2026-11-30', to: '2026-12-14' })));

    expect(res.statusCode).toBe(200);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain('paid_at >= $1');
    expect(res.body.cohort.totals).toMatchObject({ requests: 1, eligibleRequests: 0, eligibleConversionRate: null });
  });

  it.each([
    [{ from: 'last week' }, 'from must be a date'],
    [{ from: '2026-12-14', to: '2026-12-01' }, 'from must be before to'],
    [{ granularity: 'quarter' }, 'granularity must be one of'],
  ])('rejects %j with 400', async (query, message) => {
    const res = parse(await handler(event(query)));

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'INVALID_REPORT_RANGE' });
    expect(res.body.error.message).toContain(message);
    expect(mockDynamoSend).not.toHaveBeenCalled();
  });

  it('answers 503 when the reporting tables have not been migrated yet', async () => {
    mockQuery.mockRejectedValue(Object.assign(new Error('relation "donation_checkout_sessions" does not exist'), { code: '42P01' }));

    const res = parse(await handler(event({ from: '2026-11-30', to: '2026-12-14' })));

    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('REPORT_UNAVAILABLE');
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it('answers 500 without detail when the database fails', async () => {
    mockQuery.mockRejectedValue(new Error('connection reset'));

    const res = parse(await handler(event({ from: '2026-11-30', to: '2026-12-14' })));

    expect(res.statusCode).toBe(500);
    expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' });
  });
});
