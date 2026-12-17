/**
 * Conversation snapshots that only the current turn-lease holder can write.
 *
 * @readysetcloud/agent's DynamoSnapshotStorage writes snapshots, the LATEST
 * pointer and the manifest unconditionally. A turn that stalls past its lease
 * (lost connectivity, a long pause) could then resume after another socket
 * took over and overwrite that socket's newer history. This store implements
 * the same Strands `SnapshotStorage` port over the same keys and item shapes,
 * but every write is one DynamoDB transaction that also checks the session's
 * TURN_LEASE row still names this turn's holder and epoch (the fence). A
 * stale writer's transaction is cancelled and it gets `LeaseLost`; the
 * session manager rethrows it, so that turn stops at its next write.
 *
 * Reads are strongly consistent, so a socket that takes over reloads the
 * history the previous holder last committed.
 *
 *   pk = SESSION#{sessionId}
 *   sk = SNAPSHOT#{scope}#{scopeId}#{snapshotId} | LATEST#{scope}#{scopeId} | MANIFEST#{scope}#{scopeId}
 */

const SCHEMA_VERSION = '1.0';
const TTL_SECONDS = 30 * 24 * 60 * 60;

export class LeaseLost extends Error {
  constructor(message = 'This turn no longer holds the conversation.') {
    super(message);
    this.name = 'LeaseLost';
  }
}

/** True for LeaseLost, also when a caller wrapped it as a cause. */
export function isLeaseLost(error) {
  for (let e = error; e; e = e.cause) if (e instanceof LeaseLost || e?.name === 'LeaseLost') return true;
  return false;
}

function cancelledByFence(error) {
  return error?.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
}

/**
 * deps: { ddb, commands: { GetCommand, QueryCommand, TransactWriteCommand }, tableName, now? }
 * fence: the mutable `{ sessionId, holder, epoch }` of the turn now running
 * on this agent; `holder` is null between turns, when no write is allowed.
 */
export function fencedSnapshotStorage(deps, fence) {
  const now = deps.now ?? Date.now;
  const TableName = deps.tableName;
  const pk = (location) => `SESSION#${location.sessionId}`;
  const scope = (location) => `${location.scope}#${location.scopeId}`;
  const expiresAt = () => Math.floor(now() / 1000) + TTL_SECONDS;

  function check(sessionId) {
    if (!fence.holder || sessionId !== fence.sessionId) throw new LeaseLost();
    return {
      ConditionCheck: {
        TableName,
        Key: { pk: `SESSION#${sessionId}`, sk: 'TURN_LEASE' },
        ConditionExpression: 'holder = :holder AND epoch = :epoch',
        ExpressionAttributeValues: { ':holder': fence.holder, ':epoch': fence.epoch }
      }
    };
  }

  async function fencedWrite(sessionId, items) {
    const condition = check(sessionId);
    try {
      await deps.ddb.send(new deps.commands.TransactWriteCommand({ TransactItems: [condition, ...items.map((Item) => ({ Put: { TableName, Item } }))] }));
    } catch (error) {
      if (cancelledByFence(error)) throw new LeaseLost();
      throw error;
    }
  }

  return {
    async saveSnapshot({ location, snapshotId, isLatest, snapshot }) {
      const ttl = expiresAt();
      const items = [{ pk: pk(location), sk: `SNAPSHOT#${scope(location)}#${snapshotId}`, entity: 'Snapshot', snapshotId, snapshot, expiresAt: ttl }];
      if (isLatest) items.push({ pk: pk(location), sk: `LATEST#${scope(location)}`, entity: 'SnapshotPointer', snapshotId, expiresAt: ttl });
      await fencedWrite(location.sessionId, items);
    },

    async loadSnapshot({ location, snapshotId }) {
      let id = snapshotId;
      if (!id) {
        const pointer = await deps.ddb.send(new deps.commands.GetCommand({ TableName, Key: { pk: pk(location), sk: `LATEST#${scope(location)}` }, ConsistentRead: true }));
        id = pointer.Item?.snapshotId;
        if (!id) return null;
      }
      const result = await deps.ddb.send(new deps.commands.GetCommand({ TableName, Key: { pk: pk(location), sk: `SNAPSHOT#${scope(location)}#${id}` }, ConsistentRead: true }));
      return result.Item ? result.Item.snapshot : null;
    },

    async listSnapshotIds({ location, limit, startAfter }) {
      const result = await deps.ddb.send(
        new deps.commands.QueryCommand({
          TableName,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': pk(location), ':prefix': `SNAPSHOT#${scope(location)}#` },
          ConsistentRead: true,
          ...(startAfter ? { ExclusiveStartKey: { pk: pk(location), sk: `SNAPSHOT#${scope(location)}#${startAfter}` } } : {}),
          ...(limit ? { Limit: limit } : {})
        })
      );
      return (result.Items ?? []).map((item) => item.snapshotId);
    },

    async loadManifest({ location }) {
      const result = await deps.ddb.send(new deps.commands.GetCommand({ TableName, Key: { pk: pk(location), sk: `MANIFEST#${scope(location)}` }, ConsistentRead: true }));
      return result.Item?.manifest ?? { schemaVersion: SCHEMA_VERSION, updatedAt: new Date(now()).toISOString() };
    },

    async saveManifest({ location, manifest }) {
      await fencedWrite(location.sessionId, [{ pk: pk(location), sk: `MANIFEST#${scope(location)}`, entity: 'SnapshotManifest', manifest, expiresAt: expiresAt() }]);
    },

    // Conversations expire with TTL; account deletion (see README) removes
    // partitions outside a turn. Nothing in a chat turn deletes a session.
    async deleteSession() {
      throw new Error('Deleting a session is not supported from a chat turn.');
    }
  };
}
