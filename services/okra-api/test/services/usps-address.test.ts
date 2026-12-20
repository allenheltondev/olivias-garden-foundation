import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUspsLookup, getUspsLookup, resetUspsCache, uspsErrorCode } from '../../src/services/usps-address.mjs';

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
const query = { streetAddress: '100 Garden Lane', secondaryAddress: null, city: 'Austin', state: 'TX', ZIPCode: '78701' };
const token = reply(200, { access_token: 'tok-1', expires_in: '28799' });
const ok = { address: { streetAddress: '100 GARDEN LN', city: 'AUSTIN', state: 'TX', ZIPCode: '78701' }, additionalInfo: { DPVConfirmation: 'Y' } };

describe('USPS Addresses client', () => {
  beforeEach(() => resetUspsCache());

  it('gets a token once, reuses it, and sends only the fields it has', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(token).mockResolvedValue(reply(200, ok));
    const lookup = createUspsLookup({ clientId: 'id', clientSecret: 'secret' }, { fetchImpl });
    await lookup(query);
    expect(await lookup(query)).toEqual(ok);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ client_id: 'id', client_secret: 'secret', grant_type: 'client_credentials' });
    const url = new URL(fetchImpl.mock.calls[1][0]);
    expect(url.pathname).toBe('/addresses/v3/address');
    expect(url.searchParams.has('secondaryAddress')).toBe(false);
    expect(url.searchParams.get('state')).toBe('TX');
    expect(fetchImpl.mock.calls[2][1].headers.authorization).toBe('Bearer tok-1');
  });

  it('gets a new token once after a 401', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(token).mockResolvedValueOnce(reply(401, {}))
      .mockResolvedValueOnce(reply(200, { access_token: 'tok-2', expires_in: '28799' }))
      .mockResolvedValueOnce(reply(200, ok));
    await createUspsLookup({ clientId: 'id', clientSecret: 's' }, { fetchImpl })(query);
    expect(fetchImpl.mock.calls[3][1].headers.authorization).toBe('Bearer tok-2');
  });

  it('returns USPS address errors and throws for everything else', async () => {
    const notFound = { error: { code: '400', message: 'Address Not Found', errors: [{ code: '010005' }] } };
    const fetchImpl = vi.fn().mockResolvedValueOnce(token).mockResolvedValueOnce(reply(400, notFound))
      .mockResolvedValueOnce(reply(429, { error: { message: 'Too many requests' } }));
    const lookup = createUspsLookup({ clientId: 'id', clientSecret: 's' }, { fetchImpl });
    expect(await lookup(query)).toEqual({ errorCode: '010005' });
    await expect(lookup(query)).rejects.toThrow(/429/);
    expect(uspsErrorCode({ error: { code: '010006' } })).toBe('010006');
  });

  it.each([
    ['an unreadable body', { ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }],
    ['no address', reply(200, {})],
    ['no DPV result', reply(200, { address: { ZIPCode: '78701' }, additionalInfo: {} })],
    ['DPV Y without a ZIP Code', reply(200, { ...ok, address: { ...ok.address, ZIPCode: null } })],
    ['DPV D without a street', reply(200, { address: { ...ok.address, streetAddress: '' }, additionalInfo: { DPVConfirmation: 'D' } })],
  ])('throws on a 200 with %s', async (_, response) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(token).mockResolvedValueOnce(response);
    await expect(createUspsLookup({ clientId: 'id', clientSecret: 's' }, { fetchImpl })(query)).rejects.toThrow(/incomplete/);
  });

  it('accepts an undeliverable result without a full address', async () => {
    const undeliverable = { address: { streetAddress: '9 NOWHERE RD' }, additionalInfo: { DPVConfirmation: 'N' } };
    const fetchImpl = vi.fn().mockResolvedValueOnce(token).mockResolvedValueOnce(reply(200, undeliverable));
    expect(await createUspsLookup({ clientId: 'id', clientSecret: 's' }, { fetchImpl })(query)).toEqual(undeliverable);
  });

  it('throws when the token request fails', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(reply(401, { error: 'invalid_client' }));
    await expect(createUspsLookup({ clientId: 'id', clientSecret: 'bad' }, { fetchImpl })(query)).rejects.toThrow(/token/);
  });

  it('is off without credentials and while the parameter does not exist', async () => {
    expect(await getUspsLookup({ env: {} })).toBeNull();
    const missing = { send: vi.fn().mockRejectedValue({ name: 'ParameterNotFound' }) };
    expect(await getUspsLookup({ env: { USPS_CREDENTIALS_PARAMETER_NAME: '/p' }, ssm: missing })).toBeNull();
    const ssm = { send: vi.fn().mockResolvedValue({ Parameter: { Value: '{"clientId":"a","clientSecret":"b"}' } }) };
    expect(await getUspsLookup({ env: { USPS_CREDENTIALS_PARAMETER_NAME: '/p' }, ssm })).toBeTypeOf('function');
    expect(await getUspsLookup({ env: { USPS_CLIENT_ID: 'a', USPS_CLIENT_SECRET: 'b' } })).toBeTypeOf('function');
    const denied = { send: vi.fn().mockRejectedValue({ name: 'AccessDeniedException' }) };
    resetUspsCache();
    await expect(getUspsLookup({ env: { USPS_CREDENTIALS_PARAMETER_NAME: '/p' }, ssm: denied })).rejects.toMatchObject({ name: 'AccessDeniedException' });
  });
});
