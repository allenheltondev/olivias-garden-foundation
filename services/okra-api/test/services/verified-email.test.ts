import { afterEach, expect, it, vi } from 'vitest';
import { fetchContributorProfileFromAccessToken, getCognitoClient } from '../../src/services/cognito-auth.mjs';

afterEach(() => vi.restoreAllMocks());

it('matches verification to the same email returned by Cognito, never a fallback address', async () => {
  const send = vi.spyOn(getCognitoClient(), 'send');
  const payload = { sub: 'alice', email: 'old@example.org', name: 'Alice' };
  for (const flag of ['true', 'false', undefined]) {
    send.mockResolvedValueOnce({ UserAttributes: [
      { Name: 'email', Value: 'current@example.org' },
      { Name: 'email_verified', Value: flag }
    ] });
    const profile = await fetchContributorProfileFromAccessToken('token', payload);
    expect(profile.verifiedEmail).toBe(flag === 'true' ? 'current@example.org' : undefined);
  }
  send.mockResolvedValueOnce({ UserAttributes: [{ Name: 'email_verified', Value: 'true' }] });
  const missing = await fetchContributorProfileFromAccessToken('token', payload);
  expect(missing.verifiedEmail).toBeFalsy();
  send.mockRejectedValueOnce(new Error('offline'));
  const unavailable = await fetchContributorProfileFromAccessToken('token', payload);
  expect(unavailable.profileUnavailable).toBe(true);
  expect(unavailable.verifiedEmail).toBeUndefined();
});
