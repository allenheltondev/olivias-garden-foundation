import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelSubscription } from './api';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn().mockResolvedValue({ tokens: { accessToken: 'access-token' } }),
}));

vi.mock('../config/amplify', () => ({ getApiEndpoint: () => 'https://api.example.com' }));

describe('cancelSubscription', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks the API to cancel as the signed-in user', async () => {
    const scheduled = {
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-08-04T12:00:00+00:00',
    };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(scheduled));
    vi.stubGlobal('fetch', fetchMock);

    await expect(cancelSubscription()).resolves.toEqual(scheduled);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/billing/cancel-subscription');
    expect(init.method).toBe('POST');
    expect(init.headers.get('Authorization')).toBe('Bearer access-token');
  });

  it('carries the status of a refusal, so the screen can explain it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: 'no_active_subscription' }, { status: 409 }))
    );

    await expect(cancelSubscription()).rejects.toMatchObject({
      message: 'no_active_subscription',
      statusCode: 409,
    });
  });
});
