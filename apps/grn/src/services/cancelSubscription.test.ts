import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelSubscription } from './api';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn().mockResolvedValue({ tokens: { accessToken: 'session-token' } }),
}));
vi.mock('../config/amplify', () => ({ getApiEndpoint: () => 'https://api.example.org/grn' }));

const mockFetch = vi.fn();

describe('cancelSubscription', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts as the signed-in grower and returns when the plan ends', async () => {
    const scheduled = {
      status: 'cancel_scheduled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2027-01-12T00:00:00+00:00',
    };
    mockFetch.mockResolvedValue(Response.json(scheduled));

    await expect(cancelSubscription()).resolves.toEqual(scheduled);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.example.org/grn/billing/cancel-subscription');
    expect(init.method).toBe('POST');
    expect(init.headers.get('Authorization')).toBe('Bearer session-token');
  });

  it('surfaces a 409 when there is nothing to cancel', async () => {
    mockFetch.mockResolvedValue(Response.json({ error: 'no_active_subscription' }, { status: 409 }));

    await expect(cancelSubscription()).rejects.toMatchObject({
      name: 'ApiError',
      message: 'no_active_subscription',
      statusCode: 409,
    });
  });
});
