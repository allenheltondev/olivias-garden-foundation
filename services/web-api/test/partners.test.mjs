import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const queryMock = vi.fn();

vi.mock('pg', () => ({
  default: {
    Pool: class {
      query = queryMock;
    }
  }
}));

const { listPublicPartnerPins, listPublicPartners } = await import('../src/services/partners.mjs');
const { handler } = await import('../src/handlers/api.mjs');

const row = {
  id: 'a1', type: 'food_pantry', name: 'Example Pantry', city: 'Sampleton', region: 'TX', country: 'US',
  blurb: 'We share fresh food.', website_url: 'https://pantry.example', lat: 32.1, lng: -96.5,
  // Never expected from the view. The serializer must drop them anyway.
  contact_email: 'private@example.org', contact_phone: '555-0100', mailing_address: { line1: '1 Private St' }, notes: 'private note'
};
const publicItem = {
  id: 'a1', type: 'food_pantry', name: 'Example Pantry', city: 'Sampleton', region: 'TX', country: 'US',
  blurb: 'We share fresh food.', websiteUrl: 'https://pantry.example'
};

describe('public partners', () => {
  beforeEach(() => { process.env.DATABASE_URL = 'postgres://localhost/test'; });
  afterEach(() => { queryMock.mockReset(); });

  it('publishes only the allowlisted fields', async () => {
    queryMock.mockResolvedValue({ rows: [row] });
    expect(await listPublicPartners()).toEqual({ items: [publicItem] });
    expect(await listPublicPartnerPins()).toEqual({ items: [{ ...publicItem, lat: 32.1, lng: -96.5 }] });
  });

  it('reads only the public view, by the permission each surface needs', async () => {
    queryMock.mockResolvedValue({ rows: [] });
    await listPublicPartners();
    await listPublicPartnerPins();
    const [page, map] = queryMock.mock.calls.map(([sql]) => sql);
    expect(page).toMatch(/from public_partners where on_partners_page/);
    expect(page).not.toMatch(/\blat\b/);
    expect(map).toMatch(/from public_partners where on_map/);
  });

  it('is empty before the view exists, and rethrows anything else', async () => {
    queryMock.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: '42P01' }));
    expect(await listPublicPartners()).toEqual({ items: [] });
    queryMock.mockRejectedValueOnce(Object.assign(new Error('connection refused'), { code: '08006' }));
    await expect(listPublicPartners()).rejects.toThrow('connection refused');
  });

  it.each(['/partners', '/partners/map'])('serves GET %s', async (path) => {
    queryMock.mockResolvedValue({ rows: [row] });
    const response = await handler({
      version: '1.0', httpMethod: 'GET', path, resource: '/{proxy+}', headers: { 'x-correlation-id': 'corr-1' },
      multiValueHeaders: {}, queryStringParameters: null, multiValueQueryStringParameters: null,
      pathParameters: null, stageVariables: null, body: null, isBase64Encoded: false,
      requestContext: { httpMethod: 'GET', path, stage: 'api', requestId: 'r' }
    }, {});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Example Pantry');
    expect(response.body).not.toMatch(/private/i);
    expect(response.body).not.toContain('555-0100');
  });
});
