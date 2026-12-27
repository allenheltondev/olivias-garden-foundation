import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockResolveOptionalContributor,
  mockCreateSeedRequest,
  mockPublishSeedRequestCreatedEvent,
  mockEnforceRateLimit,
  mockMakeIdempotent,
  mockRegisterLambdaContext,
  mockGetCurrentSettings
} = vi.hoisted(() => ({
  mockGetCurrentSettings: vi.fn(),
  mockResolveOptionalContributor: vi.fn(),
  mockCreateSeedRequest: vi.fn(),
  mockPublishSeedRequestCreatedEvent: vi.fn(),
  mockEnforceRateLimit: vi.fn(),
  mockMakeIdempotent: vi.fn((fn: (...args: unknown[]) => unknown) => fn),
  mockRegisterLambdaContext: vi.fn()
}));

vi.mock('../../src/services/auth.mjs', async () => {
  const actual = await vi.importActual('../../src/services/auth.mjs');
  return {
    ...actual,
    resolveOptionalContributor: mockResolveOptionalContributor
  };
});

vi.mock('../../src/services/seed-requests.mjs', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/seed-requests.mjs')>(
    '../../src/services/seed-requests.mjs'
  );
  return {
    ...actual,
    createSeedRequest: mockCreateSeedRequest,
    publishSeedRequestCreatedEvent: mockPublishSeedRequestCreatedEvent,
    enforceSeedRequestRateLimit: mockEnforceRateLimit
  };
});

vi.mock('../../src/services/seed-fulfillment-settings.mjs', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/seed-fulfillment-settings.mjs')>(
    '../../src/services/seed-fulfillment-settings.mjs'
  );
  return { ...actual, getCurrentSettings: mockGetCurrentSettings };
});

vi.mock('@aws-lambda-powertools/idempotency', async () => {
  const actual = await vi.importActual<typeof import('@aws-lambda-powertools/idempotency')>(
    '@aws-lambda-powertools/idempotency'
  );

  class MockIdempotencyConfig {
    constructor(config: Record<string, unknown>) {
      Object.assign(this, config);
    }

    registerLambdaContext = mockRegisterLambdaContext;

    isEnabled() {
      return true;
    }
  }

  return {
    ...actual,
    IdempotencyConfig: MockIdempotencyConfig,
    makeIdempotent: mockMakeIdempotent
  };
});

vi.mock('@aws-lambda-powertools/idempotency/dynamodb', () => ({
  DynamoDBPersistenceLayer: vi.fn().mockImplementation(() => ({}))
}));

import { handler } from '../../src/handlers/api.mjs';
import { DEFAULT_SETTINGS } from '../../src/services/seed-fulfillment-settings.mjs';

function makeRestApiEvent(path: string, method = 'POST', body: string | null = null, headers: Record<string, string> = {}) {
  return {
    resource: '/{proxy+}',
    path,
    httpMethod: method,
    headers: {
      'content-type': 'application/json',
      ...headers
    },
    multiValueHeaders: {},
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    requestContext: {
      requestId: 'req-seed',
      path,
      stage: 'api',
      identity: {
        sourceIp: '203.0.113.5',
        userAgent: 'vitest'
      }
    },
    body,
    isBase64Encoded: false
  };
}

const mailPayload = {
  name: 'Olivia Helton',
  email: 'olivia@example.com',
  fulfillmentMethod: 'mail',
  shippingAddress: {
    line1: '100 Garden Lane',
    city: 'Austin',
    region: 'TX',
    postalCode: '73301',
    country: 'US'
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveOptionalContributor.mockResolvedValue({ ok: true, contributor: null });
  mockCreateSeedRequest.mockResolvedValue({
    requestId: 'req-uuid-1',
    createdAt: '2026-04-21T12:00:00.000Z'
  });
  mockPublishSeedRequestCreatedEvent.mockResolvedValue(undefined);
  mockEnforceRateLimit.mockResolvedValue(undefined);
  mockGetCurrentSettings.mockResolvedValue({ ...DEFAULT_SETTINGS });
});

