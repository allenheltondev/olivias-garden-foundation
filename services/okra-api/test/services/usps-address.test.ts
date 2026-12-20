import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUspsLookup, fromGoogle, getUspsLookup, resetUspsCache } from '../../src/services/usps-address.mjs';

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
const query = { streetAddress: '100 Garden Lane', secondaryAddress: null, city: 'Austin', state: 'TX', ZIPCode: '78701' };
const google = (uspsData: Record<string, unknown> = {}, standardizedAddress: Record<string, unknown> = {}) => ({
  result: {
    verdict: { addressComplete: true },
    uspsData: {
      standardizedAddress: { firstAddressLine: '100 GARDEN LN', city: 'AUSTIN', state: 'TX', zipCode: '78701', zipCodeExtension: '1234', ...standardizedAddress },
      dpvConfirmation: 'Y', dpvVacant: 'N', dpvCmra: 'N', carrierRoute: 'C001', ...uspsData,
    },
  },
});

describe('Google Address Validation lookup', () => {
  beforeEach(() => resetUspsCache());

  it('asks for CASS mode with the address components and the key in a header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(reply(200, google()));
    const result = await createUspsLookup({ apiKey: 'key-1' }, { fetchImpl })({ ...query, secondaryAddress: 'Apt 2' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://addressvalidation.googleapis.com/v1:validateAddress');
    expect(init.headers['x-goog-api-key']).toBe('key-1');
    expect(JSON.parse(init.body)).toEqual({
      address: { regionCode: 'US', addressLines: ['100 Garden Lane', 'Apt 2'], locality: 'Austin', administrativeArea: 'TX', postalCode: '78701' },
      enableUspsCass: true,
    });
    expect(result).toEqual({
      address: { streetAddress: '100 GARDEN LN', secondaryAddress: null, city: 'AUSTIN', state: 'TX', ZIPCode: '78701', ZIPPlus4: '1234' },
      additionalInfo: { DPVConfirmation: 'Y', DPVCMRA: 'N', vacant: 'N', noStat: null, noStatReason: null, carrierRoute: 'C001' },
    });
  });

  it('splits a unit off the standardized first line, or takes the second line', () => {
    expect(fromGoogle(google({}, { firstAddressLine: '111 8TH AVE FL 4' }))?.address)
      .toMatchObject({ streetAddress: '111 8TH AVE', secondaryAddress: 'FL 4' });
    expect(fromGoogle(google({}, { firstAddressLine: '100 GARDEN LN APT 1-2' }))?.address)
      .toMatchObject({ streetAddress: '100 GARDEN LN', secondaryAddress: 'APT 1-2' });
    expect(fromGoogle(google({}, { firstAddressLine: '100 GARDEN LN', secondAddressLine: 'APT 2' }))?.address)
      .toMatchObject({ streetAddress: '100 GARDEN LN', secondaryAddress: 'APT 2' });
    expect(fromGoogle(google({}, { firstAddressLine: 'PO BOX 123' }))?.address).toMatchObject({ streetAddress: 'PO BOX 123', secondaryAddress: null });
  });

  it('reports an address USPS did not run DPV on as unverified', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(reply(200, google({ dpvConfirmation: '' })));
    expect(await createUspsLookup({ apiKey: 'k' }, { fetchImpl })(query)).toEqual({ errorCode: 'unverified' });
  });

  it('throws when USPS processing was suspended, so nothing is saved and it retries', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(reply(200, google({ errorMessage: 'AMS API processing was terminated' })));
    await expect(createUspsLookup({ apiKey: 'k' }, { fetchImpl })(query)).rejects.toThrow(/suspended/);
  });

  it('keeps the no-stat flag and its reason', () => {
    expect(fromGoogle(google({ dpvNoStat: 'Y', dpvNoStatReasonCode: 5 }))?.additionalInfo)
      .toMatchObject({ noStat: 'Y', noStatReason: 5 });
  });

  it.each([
    ['an unreadable body', { ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }],
    ['no USPS data', reply(200, { result: { verdict: {} } })],
    ['DPV Y without a ZIP Code', reply(200, google({}, { zipCode: null }))],
    ['DPV D without a street', reply(200, google({ dpvConfirmation: 'D' }, { firstAddressLine: '' }))],
  ])('throws on a 200 with %s', async (_, response) => {
    const fetchImpl = vi.fn().mockResolvedValue(response);
    await expect(createUspsLookup({ apiKey: 'k' }, { fetchImpl })(query)).rejects.toThrow(/incomplete/);
  });

  it('accepts an undeliverable result without a full address', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(reply(200, google({ dpvConfirmation: 'N' }, { firstAddressLine: '9 NOWHERE RD', zipCode: null })));
    expect((await createUspsLookup({ apiKey: 'k' }, { fetchImpl })(query)).additionalInfo.DPVConfirmation).toBe('N');
  });

  it('throws on quota, auth and server errors so the event is retried', async () => {
    for (const [status, reason] of [[429, 'RESOURCE_EXHAUSTED'], [403, 'PERMISSION_DENIED'], [503, 'UNAVAILABLE']] as const) {
      const fetchImpl = vi.fn().mockResolvedValue(reply(status, { error: { code: status, status: reason } }));
      await expect(createUspsLookup({ apiKey: 'k' }, { fetchImpl })(query)).rejects.toThrow(new RegExp(`${status} ${reason}`));
    }
  });

  it('is off without a key and while the parameter does not exist', async () => {
    expect(await getUspsLookup({ env: {} })).toBeNull();
    const missing = { send: vi.fn().mockRejectedValue({ name: 'ParameterNotFound' }) };
    expect(await getUspsLookup({ env: { GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME: '/p' }, ssm: missing })).toBeNull();
    const ssm = { send: vi.fn().mockResolvedValue({ Parameter: { Value: 'key-1\n' } }) };
    expect(await getUspsLookup({ env: { GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME: '/p' }, ssm })).toBeTypeOf('function');
    expect(await getUspsLookup({ env: { GOOGLE_ADDRESS_VALIDATION_API_KEY: 'k' } })).toBeTypeOf('function');
    resetUspsCache();
    const denied = { send: vi.fn().mockRejectedValue({ name: 'AccessDeniedException' }) };
    await expect(getUspsLookup({ env: { GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME: '/p' }, ssm: denied })).rejects.toMatchObject({ name: 'AccessDeniedException' });
  });
});
