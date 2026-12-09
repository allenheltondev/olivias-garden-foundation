import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

let cachedClient = null;

function getDocClient() {
  if (!cachedClient) {
    cachedClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true }
    });
  }
  return cachedClient;
}

function getTableName() {
  const tableName = process.env.ACTIVITY_EVENTS_TABLE_NAME;
  if (!tableName) {
    throw new Error('ACTIVITY_EVENTS_TABLE_NAME is not configured');
  }
  return tableName;
}

function ttlSeconds(occurredAtIso) {
  const days = Number(process.env.ACTIVITY_TTL_DAYS ?? 30);
  const occurred = Date.parse(occurredAtIso);
  const base = Number.isFinite(occurred) ? occurred : Date.now();
  return Math.floor(base / 1000) + Math.floor(days * 24 * 60 * 60);
}

export async function putActivityEvent({ eventId, source, detailType, occurredAt, summary, data }) {
  if (!eventId) throw new Error('eventId is required');
  if (!source) throw new Error('source is required');
  if (!detailType) throw new Error('detailType is required');
  if (!occurredAt) throw new Error('occurredAt is required');

  const item = {
    pk: 'ACTIVITY',
    sk: `${occurredAt}#${eventId}`,
    eventId,
    source,
    detailType,
    occurredAt,
    summary: summary ?? null,
    data: data ?? {},
    expiresAt: ttlSeconds(occurredAt)
  };

  await getDocClient().send(new PutCommand({
    TableName: getTableName(),
    Item: item,
    ConditionExpression: 'attribute_not_exists(pk)'
  }));
}


// Slack posts that must not be lost (the seed digest, seed budget alerts) get
// a delivery record of their own, separate from the Activity row: a duplicate
// Activity write must not decide whether Slack was reached.
const DELIVERY_MAX_ATTEMPTS = 3;
// Exceeds the consumer's 10-second timeout and expires before Lambda's
// first asynchronous retry (normally one minute later).
const DELIVERY_LEASE_MS = 30_000;

function deliveryKey(deliveryId) {
  if (!deliveryId) throw new Error('deliveryId is required');
  return { pk: 'NOTIFICATION_DELIVERY', sk: deliveryId };
}

/**
 * Claims one delivery attempt. Returns { leaseUntil, atLimit }, or null when
 * the delivery is sent, failed for good, or held by a live attempt.
 * `occurredAt` sets the record's TTL.
 */
export async function claimDelivery(deliveryId, occurredAt) {
  const now = Date.now();
  const leaseUntil = now + DELIVERY_LEASE_MS;
  try {
    const result = await getDocClient().send(new UpdateCommand({
      TableName: getTableName(),
      Key: deliveryKey(deliveryId),
      UpdateExpression: 'SET #state = :sending, leaseUntil = :lease, expiresAt = :ttl ADD attempts :one',
      ConditionExpression: 'attribute_not_exists(#state) OR (attempts < :max AND (#state = :pending OR (#state = :sending AND leaseUntil <= :now)))',
      ExpressionAttributeNames: { '#state': 'deliveryState' },
      ExpressionAttributeValues: {
        ':sending': 'sending',
        ':pending': 'pending',
        ':lease': leaseUntil,
        ':now': now,
        ':ttl': ttlSeconds(occurredAt),
        ':one': 1,
        ':max': DELIVERY_MAX_ATTEMPTS
      },
      ReturnValues: 'ALL_NEW'
    }));
    return { leaseUntil, atLimit: result.Attributes.attempts >= DELIVERY_MAX_ATTEMPTS };
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') return null;
    throw error;
  }
}

export async function finishDelivery(deliveryId, leaseUntil, state) {
  await getDocClient().send(new UpdateCommand({
    TableName: getTableName(),
    Key: deliveryKey(deliveryId),
    UpdateExpression: 'SET #state = :state REMOVE leaseUntil',
    ConditionExpression: '#state = :sending AND leaseUntil = :lease',
    ExpressionAttributeNames: { '#state': 'deliveryState' },
    ExpressionAttributeValues: { ':state': state, ':sending': 'sending', ':lease': leaseUntil }
  }));
}
