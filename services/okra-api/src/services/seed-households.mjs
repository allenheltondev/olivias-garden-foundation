import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { flagDuplicates, householdKeys, mailingFields } from './seed-mailing.mjs';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const hashes = (row) => householdKeys(row).map((key) => createHash('sha256').update(key).digest('hex'));
const member = (row) => row.createdAt + '#' + row.id;

// Derived index only. Refresh open members daily and let stale entries expire.
// Replaying a partial sweep replaces the same keys, including after a timeout.
async function writeIndex(rows, db) {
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
    ProjectionExpression: 'createdAt, requestStatus, fulfillmentMethod, shippingAddress, addressCheck, addressQuality, bulkMailBatchId, duplicateOf',
  }));
  if (!Item?.createdAt || Item.fulfillmentMethod !== 'mail' || (Item.requestStatus ?? 'open') !== 'open') return null;
  return { ...Item, storedDuplicateOf: Item.duplicateOf, id: requestId, ...mailingFields(Item) };
}

// A changed request or concurrent reconciliation wins over this snapshot.
async function saveKeeper(row, db) {
  if (row.storedDuplicateOf === row.duplicateOf || row.bulkMailBatchId) return;
  const values = { ':open': 'open', ':address': row.shippingAddress };
  const guards = ['attribute_exists(createdAt)', 'attribute_not_exists(bulkMailBatchId)',
    '(attribute_not_exists(requestStatus) OR requestStatus = :open)', 'shippingAddress = :address'];
  for (const [field, value] of [['duplicateOf', row.storedDuplicateOf], ['addressCheck', row.addressCheck], ['addressQuality', row.addressQuality]]) {
    values[':' + field] = value ?? null;
    guards.push(value ? field + ' = :' + field : '(attribute_not_exists(' + field + ') OR ' + field + ' = :' + field + ')');
  }
  if (row.duplicateOf) values[':keeper'] = row.duplicateOf;
  try {
    await db.send(new UpdateCommand({
      TableName: process.env.SEED_REQUESTS_TABLE_NAME, Key: { requestId: row.id },
      UpdateExpression: row.duplicateOf ? 'SET duplicateOf = :keeper' : 'REMOVE duplicateOf',
      ConditionExpression: guards.join(' AND '), ExpressionAttributeValues: values,
    }));
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
  }
}

export async function refreshHouseholds(rows, db = client) {
  await writeIndex(rows, db);
  const changed = rows.filter((row) => row.storedDuplicateOf !== row.duplicateOf);
  for (let i = 0; i < changed.length; i += 10) {
    await Promise.all(changed.slice(i, i + 10).map((row) => saveKeeper(row, db)));
  }
}

// A later reservation can outrank an older unreserved request. Read both
// directions and verify current membership before trusting an index entry.
async function matchingMembers(household, rows, db) {
  let ExclusiveStartKey;
  do {
    const page = await db.send(new QueryCommand({
      TableName: process.env.SEED_HOUSEHOLDS_TABLE_NAME, ConsistentRead: true, Limit: 25,
      KeyConditionExpression: '#household = :key',
      ExpressionAttributeNames: { '#household': 'household' },
      ExpressionAttributeValues: { ':key': household }, ExclusiveStartKey,
    }));
    for (const candidate of page.Items ?? []) {
      const id = candidate.member.split('#')[1];
      if (rows.has(id)) continue;
      const row = await openMail(id, db);
      if (row && member(row) === candidate.member && hashes(row).includes(household)) rows.set(id, row);
    }
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
}

export async function indexIntake(requestId, db = client) {
  const row = await openMail(requestId, db);
  if (!row) return;
  await writeIndex([row], db);
  const rows = new Map([[row.id, row]]);
  for (const hash of hashes(row)) await matchingMembers(hash, rows, db);
  flagDuplicates([...rows.values()]);
  await saveKeeper(row, db);
  return row.duplicateOf;
}