describe('POST /requests with the waitlist (#455)', () => {
  it('keeps the default flow unchanged while the waitlist is off', async () => {
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-wl-0' }));
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).requestStatus).toBe('open');
    expect(mockCreateSeedRequest.mock.calls[0][3]).not.toHaveProperty('waitlistSettingsVersion');
  });

  it('puts new mailed requests on the waitlist when an admin has turned it on', async () => {
    mockGetCurrentSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, version: 4, waitlistEnabled: true });
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-wl-1' }));
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.requestStatus).toBe('waitlisted');
    expect(body).not.toHaveProperty('shipBy');
    expect(mockCreateSeedRequest.mock.calls[0][3]).toMatchObject({ waitlistSettingsVersion: 4 });
  });

  it('rejects pickup while the mail waitlist is on', async () => {
    mockGetCurrentSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, version: 4, waitlistEnabled: true });
    const payload = { name: 'Pat', email: 'pat@example.com', fulfillmentMethod: 'in_person' };
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(payload), { 'Idempotency-Key': 'k-wl-2' }));
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).message).toContain('Local pickup is unavailable');
    expect(mockEnforceRateLimit).not.toHaveBeenCalled();
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('does not waitlist because a budget is set or exceeded: only the switch does', async () => {
    mockGetCurrentSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, version: 2, monthlyBudgetCents: 0 });
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-wl-3' }));
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).requestStatus).toBe('open');
  });

  it('still applies the existing rate limit to waitlisted requests', async () => {
    mockGetCurrentSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, version: 4, waitlistEnabled: true });
    mockEnforceRateLimit.mockRejectedValueOnce(Object.assign(new Error('slow down'), { code: 'SEED_REQUEST_RATE_LIMITED', retryAfterSeconds: 60 }));
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-wl-4' }));
    expect(res.statusCode).toBe(429);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });
});

