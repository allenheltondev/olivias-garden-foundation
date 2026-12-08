import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSend, mockEventBridgeSend } = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockEventBridgeSend: vi.fn()
}));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn().mockImplementation(() => ({}))
}));

vi.mock('@aws-sdk/lib-dynamodb', () => {
  class TransactWriteCommand {
    input;
    constructor(input) {
      this.input = input;
    }
  }

  class UpdateCommand {
    input;
    constructor(input) {
      this.input = input;
    }
  }

  return {
    DynamoDBDocumentClient: { from: () => ({ send: mockSend }) },
    TransactWriteCommand,
    UpdateCommand
  };
});

vi.mock('@aws-sdk/client-eventbridge', async () => {
  const { PutEventsCommand } = await vi.importActual<typeof import('@aws-sdk/client-eventbridge')>(
    '@aws-sdk/client-eventbridge'
  );
  return {
    EventBridgeClient: class {
      send = mockEventBridgeSend;
    },
    PutEventsCommand
  };
});

import { createSeedRequest, publishSeedRequestCreatedEvent } from '../../src/services/seed-requests.mjs';

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SEED_REQUESTS_TABLE_NAME = 'test-seed-requests';
  mockSend.mockResolvedValue({});
  mockEventBridgeSend.mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
});

describe('createSeedRequest', () => {
  it('stores a request exactly as before while the waitlist is off (#455)', async () => {
    const request = { name: 'Pat Grower', email: 'pat@example.com', fulfillmentMethod: 'mail', shippingAddress: { line1: '1 Main', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' } };
    await createSeedRequest(request, null, undefined, { donationRef: 'sr_nonce.tag' });
    const item = mockSend.mock.calls[0][0].input.TransactItems[0].Put.Item;
    expect(item).not.toHaveProperty('requestStatus');
    expect(item).not.toHaveProperty('waitlistedAt');
  });

  it('starts a request waitlisted, recording the settings version, when the waitlist is on (#455)', async () => {
    const request = { name: 'Pat Grower', email: 'pat@example.com', fulfillmentMethod: 'mail', shippingAddress: { line1: '1 Main', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' } };
    const created = await createSeedRequest(request, null, undefined, { waitlistSettingsVersion: 3 });
    const tx = mockSend.mock.calls[0][0].input.TransactItems;
    expect(tx[0].Put.Item).toMatchObject({ requestStatus: 'waitlisted', waitlistedAt: created.createdAt, waitlistSettingsVersion: 3 });
    // Still counted as a request received, and still guarded against duplicates.
    expect(tx[0].Put.ConditionExpression).toBe('attribute_not_exists(requestId)');
    expect(tx[1].Update.Key.requestId).toBe('stats#seed-requests');
  });

  it('stores the donationRef it is given and none without one', async () => {
    const request = { name: 'Pat Grower', email: 'pat@example.com', fulfillmentMethod: 'in_person', visitDetails: { approach: 'scheduled' } };
    const created = await createSeedRequest(request, null, undefined, { donationRef: 'sr_nonce.tag' });
    expect(mockSend.mock.calls[0][0].input.TransactItems[0].Put.Item.donationRef).toBe('sr_nonce.tag');
    expect(created.donationRef).toBe('sr_nonce.tag');

    await createSeedRequest(request, null, undefined);
    expect(mockSend.mock.calls[1][0].input.TransactItems[0].Put.Item).not.toHaveProperty('donationRef');
  });

  it('keeps the donationRef out of the seed-request.created event', async () => {
    await publishSeedRequestCreatedEvent(
      { requestId: 'r1', createdAt: 'now', name: 'Pat', email: 'pat@example.com', fulfillmentMethod: 'mail', donationRef: 'sr_secretsecretsecretsecret' },
      'corr'
    );
    expect(mockEventBridgeSend.mock.calls[0][0].input.Entries[0].Detail).not.toContain('sr_secret');
  });

  it('omits contributorCognitoSub for anonymous requests', async () => {
    await createSeedRequest(
      {
        name: 'Olivia Helton',
        email: 'olivia@example.com',
        fulfillmentMethod: 'mail',
        shippingAddress: {
          line1: '100 Garden Lane',
          city: 'Austin',
          region: 'TX',
          postalCode: '73301',
          country: 'US'
        }
      },
      null
    );

    expect(mockSend).toHaveBeenCalledOnce();
    const command = mockSend.mock.calls[0][0];
    const putItem = command.input.TransactItems[0].Put.Item;
    expect(putItem).not.toHaveProperty('contributorCognitoSub');
    expect(command.input.TransactItems[1].Update.Key).toEqual({ requestId: 'stats#seed-requests' });
  });

  it('stores contributorCognitoSub for authenticated requests', async () => {
    await createSeedRequest(
      {
        name: 'Olivia Helton',
        email: 'olivia@example.com',
        fulfillmentMethod: 'in_person'
      },
      { sub: 'cog-123' }
    );

    const command = mockSend.mock.calls[0][0];
    const putItem = command.input.TransactItems[0].Put.Item;
    expect(putItem.contributorCognitoSub).toBe('cog-123');
    expect(command.input.TransactItems[1].Update.UpdateExpression).toContain('ADD #count :one');
  });
});

describe('createSeedRequest submission context', () => {
  it('stores the submission context when given and omits it otherwise', async () => {
    const payload = { name: 'Olivia Helton', email: 'olivia@example.com', fulfillmentMethod: 'in_person' };
    await createSeedRequest(payload, null, { ipNetwork: '203.0.113.0/24', referrer: 'https://chatgpt.com' });
    expect(mockSend.mock.calls[0][0].input.TransactItems[0].Put.Item.submissionContext).toEqual({
      ipNetwork: '203.0.113.0/24',
      referrer: 'https://chatgpt.com'
    });

    await createSeedRequest(payload, null, undefined);
    expect(mockSend.mock.calls[1][0].input.TransactItems[0].Put.Item).not.toHaveProperty('submissionContext');
  });
});

describe('createSeedRequest normalization', () => {
  it('title-cases the name and address before storing', async () => {
    await createSeedRequest(
      {
        name: '  JANE   q. gardener ',
        email: ' Jane@Example.COM ',
        fulfillmentMethod: 'mail',
        shippingAddress: {
          line1: '123 okra LANE',
          line2: 'apt 4b',
          city: 'new braunfels',
          region: 'tx',
          postalCode: '78130',
          country: 'US'
        }
      },
      null
    );

    const item = mockSend.mock.calls[0][0].input.TransactItems[0].Put.Item;
    expect(item.name).toBe('Jane Q. Gardener');
    expect(item.email).toBe('jane@example.com');
    expect(item.shippingAddress).toEqual({
      line1: '123 Okra Lane',
      line2: 'Apt 4B',
      city: 'New Braunfels',
      region: 'TX',
      postalCode: '78130',
      country: 'US'
    });
  });
});

describe('createSeedRequest map consent', () => {
  const mailPayload = {
    name: 'Olivia Helton',
    email: 'olivia@example.com',
    fulfillmentMethod: 'mail',
    shippingAddress: { line1: '100 Garden Lane', city: 'Austin', region: 'TX', postalCode: '73301', country: 'US' }
  };

  function storedItem() {
    return mockSend.mock.calls[0][0].input.TransactItems[0].Put.Item;
  }

  it('defaults to an anonymous pin, records the map notice version, and starts at version 0', async () => {
    await createSeedRequest(mailPayload, null);
    expect(storedItem()).toMatchObject({ showOnMap: false, mapDisclosure: 'anonymous-pin-v2', statusVersion: 0 });
    expect(storedItem()).not.toHaveProperty('showOnMapConsentedAt');
  });

  it('records an explicit opt-in with when it was given', async () => {
    await createSeedRequest({ ...mailPayload, showOnMap: true }, null);
    const item = storedItem();
    expect(item.showOnMap).toBe(true);
    expect(item.showOnMapConsentedAt).toBe(item.createdAt);
  });

  it('stores how the requester heard about us when provided', async () => {
    await createSeedRequest({ ...mailPayload, heardAboutUs: 'event' }, null);
    expect(storedItem().heardAboutUs).toBe('event');
  });

  it('ignores the opt-in for in-person requests', async () => {
    await createSeedRequest({ name: 'Sam', email: 'sam@example.com', fulfillmentMethod: 'in_person', showOnMap: true }, null);
    expect(storedItem().showOnMap).toBe(false);
    expect(storedItem()).not.toHaveProperty('mapDisclosure');
  });
});

describe('publishSeedRequestCreatedEvent', () => {
  it('emits an EventBridge event without contributor identifiers', async () => {
    await publishSeedRequestCreatedEvent(
      {
        requestId: 'req-1',
        createdAt: '2026-04-27T12:00:00.000Z',
        name: 'Olivia Helton',
        email: 'olivia@example.com',
        fulfillmentMethod: 'mail',
        shippingAddress: {
          line1: '100 Garden Lane',
          city: 'Austin',
          region: 'TX',
          postalCode: '73301',
          country: 'US'
        },
        contributorCognitoSub: 'cog-123'
      },
      'corr-seed'
    );

    expect(mockEventBridgeSend).toHaveBeenCalledOnce();
    const command = mockEventBridgeSend.mock.calls[0][0];
    const entry = command.input.Entries[0];
    expect(entry.Source).toBe('okra.seed-requests');
    expect(entry.DetailType).toBe('seed-request.created');
    const detail = JSON.parse(entry.Detail);
    expect(detail.name).toBe('Olivia Helton');
    expect(detail).not.toHaveProperty('contributorCognitoSub');
    expect(JSON.stringify(detail)).not.toContain('cog-123');
  });
});
