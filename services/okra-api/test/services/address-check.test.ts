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
  buildAddressQuery,
  checkSeedRequestAddress,
  evaluateAddressCheck,
  isCheckableRequest,
  normalizePostalCode
} from '../../src/services/address-check.mjs';

const NOW = new Date('2026-12-06T12:00:00Z');
const austin = { line1: '100 Garden Lane', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' };

function geocodeResult(overrides: Record<string, unknown> = {}, address: Record<string, unknown> = {}) {
  return {
    ResultItems: [{
      PlaceType: 'PointAddress',
      MatchScores: { Overall: 0.987 },
      Address: {
        Label: '100 Garden Ln, Austin, TX 78701-1234, United States',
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

describe('evaluateAddressCheck', () => {
  it('verifies a street-level match that agrees', () => {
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

  it('accepts a state written out in full', () => {
    expect(evaluateAddressCheck({ ...austin, region: 'Texas' }, geocodeResult(), NOW).status).toBe('verified');
  });

  it('flags a postal code that does not match', () => {
    const result = evaluateAddressCheck({ ...austin, postalCode: '10001' }, geocodeResult(), NOW);
    expect(result.status).toBe('mismatch');
    expect(result.issues).toEqual(['postal_code']);
  });

  it('flags a state that does not match', () => {
    const result = evaluateAddressCheck({ ...austin, region: 'CA' }, geocodeResult(), NOW);
    expect(result.status).toBe('mismatch');
    expect(result.issues).toContain('region');
  });

  it('notes a different city without calling it a mismatch', () => {
    const result = evaluateAddressCheck({ ...austin, city: 'Westlake' }, geocodeResult(), NOW);
    expect(result.status).toBe('verified');
    expect(result.issues).toEqual(['city']);
  });

  it('reports street_not_found when only the street or town matched', () => {
    const result = evaluateAddressCheck(austin, geocodeResult({ PlaceType: 'Street' }), NOW);
    expect(result.status).toBe('street_not_found');
    expect(result.issues).toEqual(['street']);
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
    const out = geocodeResult({}, { PostalCode: 'K1M', Locality: 'Ottawa', Region: { Code: 'ON', Name: 'Ontario' } });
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

  it('looks up a mailed request and saves the verdict', async () => {
    send.mockResolvedValueOnce({ Item: { requestId: 'r1', createdAt: 'x', fulfillmentMethod: 'mail', shippingAddress: austin } });
    send.mockResolvedValueOnce({});
    geocode.mockResolvedValue(geocodeResult());

    const verdict = await checkSeedRequestAddress('r1', deps);

    expect(verdict?.status).toBe('verified');
    expect(geocode).toHaveBeenCalledWith(buildAddressQuery(austin));
    const update = send.mock.calls[1][0].input;
    expect(update.Key).toEqual({ requestId: 'r1' });
    expect(update.ConditionExpression).toBe('attribute_exists(createdAt)');
    expect(update.ExpressionAttributeValues[':check']).toEqual(verdict);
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