describe('POST /requests', () => {
  it('returns 400 when Idempotency-Key header is missing', async () => {
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload)));

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(String(res.body)).error).toBe('MissingIdempotencyKey');
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('returns 422 when required fields are missing from the payload', async () => {
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ name: 'Olivia' }), {
        'Idempotency-Key': 'k-1'
      })
    );

    expect(res.statusCode).toBe(422);
    expect(JSON.parse(String(res.body)).error).toBe('RequestValidationError');
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('returns 422 when mail fulfillment is missing shipping address fields', async () => {
    const payload = { ...mailPayload, shippingAddress: { ...mailPayload.shippingAddress, postalCode: '' } };
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(payload), { 'Idempotency-Key': 'k-2' })
    );

    expect(res.statusCode).toBe(422);
    const body = JSON.parse(String(res.body));
    expect(body.message).toMatch(/postalCode/);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('accepts the showOnMap opt-in and passes it through', async () => {
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, showOnMap: true }), { 'Idempotency-Key': 'k-map-1' })
    );

    expect(res.statusCode).toBe(201);
    expect(mockCreateSeedRequest.mock.calls[0][0].showOnMap).toBe(true);
  });

  it('accepts heardAboutUs and rejects unknown values', async () => {
    const ok = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, heardAboutUs: 'search' }), { 'Idempotency-Key': 'k-heard-1' })
    );
    expect(ok.statusCode).toBe(201);
    expect(mockCreateSeedRequest.mock.calls.at(-1)[0].heardAboutUs).toBe('search');

    mockCreateSeedRequest.mockClear();
    const bad = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, heardAboutUs: 'billboard' }), { 'Idempotency-Key': 'k-heard-2' })
    );
    expect(bad.statusCode).toBe(422);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('records where the request came from, never the raw IP', async () => {
    const source = { referrer: 'https://chatgpt.com', landingPage: '/okra/free-okra-seeds', utmSource: 'chatgpt.com', submittedFrom: '/okra' };
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, source }), { 'Idempotency-Key': 'k-source-1', 'User-Agent': 'vitest-browser' })
    );

    expect(res.statusCode).toBe(201);
    const context = mockCreateSeedRequest.mock.calls[0][2];
    expect(context).toMatchObject({ ...source, ipNetwork: '203.0.113.0/24', userAgent: 'vitest-browser' });
    expect(JSON.stringify(context)).not.toContain('203.0.113.5');
  });

  it('returns a signed donationRef for a pay-it-forward gift when a signing key is set', async () => {
    process.env.SEED_REQUEST_REF_SIGNING_KEY = 'test-signing-key';
    mockCreateSeedRequest.mockImplementation(async (_p, _c, _s, options) => ({
      requestId: 'req-uuid-1',
      createdAt: '2026-04-21T12:00:00.000Z',
      donationRef: options?.donationRef
    }));
    try {
      const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-ref-1' }));
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.donationRef).toMatch(/^sr_[A-Za-z0-9_-]{24}\.[A-Za-z0-9_-]{22}$/);
      expect(mockCreateSeedRequest.mock.calls[0][3]).toEqual({ donationRef: body.donationRef });
    } finally {
      delete process.env.SEED_REQUEST_REF_SIGNING_KEY;
    }
  });

  it('omits donationRef when no signing key is available', async () => {
    const res = await handler(makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-ref-2' }));
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body)).not.toHaveProperty('donationRef');
  });

  it('still records server-seen context when the client sends no source', async () => {
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), { 'Idempotency-Key': 'k-source-2' })
    );
    expect(res.statusCode).toBe(201);
    expect(mockCreateSeedRequest.mock.calls[0][2]).toMatchObject({ ipNetwork: '203.0.113.0/24' });
  });

  it('returns 422 for unknown or oversized source fields', async () => {
    const unknown = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, source: { ip: '1.2.3.4' } }), { 'Idempotency-Key': 'k-source-3' })
    );
    expect(unknown.statusCode).toBe(422);
    const oversized = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, source: { referrer: 'x'.repeat(501) } }), { 'Idempotency-Key': 'k-source-4' })
    );
    expect(oversized.statusCode).toBe(422);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('returns 422 when showOnMap is not a boolean', async () => {
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify({ ...mailPayload, showOnMap: 'yes' }), { 'Idempotency-Key': 'k-map-2' })
    );

    expect(res.statusCode).toBe(422);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('returns 422 when shipping country is outside US/CA', async () => {
    const payload = { ...mailPayload, shippingAddress: { ...mailPayload.shippingAddress, country: 'GB' } };
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(payload), { 'Idempotency-Key': 'k-3' })
    );

    expect(res.statusCode).toBe(422);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('returns 429 when rate limit is exceeded', async () => {
    mockEnforceRateLimit.mockRejectedValueOnce(
      Object.assign(new Error('too fast'), {
        code: 'SEED_REQUEST_RATE_LIMITED',
        retryAfterSeconds: 3600
      })
    );

    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), {
        'Idempotency-Key': 'k-4'
      })
    );

    expect(res.statusCode).toBe(429);
    const body = JSON.parse(String(res.body));
    expect(body.error).toBe('RateLimitExceeded');
    expect(body.retryAfterSeconds).toBe(3600);
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('enforces the rate limit inside the idempotent wrapper', async () => {
    // With our passthrough mock of makeIdempotent, the wrapper's body runs on
    // every call. Asserting both rate-limit and create were called proves the
    // check happens inside the wrapped function, not on the outer route.
    await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), {
        'Idempotency-Key': 'k-inside'
      })
    );

    expect(mockEnforceRateLimit).toHaveBeenCalledWith('203.0.113.5');
    expect(mockCreateSeedRequest).toHaveBeenCalledOnce();
    const enforceOrder = mockEnforceRateLimit.mock.invocationCallOrder[0];
    const createOrder = mockCreateSeedRequest.mock.invocationCallOrder[0];
    expect(enforceOrder).toBeLessThan(createOrder);
  });

  it('creates a mail request and returns 201 with requestId', async () => {
    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), {
        'Idempotency-Key': 'k-5'
      })
    );

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(String(res.body));
    expect(body.requestId).toBe('req-uuid-1');
    expect(mockEnforceRateLimit).toHaveBeenCalledWith('203.0.113.5');
    expect(mockCreateSeedRequest).toHaveBeenCalledOnce();
    expect(mockPublishSeedRequestCreatedEvent).toHaveBeenCalledOnce();
  });

  it('registers Lambda context before invoking the idempotent request wrapper', async () => {
    const context = {
      awsRequestId: 'ctx-123',
      getRemainingTimeInMillis: () => 1_000
    };

    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), {
        'Idempotency-Key': 'k-context'
      }),
      context
    );

    expect(res.statusCode).toBe(201);
    expect(mockRegisterLambdaContext).toHaveBeenCalledWith(context);
    expect(mockCreateSeedRequest).toHaveBeenCalledOnce();
  });

  it('rejects pickup with visit details even when the mail waitlist is off', async () => {
    const payload = {
      name: 'Visiting Friend',
      email: 'friend@example.com',
      fulfillmentMethod: 'in_person',
      visitDetails: { approximateDate: 'next spring' }
    };

    const res = await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(payload), {
        'Idempotency-Key': 'k-6'
      })
    );

    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).message).toContain('Local pickup is unavailable');
    expect(mockEnforceRateLimit).not.toHaveBeenCalled();
    expect(mockCreateSeedRequest).not.toHaveBeenCalled();
  });

  it('passes the authenticated contributor when a valid bearer token is provided', async () => {
    mockResolveOptionalContributor.mockResolvedValueOnce({
      ok: true,
      contributor: { sub: 'cog-abc', email: 'olivia@example.com', name: 'Olivia' }
    });

    await handler(
      makeRestApiEvent('/requests', 'POST', JSON.stringify(mailPayload), {
        'Idempotency-Key': 'k-7',
        Authorization: 'Bearer valid'
      })
    );

    const [, contributor] = mockCreateSeedRequest.mock.calls[0];
    expect(contributor).toEqual({ sub: 'cog-abc', email: 'olivia@example.com', name: 'Olivia' });
  });
});
