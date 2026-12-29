import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelSubscription } from './api';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn().mockResolvedValue({ tokens: { accessToken: 'token-1' } }),
}));
vi.mock('../config/amplify', () => ({ getApiEndpoint: () => 'https://api.test/api' }));

const fetchMock = vi.fn();

describe('cancelSubscription', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('posts to the billing API as the signed-in grower', async () => {
    const scheduled = {
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2027-01-15T12:00:00+00:00',
    };
    fetchMock.mockResolvedValue(Response.json(scheduled));

    await expect(cancelSubscription()).resolves.toEqual(scheduled);

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/api/billing/cancel-subscription');
    expect(options.method).toBe('POST');
    expect(options.headers.get('Authorization')).toBe('Bearer token-1');
  });

  it('reports the status when there is nothing to cancel', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'no_active_subscription' }, { status: 409 }));

    await expect(cancelSubscription()).rejects.toMatchObject({ statusCode: 409 });
  });
});
