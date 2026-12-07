import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSubmissionContext, getIpHashKey, hashIp, networkPrefix, resetIpHashKeyCache } from '../../src/services/submission-context.mjs';

describe('networkPrefix', () => {
  it('keeps the /24 of an IPv4 address', () => {
    expect(networkPrefix('203.0.113.77')).toBe('203.0.113.0/24');
  });

  it('keeps the /48 of an IPv6 address, expanding ::', () => {
    expect(networkPrefix('2001:db8::1')).toBe('2001:db8:0::/48');
    expect(networkPrefix('2001:0DB8:00a1:1234::9')).toBe('2001:db8:a1::/48');
  });

  it('treats IPv4-mapped IPv6 as IPv4', () => {
    expect(networkPrefix('::ffff:198.51.100.4')).toBe('198.51.100.0/24');
  });

  it('returns undefined for anything else', () => {
    expect(networkPrefix('unknown')).toBeUndefined();
    expect(networkPrefix(undefined)).toBeUndefined();
  });
});

describe('hashIp', () => {
  it('is stable for one key and differs between keys', () => {
    const a = hashIp('203.0.113.77', 'key-one');
    expect(a).toMatch(/^[0-9a-f]{24}$/);
    expect(hashIp('203.0.113.77', 'key-one')).toBe(a);
    expect(hashIp('203.0.113.77', 'key-two')).not.toBe(a);
    expect(hashIp('203.0.113.78', 'key-one')).not.toBe(a);
  });

  it('never hashes without a key or a valid IP', () => {
    expect(hashIp('203.0.113.77', '')).toBeUndefined();
    expect(hashIp('unknown', 'key')).toBeUndefined();
  });
});

describe('buildSubmissionContext', () => {
  const event = {
    requestContext: { identity: { sourceIp: '203.0.113.77' } },
    headers: { 'user-agent': 'Mozilla/5.0 (iPhone)', 'CloudFront-Viewer-Country': 'us' }
  };

  it('combines server-seen and browser-reported fields, never the raw IP', () => {
    const context = buildSubmissionContext(
      event,
      { referrer: 'https://chatgpt.com', landingPage: '/okra/free-okra-seeds', utmSource: 'chatgpt.com', submittedFrom: '/okra' },
      'secret'
    );
    expect(context).toEqual({
      ipHash: hashIp('203.0.113.77', 'secret'),
      ipNetwork: '203.0.113.0/24',
      ipCountry: 'US',
      userAgent: 'Mozilla/5.0 (iPhone)',
      referrer: 'https://chatgpt.com',
      landingPage: '/okra/free-okra-seeds',
      submittedFrom: '/okra',
      utmSource: 'chatgpt.com'
    });
    expect(JSON.stringify(context)).not.toContain('203.0.113.77');
  });

  it('drops blank values and clips long user agents', () => {
    const context = buildSubmissionContext(
      { headers: { 'User-Agent': 'x'.repeat(1000) } },
      { referrer: '   ', utmSource: '' },
      undefined
    );
    expect(context).toEqual({ userAgent: 'x'.repeat(400) });
  });

  it('is undefined when there is nothing to record', () => {
    expect(buildSubmissionContext({}, undefined, 'secret')).toBeUndefined();
  });
});

describe('getIpHashKey', () => {
  beforeEach(() => resetIpHashKeyCache());

  it('prefers SEED_REQUEST_IP_HASH_KEY and needs no secret', async () => {
    const client = { send: vi.fn() };
    expect(await getIpHashKey({ env: { SEED_REQUEST_IP_HASH_KEY: 'local' }, client })).toBe('local');
    expect(client.send).not.toHaveBeenCalled();
  });

  it('reads the SSM parameter once per container', async () => {
    const client = { send: vi.fn().mockResolvedValue({ Parameter: { Value: 'from-parameter' } }) };
    const env = { SEED_REQUEST_IP_HASH_PARAMETER_NAME: '/ogf/okra/staging/seed-request-ip-hash-key' };
    expect(await getIpHashKey({ env, client })).toBe('from-parameter');
    expect(await getIpHashKey({ env, client })).toBe('from-parameter');
    expect(client.send).toHaveBeenCalledOnce();
    expect(client.send.mock.calls[0][0].input).toEqual({ Name: '/ogf/okra/staging/seed-request-ip-hash-key', WithDecryption: true });
  });

  it('returns undefined without throwing when the SSM parameter cannot be read, and retries next time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = { send: vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue({ Parameter: { Value: 'k' } }) };
    const env = { SEED_REQUEST_IP_HASH_PARAMETER_NAME: '/ogf/okra/staging/seed-request-ip-hash-key' };
    expect(await getIpHashKey({ env, client })).toBeUndefined();
    expect(await getIpHashKey({ env, client })).toBe('k');
  });

  it('returns undefined when nothing is configured', async () => {
    expect(await getIpHashKey({ env: {} })).toBeUndefined();
  });
});
