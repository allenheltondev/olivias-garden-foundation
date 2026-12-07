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
   * Take the first of the owner's `limit` slots that is free or held by an
   * expired key, together with `keyWrite` (the key item's own write), in one
   * transaction. True if taken; false if no slot was free.
   */
  async claimSlot({ owner, limit, now, keyId, expiresAt, keyWrite }) {
    for (let n = 0; n < limit; n += 1) {
      try {
        await this.doc.send(new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: { PK: slotPk(owner, n), keyId, expiresAt },
                ConditionExpression: 'attribute_not_exists(PK) OR expiresAt <= :now',
                ExpressionAttributeValues: { ':now': now.toISOString() }
              }
            },
            keyWrite(n)
          ]
        }));
        return true;
      } catch (error) {
        // This slot holds a live key: try the next one.
        if (failedConditionAt(error, 0)) continue;
        throw error;
      }
    }
    return false;
  }

  /**
   * Give the owner's live keys that have no slot (minted before slots
   * existed) a slot each, so they count toward the limit. Each adoption is
   * its own transaction, conditional on the key still existing and still
   * having no slot, so concurrent mints and revokes stay consistent: a key
   * is adopted at most once, and never after it is revoked.
   */
  async adoptUnslotted({ owner, limit, now }) {
    const unslotted = (await this.list()).filter(
      (k) => k.operator?.sub === owner && k.slot === undefined && Date.parse(k.expiresAt) > now.getTime()
    );
    for (const key of unslotted) {
      try {
        const adopted = await this.claimSlot({
          owner,
          limit,
          now,
          keyId: key.id,
          expiresAt: key.expiresAt,
          keyWrite: (n) => ({
            Update: {
              TableName: this.table,
              Key: { PK: pk(key.id) },
              UpdateExpression: 'SET slot = :n',
              ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(slot)',
              ExpressionAttributeValues: { ':n': n }
            }
          })
        });
        // More unslotted live keys than slots: the rest already put the owner over the limit.
        if (!adopted) return;
      } catch (error) {
        // Revoked, or adopted by a concurrent mint, since the scan: nothing to do.
        if (failedConditionAt(error, 1)) continue;
        throw error;
      }
    }
  }

  /**
   * Write the key in the first of the owner's `limit` slots that is free or
   * held by an expired key, in one transaction. Live keys without a slot are
   * adopted first, so they count. Throws KeyLimitError when every slot holds
   * a live key.
   */
  async createWithinLimit(record, { owner, limit, now }) {
    await this.adoptUnslotted({ owner, limit, now });
    const created = await this.claimSlot({
      owner,
      limit,
      now,
      keyId: record.id,
      expiresAt: record.expiresAt,
      keyWrite: (n) => ({
        Put: {
          TableName: this.table,
          Item: { PK: pk(record.id), ...record, slot: n },
          ConditionExpression: 'attribute_not_exists(PK)'
        }
      })
    });
    if (!created) throw new KeyLimitError(`An operator may hold at most ${limit} live keys. Revoke one first.`);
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

  async deleteKeyItem(id, condition) {
    try {
      await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { PK: pk(id) }, ConditionExpression: condition }));
      return true;
    } catch (error) {
      if (isConditionFailure(error)) return false;
      throw error;
    }
  }

  /**
   * Delete the key and free its slot, if the slot still names this key. A key
   * without a slot is deleted only while it still has none: if a concurrent
   * mint adopts it in between, the delete is retried through its new slot,
   * so a revoked key never keeps a slot.
   */
  async delete(id) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = await this.get(id);
      if (!row) return false;
      const owner = row.operator?.sub;
      if (row.slot === undefined || !owner) {
        if (await this.deleteKeyItem(id, 'attribute_exists(PK) AND attribute_not_exists(slot)')) return true;
        continue; // Gone, or adopted into a slot since the read: look again.
      }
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
        // The slot was taken over after this key expired: it holds nothing of ours.
        if (failedConditionAt(error, 1)) return this.deleteKeyItem(id, 'attribute_exists(PK)');
        throw error;
      }
    }
    throw new Error(`Could not revoke key ${id}: it kept changing. Try again.`);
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
