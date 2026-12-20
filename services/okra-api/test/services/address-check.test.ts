import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: vi.fn().mockImplementation(() => ({})) }));
vi.mock('@aws-sdk/lib-dynamodb', () => {
  class GetCommand { constructor(public input) {} }
  class UpdateCommand { constructor(public input) {} }
  return { DynamoDBDocumentClient: { from: () => ({ send: vi.fn() }) }, GetCommand, UpdateCommand };
});
vi.mock('@aws-sdk/client-geo-places', () => ({
  GeoPlacesClient: vi.fn().mockImplementation(() => ({})),
  GeocodeCommand: class { constructor(public input) {} }
}));

import {
  MIN_VERIFIED_SCORE,
  buildAddressQuery,
  buildUspsQuery,
  checkSeedRequestAddress,
  evaluateAddressCheck,
  evaluateUspsAddress,
  isCheckableRequest,
  normalizePostalCode,
  parseStreetLine
} from '../../src/services/address-check.mjs';
import { mailingFields } from '../../src/services/seed-mailing.mjs';

const NOW = new Date('2026-12-06T12:00:00Z');
const austin = { line1: '100 Garden Lane', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' };

function geocodeResult(overrides: Record<string, unknown> = {}, address: Record<string, unknown> = {}) {
  return {
    ResultItems: [{
      PlaceType: 'PointAddress',
      MatchScores: { Overall: 0.987 },
      Address: {
        Label: '100 Garden Ln, Austin, TX 78701-1234, United States',
        AddressNumber: '100',
        Street: 'Garden Ln',
        PostalCode: '78701-1234',
        Locality: 'Austin',
        Region: { Code: 'TX', Name: 'Texas' },
        ...address
      },
      ...overrides
    }]
  };
}

describe('buildAddressQuery', () => {
  it('sends the whole address as text, restricted to its country', () => {
    expect(buildAddressQuery({ ...austin, line2: 'Apt 2' })).toEqual({
      QueryText: '100 Garden Lane, Apt 2, Austin, TX 78701',
      Filter: { IncludeCountries: ['US'] }
    });
  });
});

describe('normalizePostalCode', () => {
  it('compares US ZIPs on five digits and Canadian codes without spaces', () => {
    expect(normalizePostalCode('78701-1234', 'US')).toBe('78701');
    expect(normalizePostalCode('k1a 0b1', 'CA')).toBe('K1A0B1');
  });
});

describe('parseStreetLine', () => {
  it('splits the house number from the street and drops the unit', () => {
    expect(parseStreetLine('100B Garden Lane, Apt 2')).toEqual({ number: '100B', street: 'Garden Lane' });
    expect(parseStreetLine('12-14 Elm St #3')).toEqual({ number: '12-14', street: 'Elm St' });
    expect(parseStreetLine('PO Box 12')).toEqual({ number: null, street: 'PO Box 12' });
  });
});

describe('evaluateAddressCheck', () => {
  it('verifies an exact point-address match', () => {
    expect(evaluateAddressCheck(austin, geocodeResult(), NOW)).toEqual({
      status: 'verified',
      issues: [],
      placeType: 'PointAddress',
      matchedAddress: '100 Garden Ln, Austin, TX 78701-1234, United States',
      matchedPostalCode: '78701-1234',
      matchScore: 0.99,
      checkedAt: '2026-12-06T12:00:00.000Z'
    });
  });

  it('accepts a state written out in full and street words spelled out', () => {
    expect(evaluateAddressCheck({ ...austin, region: 'Texas' }, geocodeResult(), NOW).status).toBe('verified');
    expect(evaluateAddressCheck({ ...austin, line1: '100 garden ln.' }, geocodeResult(), NOW).status).toBe('verified');
  });

  it('is a mismatch when the lookup lands on another house number in the same ZIP', () => {
    const result = evaluateAddressCheck({ ...austin, line1: '9999 Garden Lane' }, geocodeResult(), NOW);
    expect(result.status).toBe('mismatch');
    expect(result.issues).toEqual(['house_number']);
  });

  it('is a mismatch when the lookup lands on another street in the same ZIP', () => {
    const result = evaluateAddressCheck({ ...austin, line1: '100 Fake Street' }, geocodeResult(), NOW);
    expect(result.status).toBe('mismatch');
    expect(result.issues).toEqual(['street_name']);
  });

  it('does not take "Main St" for "Main Ave"', () => {
    const out = geocodeResult({}, { Street: 'Main Ave', Label: '100 Main Ave' });
    expect(evaluateAddressCheck({ ...austin, line1: '100 Main St' }, out, NOW).issues).toContain('street_name');
  });

  it('does not verify a street with a directional added or left out', () => {
    const north = geocodeResult({}, { Street: 'N Garden Ln' });
    for (const [line1, out] of [['100 Garden Lane', north], ['100 North Garden Lane', geocodeResult()]] as const) {
      const result = evaluateAddressCheck({ ...austin, line1 }, out, NOW);
      expect(result.status).toBe('uncertain');
      expect(result.issues).toEqual(['street_partial']);
    }
  });

  it('does not verify a street with its words reordered', () => {
    const out = geocodeResult({}, { Street: 'View Lake Rd' });
    const result = evaluateAddressCheck({ ...austin, line1: '100 Lake View Rd' }, out, NOW);
    expect(result.status).toBe('uncertain');
    expect(result.issues).toEqual(['street_partial']);
  });

  it('does not verify when the entered address has no house number', () => {
    const result = evaluateAddressCheck({ ...austin, line1: 'Garden Lane' }, geocodeResult(), NOW);
    expect(result.status).toBe('uncertain');
    expect(result.issues).toEqual(['unconfirmed']);
  });

  it('does not verify when the lookup reports no match score', () => {
    const result = evaluateAddressCheck(austin, geocodeResult({ MatchScores: undefined }), NOW);
    expect(result.status).toBe('uncertain');
    expect(result.issues).toEqual(['unconfirmed']);
    expect(result).not.toHaveProperty('matchScore');
  });

  it('flags a postal code or state that does not match', () => {
    expect(evaluateAddressCheck({ ...austin, postalCode: '10001' }, geocodeResult(), NOW)).toMatchObject({
      status: 'mismatch',
      issues: ['postal_code']
    });
    expect(evaluateAddressCheck({ ...austin, region: 'CA' }, geocodeResult(), NOW).issues).toContain('region');
  });

  it('calls an interpolated match uncertain, not verified', () => {
    const result = evaluateAddressCheck(austin, geocodeResult({ PlaceType: 'InterpolatedAddress' }), NOW);
    expect(result.status).toBe('uncertain');
    expect(result.issues).toEqual(['interpolated']);
  });

  it('calls a low match score uncertain', () => {
    const result = evaluateAddressCheck(austin, geocodeResult({ MatchScores: { Overall: MIN_VERIFIED_SCORE - 0.2 } }), NOW);
    expect(result.status).toBe('uncertain');
    expect(result.issues).toEqual(['low_score']);
  });

  it('calls it uncertain when the result lacks the number, postal code or state to compare', () => {
    for (const missing of [{ AddressNumber: undefined }, { PostalCode: undefined }, { Region: undefined }]) {
      const result = evaluateAddressCheck(austin, geocodeResult({}, missing), NOW);
      expect(result.status).toBe('uncertain');
      expect(result.issues).toEqual(['unconfirmed']);
    }
  });

  it('notes a different city without calling it a mismatch', () => {
    const result = evaluateAddressCheck({ ...austin, city: 'Westlake' }, geocodeResult(), NOW);
    expect(result.status).toBe('verified');
    expect(result.issues).toEqual(['city']);
  });

  it('reports street_not_found when only the street or town matched', () => {
    const result = evaluateAddressCheck(austin, geocodeResult({ PlaceType: 'Street' }, { AddressNumber: undefined }), NOW);
    expect(result.status).toBe('street_not_found');
    expect(result.issues).toEqual(['not_address_level']);
  });

  it('reports not_found when nothing matched', () => {
    expect(evaluateAddressCheck(austin, { ResultItems: [] }, NOW)).toEqual({
      status: 'not_found',
      issues: [],
      checkedAt: '2026-12-06T12:00:00.000Z'
    });
  });

  it('accepts a Canadian forward sortation area match', () => {
    const ottawa = { line1: '24 Sussex Dr', city: 'Ottawa', region: 'ON', postalCode: 'K1M 1M4', country: 'CA' };
    const out = geocodeResult({}, { AddressNumber: '24', Street: 'Sussex Drive', PostalCode: 'K1M', Locality: 'Ottawa', Region: { Code: 'ON', Name: 'Ontario' } });
    expect(evaluateAddressCheck(ottawa, out, NOW).status).toBe('verified');
  });
});

describe('isCheckableRequest', () => {
  it('applies only to mailed requests with an address', () => {
    expect(isCheckableRequest({ fulfillmentMethod: 'mail', shippingAddress: austin })).toBe(true);
    expect(isCheckableRequest({ fulfillmentMethod: 'in_person', shippingAddress: null })).toBe(false);
    expect(isCheckableRequest({ fulfillmentMethod: 'mail', shippingAddress: { country: 'US' } })).toBe(false);
  });
});

describe('checkSeedRequestAddress', () => {
  const send = vi.fn();
  const geocode = vi.fn();
  const deps = { docClient: { send }, geocode, tableName: 'seed-requests', now: () => NOW };

  beforeEach(() => {
    send.mockReset();
    geocode.mockReset();
  });

  it('skips checked or closed rows on resume and guards a concurrent check', async () => {
    const item = { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin };
    const options = { ...deps, onlyMissing: true, status: 'open' };
    for (const extra of [{ addressCheck: { status: 'verified' } }, { requestStatus: 'handled' }]) {
      send.mockResolvedValueOnce({ Item: { ...item, ...extra } });
      expect(await checkSeedRequestAddress('r1', options)).toBeNull();
    }
    expect(geocode).not.toHaveBeenCalled();
    geocode.mockResolvedValue(geocodeResult());
    send.mockResolvedValueOnce({ Item: item }).mockRejectedValueOnce({ name: 'ConditionalCheckFailedException' });
    expect(await checkSeedRequestAddress('r1', options)).toBeNull();
    expect(send.mock.calls[3][0].input.ConditionExpression).toContain('attribute_not_exists(#check)');
  });

  it('looks up a mailed request and saves the verdict', async () => {
    send.mockResolvedValueOnce({ Item: { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin } });
    send.mockResolvedValueOnce({});
    geocode.mockResolvedValue(geocodeResult());

    const verdict = await checkSeedRequestAddress('r1', deps);

    expect(verdict?.status).toBe('verified');
    expect(geocode).toHaveBeenCalledWith(buildAddressQuery(austin));
    // The event follows the write immediately; an eventually consistent read could miss the item.
    expect(send.mock.calls[0][0].input).toEqual({ TableName: 'seed-requests', Key: { requestId: 'r1' }, ConsistentRead: true });
    const update = send.mock.calls[1][0].input;
    expect(update.Key).toEqual({ requestId: 'r1' });
    expect(update.ConditionExpression).toBe('attribute_exists(createdAt) AND shippingAddress = :checkedAddress AND attribute_not_exists(bulkMailBatchId)');
    expect(update.ExpressionAttributeValues[':checkedAddress']).toEqual(austin);
    expect(update.ExpressionAttributeValues[':check']).toEqual(verdict);
  });

  it('discards a geocode if the mail house corrected the address during lookup', async () => {
    const current = { createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin };
    send.mockImplementation(async ({ input }) => {
      if (!input.UpdateExpression) return { Item: structuredClone(current) };
      expect(input.ExpressionAttributeValues[':checkedAddress']).toEqual(austin);
      if (input.ConditionExpression.includes('shippingAddress = :checkedAddress')
        && current.shippingAddress.line1 !== input.ExpressionAttributeValues[':checkedAddress'].line1) {
        throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      }
      throw new Error('stale verdict written');
    });
    geocode.mockImplementation(async () => {
      current.shippingAddress = { ...austin, line1: '99 New Street' };
      return geocodeResult();
    });
    expect(await checkSeedRequestAddress('r1', deps)).toBeNull();
  });

  it('skips in-person and missing requests without a lookup', async () => {
    send.mockResolvedValueOnce({ Item: { requestId: 'r2', createdAt: 'x', fulfillmentMethod: 'in_person' } });
    expect(await checkSeedRequestAddress('r2', deps)).toBeNull();
    send.mockResolvedValueOnce({});
    expect(await checkSeedRequestAddress('r3', deps)).toBeNull();
    expect(geocode).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('throws when the lookup fails, writing nothing, so the event is retried', async () => {
    send.mockResolvedValueOnce({ Item: { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin } });
    geocode.mockRejectedValue(Object.assign(new Error('throttled'), { name: 'ThrottlingException' }));
    await expect(checkSeedRequestAddress('r1', deps)).rejects.toThrow('throttled');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('ignores a request deleted between read and write', async () => {
    send.mockResolvedValueOnce({ Item: { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin } });
    send.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'ConditionalCheckFailedException' }));
    geocode.mockResolvedValue(geocodeResult());
    expect(await checkSeedRequestAddress('r1', deps)).toBeNull();
  });
});

describe('USPS address check', () => {
  const found = (address: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => ({
    address: { streetAddress: '100 GARDEN LN', secondaryAddress: null, city: 'AUSTIN', state: 'TX', ZIPCode: '78701', ZIPPlus4: '1234', ...address },
    additionalInfo: { DPVConfirmation: 'Y', DPVCMRA: 'N', vacant: 'N', carrierRoute: 'C001', ...info },
  });

  it('builds a query only when USPS can resolve it, with state codes and five-digit ZIPs', () => {
    expect(buildUspsQuery({ ...austin, region: 'Texas', postalCode: '78701-9999', line2: 'Apt 2' }))
      .toEqual({ streetAddress: '100 Garden Lane', secondaryAddress: 'Apt 2', city: 'Austin', state: 'TX', ZIPCode: '78701' });
    expect(buildUspsQuery({ ...austin, region: 'Nowhere' })).toBeNull();
    expect(buildUspsQuery({ ...austin, city: '', postalCode: '' })).toBeNull();
  });

  it('verifies a deliverable address that matches what was entered, keeping ZIP+4', () => {
    const verdict = evaluateUspsAddress({ ...austin, region: 'Texas' }, found(), NOW);
    expect(verdict).toMatchObject({ provider: 'usps', status: 'verified', issues: [], matchedPostalCode: '78701-1234', usps: { dpv: 'Y' } });
    expect(verdict).not.toHaveProperty('matchedComponents');
    expect(mailingFields({ fulfillmentMethod: 'mail', shippingAddress: austin, addressCheck: verdict }))
      .toMatchObject({ batchTier: 'ready', mailingAddress: { postalCode: '78701-1234' } });
  });

  it('carries the USPS correction for a deliverable address that differs', () => {
    const verdict = evaluateUspsAddress({ ...austin, postalCode: '78702' }, found({ streetAddress: '100 N GARDEN LN' }), NOW);
    expect(verdict.status).toBe('mismatch');
    expect(verdict.issues).toEqual(expect.arrayContaining(['postal_code', 'street_partial']));
    expect(verdict.matchedComponents).toEqual({ line1: '100 N GARDEN LN', line2: '', city: 'AUSTIN', region: 'TX', postalCode: '78701-1234' });
    expect(mailingFields({ fulfillmentMethod: 'mail', shippingAddress: austin, addressCheck: verdict }))
      .toMatchObject({ batchTier: 'corrected', mailingAddressSource: 'matched', mailingAddress: { line1: '100 N GARDEN LN' } });
  });

  it.each([
    [{ DPVConfirmation: 'D' }, 'unit_missing'],
    [{ DPVConfirmation: 'S' }, 'unit_unconfirmed'],
    [{ vacant: 'Y' }, 'vacant'],
  ])('leaves a known building with an unconfirmed delivery point uncertain and uncorrected (%o)', (info, issue) => {
    const verdict = evaluateUspsAddress(austin, found({}, info), NOW);
    expect(verdict).toMatchObject({ status: 'uncertain', matchedComponents: null });
    expect(verdict.issues).toContain(issue);
    expect(mailingFields({ fulfillmentMethod: 'mail', shippingAddress: austin, addressCheck: verdict }).batchTier).toBe('risky');
  });

  it('reports undeliverable, unresolvable and ambiguous addresses', () => {
    expect(evaluateUspsAddress(austin, found({}, { DPVConfirmation: 'N' }), NOW)).toMatchObject({ status: 'not_found', issues: ['undeliverable'] });
    expect(evaluateUspsAddress(austin, { errorCode: '010005' }, NOW)).toMatchObject({ status: 'not_found', issues: [] });
    expect(evaluateUspsAddress(austin, { errorCode: '010006' }, NOW))
      .toMatchObject({ status: 'uncertain', issues: ['multiple_matches'], matchedComponents: null });
  });

  it('uses USPS for US addresses and Amazon Location otherwise', async () => {
    const send = vi.fn().mockResolvedValue({});
    const geocode = vi.fn().mockResolvedValue(geocodeResult());
    const uspsLookup = vi.fn().mockResolvedValue(found());
    const deps = { docClient: { send }, geocode, uspsLookup, tableName: 'seed-requests', now: () => NOW };
    const item = { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin };
    send.mockResolvedValueOnce({ Item: item });
    expect(await checkSeedRequestAddress('r1', deps)).toMatchObject({ provider: 'usps', status: 'verified' });
    expect(uspsLookup).toHaveBeenCalledWith(buildUspsQuery(austin));
    expect(geocode).not.toHaveBeenCalled();

    send.mockResolvedValueOnce({ Item: { ...item, shippingAddress: { ...austin, country: 'CA', region: 'ON' } } });
    await checkSeedRequestAddress('r1', deps);
    send.mockResolvedValueOnce({ Item: item });
    await checkSeedRequestAddress('r1', { ...deps, uspsLookup: null });
    expect(uspsLookup).toHaveBeenCalledTimes(1);
    expect(geocode).toHaveBeenCalledTimes(2);
  });

  it('throws when USPS fails, so the event is retried and nothing is written', async () => {
    const send = vi.fn().mockResolvedValueOnce({ Item: { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin } });
    const uspsLookup = vi.fn().mockRejectedValue(new Error('USPS address lookup failed (429)'));
    await expect(checkSeedRequestAddress('r1', { docClient: { send }, geocode: vi.fn(), uspsLookup, tableName: 't' })).rejects.toThrow(/429/);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
