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


const DIGEST_MAX_ATTEMPTS = 3;
// Exceeds the consumer's 10-second timeout and expires before Lambda's
// first asynchronous retry (normally one minute later).
const DIGEST_LEASE_MS = 30_000;

function digestDeliveryKey(windowEnd) {
  return { pk: 'NOTIFICATION_DELIVERY', sk: `okra-seed-digest#${windowEnd}` };
}

export async function claimDigestDelivery(windowEnd) {
  const now = Date.now();
  const leaseUntil = now + DIGEST_LEASE_MS;
  try {
    const result = await getDocClient().send(new UpdateCommand({
      TableName: getTableName(),
      Key: digestDeliveryKey(windowEnd),
      UpdateExpression: 'SET #state = :sending, leaseUntil = :lease, expiresAt = :ttl ADD attempts :one',
      ConditionExpression: 'attribute_not_exists(#state) OR (attempts < :max AND (#state = :pending OR (#state = :sending AND leaseUntil <= :now)))',
      ExpressionAttributeNames: { '#state': 'deliveryState' },
      ExpressionAttributeValues: {
        ':sending': 'sending',
        ':pending': 'pending',
        ':lease': leaseUntil,
        ':now': now,
        ':ttl': ttlSeconds(windowEnd),
        ':one': 1,
        ':max': DIGEST_MAX_ATTEMPTS
      },
      ReturnValues: 'ALL_NEW'
    }));
    return { leaseUntil, atLimit: result.Attributes.attempts >= DIGEST_MAX_ATTEMPTS };
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') return null;
    throw error;
  }
}

export async function finishDigestDelivery(windowEnd, leaseUntil, state) {
  await getDocClient().send(new UpdateCommand({
    TableName: getTableName(),
    Key: digestDeliveryKey(windowEnd),
    UpdateExpression: 'SET #state = :state REMOVE leaseUntil',
    ConditionExpression: '#state = :sending AND leaseUntil = :lease',
    ExpressionAttributeNames: { '#state': 'deliveryState' },
    ExpressionAttributeValues: { ':state': state, ':sending': 'sending', ':lease': leaseUntil }
  }));
}
