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

// One first-garden plan per grower. A conditional write arbitrates concurrent
// sessions. A lost response can be recovered with the same opaque turn key.
export async function claimFirstGardenOffer(client, contributor, turnId) {
  const TableName = process.env.FIRST_GARDEN_OFFERS_TABLE_NAME;
  const growerId = contributor.sub;
  const read = async () => (await client.send(new GetCommand({
    TableName, Key: { growerId }, ConsistentRead: true
  }))).Item;
  const replay = item => item.turnId === turnId ? item.decision : 'hidden';
  const existing = await read();
  if (existing) return replay(existing);

  const decision = await hasRequested(client, contributor) ? 'requested' : 'offer';
  try {
    await client.send(new PutCommand({
      TableName,
      Item: { growerId, turnId, decision },
      ConditionExpression: 'attribute_not_exists(growerId)'
    }));
    return decision;
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
    return replay(await read());
  }
}
