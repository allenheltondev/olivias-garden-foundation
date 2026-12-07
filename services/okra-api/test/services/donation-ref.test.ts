import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDonationRefKey, issueDonationRef, resetDonationRefKeyCache, signDonationRef } from '../../src/services/donation-ref.mjs';

describe('issueDonationRef', () => {
  it('issues a fresh, signed ref in the format web-api accepts', () => {
    const a = issueDonationRef('key-one');
    expect(a).toMatch(/^sr_[A-Za-z0-9_-]{24}\.[A-Za-z0-9_-]{22}$/);
    expect(issueDonationRef('key-one')).not.toBe(a);
    const nonce = a!.slice(3, 27);
    expect(signDonationRef(nonce, 'key-one')).toBe(a);
    expect(signDonationRef(nonce, 'key-two')).not.toBe(a);
  });

  it('matches the tag web-api computes for a known nonce and key', () => {
    // Same vector as services/web-api/test/seed-request-ref.test.mjs.
    expect(signDonationRef('AAAAAAAAAAAAAAAAAAAAAAAA', 'test-signing-key')).toBe('sr_AAAAAAAAAAAAAAAAAAAAAAAA.BK_TaqMINTaDiG8OPPeltB');
  });

  it('issues nothing without a key', () => {
    expect(issueDonationRef(undefined)).toBeUndefined();
  });
});

describe('getDonationRefKey', () => {
  beforeEach(() => resetDonationRefKeyCache());

  it('prefers SEED_REQUEST_REF_SIGNING_KEY', async () => {
    const client = { send: vi.fn() };
    expect(await getDonationRefKey({ env: { SEED_REQUEST_REF_SIGNING_KEY: 'local' }, client })).toBe('local');
    expect(client.send).not.toHaveBeenCalled();
  });

  it('reads the SSM parameter once per container and retries after a failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = { send: vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue({ Parameter: { Value: 'k' } }) };
    const env = { SEED_REQUEST_REF_SIGNING_PARAMETER_NAME: '/ogf/okra/staging/seed-request-ref-signing-key' };
    expect(await getDonationRefKey({ env, client })).toBeUndefined();
    expect(await getDonationRefKey({ env, client })).toBe('k');
    expect(await getDonationRefKey({ env, client })).toBe('k');
    expect(client.send).toHaveBeenCalledTimes(2);
    expect(client.send.mock.calls[0][0].input).toEqual({
      Name: env.SEED_REQUEST_REF_SIGNING_PARAMETER_NAME, WithDecryption: true
    });
  });
});
