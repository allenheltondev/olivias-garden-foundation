import { afterEach, describe, expect, it, vi } from 'vitest';
import { handler } from '../src/handlers/api.mjs';

function createApiGatewayEvent({ method, path, body, queryStringParameters, headers = {} }) {
  return {
    version: '2.0',
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: new URLSearchParams(queryStringParameters ?? {}).toString(),
    headers,
    queryStringParameters,
    requestContext: {
      accountId: '123456789012',
      apiId: 'api-id',
      domainName: 'example.execute-api.us-east-1.amazonaws.com',
      domainPrefix: 'example',
      http: {
        method,
        path,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'vitest'
      },
      requestId: 'request-id',
      routeKey: `${method} ${path}`,
      stage: '$default',
      time: '20/Apr/2026:11:00:00 +0000',
      timeEpoch: 1776682800000
    },
    isBase64Encoded: false,
    body: body === undefined ? undefined : JSON.stringify(body)
  };
}

describe('web-api donation handler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.OGF_USER_POOL_ID;
    delete process.env.OGF_USER_POOL_CLIENT_ID;
    delete process.env.FOUNDATION_ENVIRONMENT;
    delete process.env.ALLOWED_RETURN_URL_ORIGINS;
    delete process.env.SEED_REQUEST_REF_SIGNING_KEY;
  });

  it('returns 422 for invalid donation amount', async () => {
    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 100,
        returnUrl: 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}'
      }
    }));

    expect(response.statusCode).toBe(422);
    expect(JSON.parse(response.body)).toEqual({
      error: 'RequestValidationError',
      message: 'Validation failed for request',
      details: {
        issues: ['Schema validation failed']
      }
    });
  });

  describe('pay-it-forward and minimums (#454)', () => {
    const returnUrl = 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}';
    const ref = 'sr_AAAAAAAAAAAAAAAAAAAAAAAA.BK_TaqMINTaDiG8OPPeltB';
    const forged = 'sr_AAAAAAAAAAAAAAAAAAAAAAAB.BK_TaqMINTaDiG8OPPeltB';
    const post = (body, headers) => handler(createApiGatewayEvent({ method: 'POST', path: '/donations/checkout-session', body, headers }));

    it('answers each invalid request with the status the Postman contract expects', async () => {
      process.env.SEED_REQUEST_REF_SIGNING_KEY = 'test-signing-key';
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const cases = [
        [{ mode: 'one_time', kind: 'pay_it_forward', amountCents: 300, seedRequestRef: forged, returnUrl }, undefined, 400, 'seedRequestRef was not issued'],
        [{ mode: 'one_time', kind: 'pay_it_forward', amountCents: 300, seedRequestRef: 'sr_postmanContractTestRef01', returnUrl }, undefined, 422],
        [{ mode: 'one_time', kind: 'pay_it_forward', amountCents: 299, seedRequestRef: ref, returnUrl }, undefined, 422],
        [{ mode: 'one_time', kind: 'pay_it_forward', amountCents: 500, returnUrl }, undefined, 400, 'seedRequestRef is required'],
        [{ mode: 'one_time', kind: 'pay_it_forward', amountCents: 500, seedRequestRef: 'b3a1c3c2-1d6f-4a1e-9a55-1f1f1f1f1f1f', returnUrl }, undefined, 422],
        [{ mode: 'recurring', kind: 'pay_it_forward', amountCents: 500, seedRequestRef: ref, returnUrl }, undefined, 400, 'Pay-it-forward gifts must be one-time'],
        [{ mode: 'one_time', amountCents: 400, returnUrl }, undefined, 400, 'amountCents must be at least 500'],
        [{ mode: 'one_time', amountCents: 500, returnUrl }, { 'Idempotency-Key': 'bad key!' }, 400, 'Idempotency-Key must be'],
      ];
      for (const [body, headers, status, message] of cases) {
        const response = await post(body, headers);
        expect(response.statusCode, JSON.stringify(body)).toBe(status);
        if (message) expect(response.body).toContain(message);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('passes the Idempotency-Key header through to Stripe', async () => {
      process.env.STRIPE_SECRET_KEY = 'sk_test_123';
      process.env.SEED_REQUEST_REF_SIGNING_KEY = 'test-signing-key';
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'cs_pif', client_secret: 'cs_pif_secret' })
      });
      vi.stubGlobal('fetch', fetchMock);

      const response = await post(
        { mode: 'one_time', kind: 'pay_it_forward', amountCents: 300, seedRequestRef: ref, returnUrl },
        { 'idempotency-key': 'attempt-0001' }
      );

      expect(response.statusCode).toBe(200);
      expect(fetchMock.mock.calls[0][1].headers['idempotency-key']).toBe('donation-checkout:attempt-0001');
    });

    it('bounds checkout reporting by the time left in the invocation', async () => {
      process.env.STRIPE_SECRET_KEY = 'sk_test_123';
      process.env.SEED_REQUEST_REF_SIGNING_KEY = 'test-signing-key';
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'cs_pif', client_secret: 'cs_pif_secret' })
      }));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const context = { getRemainingTimeInMillis: vi.fn(() => 1100) };

      const response = await handler(
        createApiGatewayEvent({
          method: 'POST',
          path: '/donations/checkout-session',
          body: { mode: 'one_time', kind: 'pay_it_forward', amountCents: 300, seedRequestRef: ref, returnUrl }
        }),
        context
      );

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ clientSecret: 'cs_pif_secret', checkoutSessionId: 'cs_pif' });
      expect(context.getRemainingTimeInMillis).toHaveBeenCalled();
      const messages = warn.mock.calls.map(([line]) => JSON.parse(line).message);
      expect(messages).toContain('Skipped recording a started pay-it-forward checkout session: too little time left in the request');
    });
  });

  it('creates a Stripe checkout session when payload is valid', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_123', client_secret: 'cs_test_123_secret_456' })
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 2500,
        returnUrl: 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}',
        donorName: 'Olivia Garden Donor'
      }
    }));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      clientSecret: 'cs_test_123_secret_456',
      checkoutSessionId: 'cs_test_123'
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('accepts anonymous donation checkout requests', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_anon_123', client_secret: 'cs_test_anon_123_secret_456' })
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 2500,
        returnUrl: 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}',
        anonymousDonation: true,
        dedicationName: 'Anonymous donor'
      }
    }));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      clientSecret: 'cs_test_anon_123_secret_456',
      checkoutSessionId: 'cs_test_anon_123'
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('returns 400 when returnUrl origin is not allowed', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';

    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 2500,
        returnUrl: 'https://attacker.example/donate?session_id={CHECKOUT_SESSION_ID}'
      }
    }));

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({
      error: 'returnUrl origin is not allowed'
    });
  });

  it('rejects localhost returnUrl origins in production', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    process.env.FOUNDATION_ENVIRONMENT = 'prod';

    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 2500,
        returnUrl: 'http://localhost:4173/donate?session_id={CHECKOUT_SESSION_ID}'
      }
    }));

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({
      error: 'returnUrl origin is not allowed'
    });
  });

  it('accepts localhost returnUrl origins outside production', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    process.env.FOUNDATION_ENVIRONMENT = 'staging';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_local', client_secret: 'cs_test_local_secret' })
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 2500,
        returnUrl: 'http://localhost:4173/donate?session_id={CHECKOUT_SESSION_ID}'
      }
    }));

    expect(response.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('returns checkout session status for embedded completion handling', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'cs_test_123',
        status: 'complete',
        payment_status: 'paid',
        customer_email: 'donor@example.com'
      })
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await handler(createApiGatewayEvent({
      method: 'GET',
      path: '/donations/checkout-session-status',
      queryStringParameters: {
        session_id: 'cs_test_123'
      }
    }));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      sessionId: 'cs_test_123',
      status: 'complete',
      paymentStatus: 'paid',
      customerEmail: 'donor@example.com',
      donationKind: 'standard',
      amountTotalCents: null
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('reports the donation kind from the session metadata, and treats an unknown kind as standard', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    const sessions = {
      cs_sponsor: { id: 'cs_sponsor', status: 'complete', payment_status: 'paid', amount_total: 25000, metadata: { donation_kind: 'sponsorship' } },
      cs_forward: { id: 'cs_forward', status: 'complete', payment_status: 'paid', amount_total: 500, metadata: { donation_kind: 'pay_it_forward' } },
      cs_odd: { id: 'cs_odd', status: 'complete', payment_status: 'paid', amount_total: 100, metadata: { donation_kind: 'garden_club' } }
    };
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: true,
      json: async () => sessions[String(url).split('/').pop()]
    })));

    const kindOf = async (sessionId) => {
      const response = await handler(createApiGatewayEvent({
        method: 'GET',
        path: '/donations/checkout-session-status',
        queryStringParameters: { session_id: sessionId }
      }));
      expect(response.statusCode).toBe(200);
      return JSON.parse(response.body);
    };

    expect(await kindOf('cs_sponsor')).toMatchObject({ donationKind: 'sponsorship', amountTotalCents: 25000 });
    expect(await kindOf('cs_forward')).toMatchObject({ donationKind: 'pay_it_forward', amountTotalCents: 500 });
    expect(await kindOf('cs_odd')).toMatchObject({ donationKind: 'standard' });
  });

  it('routes requests that arrive with the /web base-path prefix (shared custom domain)', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_test_prod', client_secret: 'cs_test_prod_secret' })
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await handler(createApiGatewayEvent({
      method: 'POST',
      path: '/web/donations/checkout-session',
      body: {
        mode: 'one_time',
        amountCents: 2500,
        returnUrl: 'https://oliviasgarden.org/donate?session_id={CHECKOUT_SESSION_ID}',
        donorName: 'Olivia Garden Donor'
      }
    }));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      clientSecret: 'cs_test_prod_secret',
      checkoutSessionId: 'cs_test_prod'
    });
  });
});
