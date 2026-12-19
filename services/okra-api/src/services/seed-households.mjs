import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { householdKeys, mailingFields } from './seed-mailing.mjs';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const hashes = (row) => householdKeys(row).map((key) => createHash('sha256').update(key).digest('hex'));
const member = (row) => row.createdAt + '#' + row.id;

// Derived index only. Refresh open members daily and let stale entries expire.
// Replaying a partial sweep replaces the same keys, including after a timeout.
export async function refreshHouseholds(rows, db = client) {
  const table = process.env.SEED_HOUSEHOLDS_TABLE_NAME;
  const expiresAt = Math.floor(Date.now() / 1000) + 7 * 86400;
  const writes = new Map();
  for (const row of rows) {
    for (const household of hashes(row)) {
      const Item = { household, member: member(row), expiresAt };
      writes.set(household + Item.member, { PutRequest: { Item } });
    }
  }
  const entries = [...writes.values()];
  for (let i = 0; i < entries.length; i += 25) {
    let pending = entries.slice(i, i + 25);
    for (let attempt = 0; pending.length; attempt++) {
      if (attempt >= 6) throw new Error('Household index write retries exhausted');
      if (attempt) await sleep(25 * 2 ** attempt);
      const result = await db.send(new BatchWriteCommand({ RequestItems: { [table]: pending } }));
      pending = result.UnprocessedItems?.[table] ?? [];
    }
  }
}

async function openMail(requestId, db) {
  const { Item } = await db.send(new GetCommand({
    TableName: process.env.SEED_REQUESTS_TABLE_NAME, Key: { requestId }, ConsistentRead: true,
    ProjectionExpression: 'createdAt, requestStatus, fulfillmentMethod, shippingAddress, addressCheck',
  }));
  if (!Item?.createdAt || Item.fulfillmentMethod !== 'mail' || (Item.requestStatus ?? 'open') !== 'open') return null;
  return { ...Item, id: requestId, ...mailingFields(Item) };
}

// Read oldest first, validating stale index entries against the source of truth.
async function olderMember(household, before, db) {
  let ExclusiveStartKey;
  do {
    const page = await db.send(new QueryCommand({
      TableName: process.env.SEED_HOUSEHOLDS_TABLE_NAME, ConsistentRead: true, Limit: 10,
      KeyConditionExpression: '#household = :key AND #member < :before',
      ExpressionAttributeNames: { '#household': 'household', '#member': 'member' },
      ExpressionAttributeValues: { ':key': household, ':before': before },
      ExclusiveStartKey,
    }));
    for (const candidate of page.Items ?? []) {
      const row = await openMail(candidate.member.split('#')[1], db);
      if (row && member(row) === candidate.member && hashes(row).includes(household)) return row;
    }
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return null;
}

export async function indexIntake(requestId, db = client) {
  const row = await openMail(requestId, db);
  if (!row) return;
  await refreshHouseholds([row], db);
  const older = await Promise.all(hashes(row).map((hash) => olderMember(hash, member(row), db)));
  return older.filter(Boolean).sort((a, b) => member(a).localeCompare(member(b)))[0]?.id;
}
