import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ddbSendMock } = vi.hoisted(() => ({
  ddbSendMock: vi.fn()
}));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn().mockImplementation(() => ({}))
}));

vi.mock('@aws-sdk/lib-dynamodb', async () => {
  const actual = await vi.importActual('@aws-sdk/lib-dynamodb');
  return {
    ...actual,
    DynamoDBDocumentClient: { from: () => ({ send: ddbSendMock }) }
  };
});

const { handler } = await import('../src/handlers/consumer.mjs');

function donationEvent(overrides = {}) {
  return {
    id: 'event-id-1',
    source: 'ogf.donations',
    'detail-type': 'donation.completed',
    time: '2026-04-27T15:00:00Z',
    detail: {
      mode: 'one_time',
      amountCents: 5000,
      currency: 'usd',
      donorName: 'Olivia',
      donorEmail: 'olivia@example.com',
      anonymous: false,
      correlationId: 'corr-1',
      ...overrides
    }
  };
}

describe('consumer handler', () => {
  let fetchMock;

  beforeEach(() => {
    ddbSendMock.mockReset();
    process.env.ACTIVITY_EVENTS_TABLE_NAME = 'test-activity-events';
    process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.test/general';
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.SLACK_WEBHOOK_URL;
    delete process.env.CONTACT_SLACK_WEBHOOK_URL;
    delete process.env.ACTIVITY_EVENTS_TABLE_NAME;
  });

  it('stores a budget alert under its month and threshold, so a republished alert posts once (#455)', async () => {
    const alert = (id) => ({
      id,
      source: 'okra.seed-requests',
      'detail-type': 'seed-budget.threshold-crossed',
      time: '2026-12-11T07:00:00Z',
      detail: { alertId: '2026-12#075', budgetMonth: '2026-12', thresholdPercent: 75, basis: ['committed'], occurredAt: '2026-12-11T06:00:00.000Z' }
    });
    const stored = new Set();
    ddbSendMock.mockImplementation(async (command) => {
      const { sk } = command.input.Item;
      if (stored.has(sk)) throw Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' });
      stored.add(sk);
      return {};
    });

    await handler(alert('event-a'));
    await handler(alert('event-b'));

    expect([...stored]).toEqual(['2026-12-11T06:00:00.000Z#okra-seed-budget-alert#2026-12#075']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('persists the event to DynamoDB and forwards a Slack notification', async () => {
    ddbSendMock.mockResolvedValue({});

    await handler(donationEvent());

    expect(ddbSendMock).toHaveBeenCalledTimes(1);
    const putItem = ddbSendMock.mock.calls[0][0].input.Item;
    expect(putItem.pk).toBe('ACTIVITY');
    expect(putItem.sk).toBe('2026-04-27T15:00:00Z#event-id-1');
    expect(putItem.eventId).toBe('event-id-1');
    expect(putItem.source).toBe('ogf.donations');
    expect(putItem.detailType).toBe('donation.completed');
    expect(putItem.summary).toContain('One-time donation');
    expect(putItem.expiresAt).toBeGreaterThan(Math.floor(Date.parse('2026-04-27T15:00:00Z') / 1000));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://hooks.slack.test/general');
  });

  it('routes contact events to the dedicated contact Slack webhook when configured', async () => {
    process.env.CONTACT_SLACK_WEBHOOK_URL = 'https://hooks.slack.test/contact';
    ddbSendMock.mockResolvedValue({});

    await handler({
      id: 'contact-1',
      source: 'ogf.contact',
      'detail-type': 'org-inquiry.received',
      time: '2026-04-27T16:00:00Z',
      detail: { contactName: 'Jordan', email: 'jordan@example.com', orgName: 'Harvest House' }
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://hooks.slack.test/contact');
  });

  it('records each seed request without posting to Slack', async () => {
    ddbSendMock.mockResolvedValue({});
    await handler({
      id: 'seed-1',
      source: 'okra.seed-requests',
      'detail-type': 'seed-request.created',
      time: '2026-04-27T15:00:00Z',
      detail: { name: 'Olivia', fulfillmentMethod: 'mail' }
    });

    expect(ddbSendMock.mock.calls[0][0].input.Item.summary).toBe('New seed request from Olivia');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  function digestEvent(id = 'digest-1') {
    return {
      id,
      source: 'okra.seed-requests',
      'detail-type': 'seed-request.digest',
      detail: {
        windowStart: '2026-04-26T21:00:00.000Z', windowEnd: '2026-04-27T14:00:00.000Z',
        newRequests: 8, openBacklog: 32, unknownReferrer: 3,
        topReferrers: [{ host: 'google.com', count: 5 }]
      }
    };
  }

  function conditionalFailure() {
    return Object.assign(new Error('conditional check failed'), { name: 'ConditionalCheckFailedException' });
  }

  it('retries a failed Slack delivery even when the digest Activity row already exists', async () => {
    ddbSendMock
      .mockResolvedValueOnce({}) // first Activity write
      .mockResolvedValueOnce({ Attributes: { attempts: 1 } })
      .mockResolvedValueOnce({}) // mark pending
      .mockRejectedValueOnce(conditionalFailure()) // duplicate Activity write
      .mockResolvedValueOnce({ Attributes: { attempts: 2 } })
      .mockResolvedValueOnce({}) // mark sent
      .mockRejectedValueOnce(conditionalFailure()) // another duplicate Activity write
      .mockRejectedValueOnce(conditionalFailure()); // no claim for sent state
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce({ ok: true });

    await expect(handler(digestEvent())).rejects.toThrow('HTTP 503');
    await handler(digestEvent('eventbridge-retry'));
    await handler(digestEvent('republish-after-success'));

    const calls = ddbSendMock.mock.calls.map(([call]) => call.input);
    expect(calls[0].Item.sk).toBe(calls[3].Item.sk);
    expect(calls[1].Key).toEqual({ pk: 'NOTIFICATION_DELIVERY', sk: 'okra-seed-digest#2026-04-27T14:00:00.000Z' });
    expect(calls[1].ConditionExpression).toContain('leaseUntil <= :now');
    expect(calls[1].ExpressionAttributeValues[':max']).toBe(3);
    expect(calls[2].ExpressionAttributeValues[':state']).toBe('pending');
    expect(calls[5].ExpressionAttributeValues[':state']).toBe('sent');
    expect(calls[5].ExpressionAttributeValues[':lease']).toBe(calls[4].ExpressionAttributeValues[':lease']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).text).toContain('New requests: *8*');
  });

  it('marks the last ambiguous webhook failure terminal, without exposing its HTTP error', async () => {
    ddbSendMock
      .mockRejectedValueOnce(conditionalFailure())
      .mockResolvedValueOnce({ Attributes: { attempts: 3 } })
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(conditionalFailure())
      .mockRejectedValueOnce(conditionalFailure());
    fetchMock.mockRejectedValue(new Error('sensitive transport detail'));

    await expect(handler(digestEvent())).rejects.toThrow('Slack digest delivery outcome unknown');
    expect(ddbSendMock.mock.calls[2][0].input.ExpressionAttributeValues[':state']).toBe('failed');
    await handler(digestEvent('duplicate-terminal'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('skips DDB write and Slack for events with no registered renderer', async () => {
    await handler({
      id: 'evt-noop',
      source: 'okra.submissions',
      'detail-type': 'submission.edit_submitted',
      time: '2026-04-27T15:00:00Z',
      detail: {}
    });

    expect(ddbSendMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips Slack on duplicate delivery (ConditionalCheckFailed) to keep notifications idempotent', async () => {
    const conditionalError = new Error('conditional check failed');
    conditionalError.name = 'ConditionalCheckFailedException';
    ddbSendMock.mockRejectedValue(conditionalError);

    await handler(donationEvent());

    expect(ddbSendMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rethrows unexpected DDB errors so EventBridge can retry into the DLQ', async () => {
    const transientError = new Error('throttled');
    transientError.name = 'ProvisionedThroughputExceededException';
    ddbSendMock.mockRejectedValue(transientError);

    await expect(handler(donationEvent())).rejects.toThrow('throttled');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('discards malformed events missing source/detail-type/id', async () => {
    await handler({ source: 'ogf.donations', detail: {} });
    expect(ddbSendMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
