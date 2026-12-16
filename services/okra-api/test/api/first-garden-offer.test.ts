import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { handler } from '../../src/handlers/api.mjs';
import { resolveOptionalContributor } from '../../src/services/auth.mjs';

vi.mock('../../src/services/auth.mjs', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/auth.mjs')>(),
  resolveOptionalContributor: vi.fn()
}));

const auth = vi.mocked(resolveOptionalContributor);
const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send');
const path = '/me/first-garden/seed-offer';
const invoke = (extra = {}) => handler({
  resource: '/{proxy+}', path, httpMethod: 'PUT', body: null,
  headers: { 'idempotency-key': 'turn-1', 'x-correlation-id': 'corr-1' },
  multiValueHeaders: {}, queryStringParameters: null, multiValueQueryStringParameters: null,
  pathParameters: null, stageVariables: null, isBase64Encoded: false,
  requestContext: { path, stage: 'api', requestId: 'req-1', identity: { sourceIp: '127.0.0.1' } }, ...extra
});
const grower = { sub: 'alice', verifiedEmail: ' Alice@Example.org ' };
const inputs = () => send.mock.calls.map(([command]) => command.input);

beforeEach(() => {
  process.env.SEED_REQUESTS_TABLE_NAME = 'requests';
  process.env.FIRST_GARDEN_OFFERS_TABLE_NAME = 'offers';
  send.mockReset().mockResolvedValue({});
  auth.mockResolvedValue({ ok: true, contributor: grower });
});

describe('first-garden seed offer', () => {
  it('requires authentication and refuses arbitrary email or identity input', async () => {
    auth.mockResolvedValueOnce({ ok: true, contributor: null });
    expect((await invoke()).statusCode).toBe(401);
    for (const extra of [{ headers: {} }, { body: '{"email":"other@example.org"}' }, { queryStringParameters: { sub: 'other' } }]) {
      expect((await invoke(extra)).statusCode).toBe(400);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('counts signed-in requests including waitlisted ones without reading private fields', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Count: 1 });
    const response = await invoke();
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-correlation-id']).toBe('corr-1');
    expect(JSON.parse(response.body)).toEqual({ decision: 'requested' });
    expect(inputs()[1]).toMatchObject({
      IndexName: 'contributorCognitoSub-createdAt-index', Select: 'COUNT',
      ExpressionAttributeValues: { ':sub': 'alice' }
    });
    expect(inputs()[1]).not.toHaveProperty('FilterExpression');
    expect(inputs()[2].Item).toEqual({ growerId: 'alice', turnId: 'turn-1', decision: 'requested' });
  });

  it('matches only guest rows by normalized verified email, including later pages', async () => {
    const cursor = { requestId: 'cursor' };
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Count: 0 })
      .mockResolvedValueOnce({ Count: 0, LastEvaluatedKey: cursor }).mockResolvedValueOnce({ Count: 1 });
    expect(JSON.parse((await invoke()).body)).toEqual({ decision: 'requested' });
    expect(inputs()[3]).toMatchObject({
      Select: 'COUNT', IndexName: 'email-createdAt-index', ExclusiveStartKey: cursor,
      FilterExpression: 'attribute_not_exists(contributorCognitoSub)',
      ExpressionAttributeValues: { ':email': 'alice@example.org' }
    });
  });

  it('does not search by unverified email and reserves only the invitation', async () => {
    auth.mockResolvedValueOnce({ ok: true, contributor: { sub: 'alice', email: 'other@example.org' } });
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Count: 0 });
    expect(JSON.parse((await invoke()).body)).toEqual({ decision: 'offer' });
    expect(inputs()).toHaveLength(3);
    expect(inputs()[2]).toMatchObject({
      TableName: 'offers', ConditionExpression: 'attribute_not_exists(growerId)',
      Item: { growerId: 'alice', turnId: 'turn-1', decision: 'offer' }
    });
  });

  it('replays a lost response and suppresses a later turn or concurrent session', async () => {
    const item = { Item: { turnId: 'turn-1', decision: 'offer' } };
    send.mockResolvedValueOnce(item).mockResolvedValueOnce(item);
    expect(JSON.parse((await invoke()).body)).toEqual({ decision: 'offer' });
    expect(JSON.parse((await invoke({ headers: { 'idempotency-key': 'next' } })).body)).toEqual({ decision: 'hidden' });
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Count: 1 })
      .mockRejectedValueOnce({ name: 'ConditionalCheckFailedException' })
      .mockResolvedValueOnce({ Item: { turnId: 'winner', decision: 'requested' } });
    expect(JSON.parse((await invoke()).body)).toEqual({ decision: 'hidden' });
  });

  it('does not guess when Cognito profile lookup fails and there is no signed-in match', async () => {
    auth.mockResolvedValueOnce({ ok: true, contributor: { sub: 'alice', profileUnavailable: true } });
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Count: 0 });
    expect((await invoke()).statusCode).toBe(503);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not consume the offer or expose request data on lookup failure', async () => {
    send.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('private@example.org'));
    const response = await invoke();
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('private');
    expect(send).toHaveBeenCalledTimes(2);
  });
});
