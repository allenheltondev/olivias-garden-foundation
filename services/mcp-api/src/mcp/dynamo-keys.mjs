/**
 * The MCP keys table (template.yaml, McpKeysTable; stack output McpKeysTableName). One item per key,
 * `PK = KEY#<id>`, and one per held slot, `PK = SLOT#<operator sub>#<n>`
 * (`{ keyId, expiresAt }`): a key takes a free or expired slot in the same
 * transaction that writes it, which is what makes the per-operator key limit
 * hold under concurrent mints. A handful of keys at most, so listing them is a Scan.
 * Its own table: the MCP function's role names this table and nothing that
 * holds a supporter's data.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand
} from '@aws-sdk/lib-dynamodb';
import { KeyLimitError } from './keys.mjs';

const pk = (id) => `KEY#${id}`;
const slotPk = (owner, n) => `SLOT#${owner}#${n}`;

function fromItem(item) {
  return {
    id: String(item.id),
    label: String(item.label),
    scopes: Array.isArray(item.scopes) ? item.scopes : [],
    operator: item.operator ?? null,
    secretHash: String(item.secretHash),
    createdAt: String(item.createdAt),
    expiresAt: String(item.expiresAt),
    lastUsedAt: item.lastUsedAt ?? null,
    ...(Number.isInteger(item.slot) ? { slot: item.slot } : {})
  };
}

function isConditionFailure(error) {
  return error?.name === 'ConditionalCheckFailedException';
}

/** A cancelled transaction whose item `index` failed its condition. */
function failedConditionAt(error, index) {
  return error?.name === 'TransactionCanceledException'
    && error.CancellationReasons?.[index]?.Code === 'ConditionalCheckFailed';
}

export class DynamoKeyStore {
  constructor(table, doc) {
    this.table = table;
    this.doc = doc ?? DynamoDBDocumentClient.from(new DynamoDBClient({}));
  }

  async get(id) {
    const out = await this.doc.send(new GetCommand({ TableName: this.table, Key: { PK: pk(id) }, ConsistentRead: true }));
    return out.Item ? fromItem(out.Item) : null;
  }

  async create(record) {
    await this.doc.send(new PutCommand({
      TableName: this.table,
      Item: { PK: pk(record.id), ...record },
      ConditionExpression: 'attribute_not_exists(PK)'
    }));
  }

  /**
   * Write the key in the first of the owner's `limit` slots that is free or
   * held by an expired key, in one transaction. Throws KeyLimitError when
   * every slot holds a live key.
   */
  async createWithinLimit(record, { owner, limit, now }) {
    for (let n = 0; n < limit; n += 1) {
      try {
        await this.doc.send(new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: { PK: slotPk(owner, n), keyId: record.id, expiresAt: record.expiresAt },
                ConditionExpression: 'attribute_not_exists(PK) OR expiresAt <= :now',
                ExpressionAttributeValues: { ':now': now.toISOString() }
              }
            },
            {
              Put: {
                TableName: this.table,
                Item: { PK: pk(record.id), ...record, slot: n },
                ConditionExpression: 'attribute_not_exists(PK)'
              }
            }
          ]
        }));
        return;
      } catch (error) {
        // This slot holds a live key: try the next one.
        if (failedConditionAt(error, 0)) continue;
        throw error;
      }
    }
    throw new KeyLimitError(`An operator may hold at most ${limit} live keys. Revoke one first.`);
  }

  async list() {
    const rows = [];
    let start;
    do {
      const out = await this.doc.send(new ScanCommand({
        TableName: this.table,
        ExclusiveStartKey: start,
        ConsistentRead: true,
        FilterExpression: 'begins_with(PK, :key)',
        ExpressionAttributeValues: { ':key': 'KEY#' }
      }));
      rows.push(...(out.Items ?? []).map(fromItem));
      start = out.LastEvaluatedKey;
    } while (start);
    return rows;
  }

  /** Delete the key and free its slot, if the slot still names this key. */
  async delete(id) {
    const row = await this.get(id);
    if (!row) return false;
    const owner = row.operator?.sub;
    if (row.slot !== undefined && owner) {
      try {
        await this.doc.send(new TransactWriteCommand({
          TransactItems: [
            { Delete: { TableName: this.table, Key: { PK: pk(id) }, ConditionExpression: 'attribute_exists(PK)' } },
            {
              Delete: {
                TableName: this.table,
                Key: { PK: slotPk(owner, row.slot) },
                ConditionExpression: 'keyId = :id',
                ExpressionAttributeValues: { ':id': id }
              }
            }
          ]
        }));
        return true;
      } catch (error) {
        if (failedConditionAt(error, 0)) return false;
        // The slot was taken over after this key expired: just delete the key.
        if (!failedConditionAt(error, 1)) throw error;
      }
    }
    try {
      await this.doc.send(new DeleteCommand({
        TableName: this.table,
        Key: { PK: pk(id) },
        ConditionExpression: 'attribute_exists(PK)'
      }));
      return true;
    } catch (error) {
      if (isConditionFailure(error)) return false;
      throw error;
    }
  }

  async touch(id, at) {
    try {
      await this.doc.send(new UpdateCommand({
        TableName: this.table,
        Key: { PK: pk(id) },
        UpdateExpression: 'SET lastUsedAt = :at',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':at': at }
      }));
    } catch (error) {
      // Revoked between the read and this write: nothing to record.
      if (!isConditionFailure(error)) throw error;
    }
  }
}
