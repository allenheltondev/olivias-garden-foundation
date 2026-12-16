import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

// A waitlisted request counts too. Only guest rows may match by email.
// COUNT keeps names, messages and shipping information out of this process.
async function hasRequested(client, { sub, verifiedEmail, profileUnavailable }) {
  const TableName = process.env.SEED_REQUESTS_TABLE_NAME;
  const own = await client.send(new QueryCommand({
    TableName,
    IndexName: 'contributorCognitoSub-createdAt-index',
    KeyConditionExpression: 'contributorCognitoSub = :sub',
    ExpressionAttributeValues: { ':sub': sub },
    Select: 'COUNT',
    Limit: 1
  }));
  if (own.Count > 0) return true;
  if (profileUnavailable && !verifiedEmail) throw new Error('Account lookup unavailable');
  if (!verifiedEmail) return false;

  let cursor;
  do {
    const guests = await client.send(new QueryCommand({
      TableName,
      IndexName: 'email-createdAt-index',
      KeyConditionExpression: '#email = :email',
      ExpressionAttributeNames: { '#email': 'email' },
      ExpressionAttributeValues: { ':email': verifiedEmail.trim().toLowerCase() },
      FilterExpression: 'attribute_not_exists(contributorCognitoSub)',
      Select: 'COUNT',
      ExclusiveStartKey: cursor
    }));
    if (guests.Count > 0) return true;
    cursor = guests.LastEvaluatedKey;
  } while (cursor);
  return false;
}

// Pending leases expire logically, without waiting for DynamoDB TTL cleanup.
// A row from the initial staging implementation has neither field and is reclaimable.
const LEASE_MS = 60_000;

export async function claimFirstGardenOffer(client, contributor, turnId) {
  const TableName = process.env.FIRST_GARDEN_OFFERS_TABLE_NAME;
  const growerId = contributor.sub;
  const { Item } = await client.send(new GetCommand({
    TableName, Key: { growerId }, ConsistentRead: true
  }));
  if (Item?.presented || (Item?.leaseUntil > Date.now() && Item.turnId !== turnId)) return 'hidden';

  // Both indexes are eventually consistent. Refresh even on a same-turn retry.
  // An unavailable/backfilling index throws before we acquire a lease.
  const requested = await hasRequested(client, contributor);
  const now = Date.now();
  try {
    await client.send(new PutCommand({
      TableName,
      Item: { growerId, turnId, leaseUntil: now + LEASE_MS },
      ConditionExpression: 'attribute_not_exists(presented) AND (attribute_not_exists(leaseUntil) OR leaseUntil <= :now OR turnId = :turn)',
      ExpressionAttributeValues: { ':now': now, ':turn': turnId }
    }));
    return requested ? 'requested' : 'offer';
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
    return 'hidden';
  }
}

// Only the owning turn can acknowledge display. Repeating the same PUT is safe.
export async function acknowledgeFirstGardenOffer(client, { sub }, turnId) {
  try {
    await client.send(new PutCommand({
      TableName: process.env.FIRST_GARDEN_OFFERS_TABLE_NAME,
      Item: { growerId: sub, turnId, presented: true },
      ConditionExpression: 'turnId = :turn AND (attribute_exists(leaseUntil) OR presented = :yes)',
      ExpressionAttributeValues: { ':turn': turnId, ':yes': true }
    }));
    return 'hidden';
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
    return 'stale';
  }
}
