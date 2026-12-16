/**
 * Guided sessions: who owns one, which plan it follows, how a grower starts
 * one, and who may run its next turn.
 *
 * The browser names a conversation with its own UUID. The runtime stores it
 * under a different id derived from that UUID AND the verified grower
 * (`storageSessionId`), so two growers can never share a partition: even
 * after the ownership rows expire, or while the package's snapshots outlive
 * them, someone else presenting the same UUID lands in an empty conversation
 * of their own.
 *
 * A session is these rows in the agent chat table, all under
 * `pk = SESSION#<storageSessionId>`:
 *
 * - `sk = CONFIG`: the @readysetcloud/agent session config (owner, prompt,
 *   model, MCP servers), written with the package's `createSession`.
 * - `sk = GUIDED_PLAN`: the plan the session follows and its owner, written
 *   by this runtime.
 * - `sk = TURN_LEASE`: who is running a turn now (`holder`) and a fencing
 *   `epoch` that every acquisition advances. One turn runs at a time per
 *   conversation, across sockets and runtime instances, and snapshot writes
 *   are conditioned on the holder and epoch (fenced-storage.mjs), so a turn
 *   that lost its lease cannot overwrite a newer one.
 *
 * Only the runtime writes either row, with the grower the AgentCore authorizer
 * verified, so the owner never comes from the browser. Both writes are
 * conditional and a retry with the same session, grower and plan succeeds,
 * so starting a session is idempotent.
 */

import { createHash } from 'node:crypto';
import { guidedPlan, guidedSessionOptions } from './plans.mjs';

const SESSION_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Matches the package's session config retention.
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export const GUIDED_PLAN_ENTITY = 'GuidedPlan';
export const TURN_LEASE_ENTITY = 'TurnLease';
// Renewed while a turn runs (connection.mjs), so it only lapses when the
// runtime holding it stops.
export const TURN_LEASE_MS = 120_000;

export class SessionRefused extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID_SHAPE.test(value);
}

/**
 * The id the conversation is stored under: a UUID-shaped digest of the
 * verified grower and the browser's session id. Deterministic, so the grower
 * resumes it from any device, and different for every grower.
 */
export function storageSessionId(userId, clientSessionId) {
  const hex = createHash('sha256').update(`grn-agent:v1:${userId}:${clientSessionId.toLowerCase()}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function isConditionFailure(error) {
  return error?.name === 'ConditionalCheckFailedException';
}

/**
 * DynamoDB access for guided sessions.
 * deps: { ddb (a DynamoDBDocumentClient), commands: { GetCommand, PutCommand, UpdateCommand },
 *         createSession, getSessionConfig, tableName, now? }
 */
export function sessionStore(deps) {
  const now = deps.now ?? Date.now;
  const key = (sessionId) => ({ pk: `SESSION#${sessionId}`, sk: 'GUIDED_PLAN' });
  const leaseKey = (sessionId) => ({ pk: `SESSION#${sessionId}`, sk: 'TURN_LEASE' });

  return {
    getConfig: (sessionId) => deps.getSessionConfig(sessionId, deps.tableName),

    async getPlan(sessionId) {
      const res = await deps.ddb.send(new deps.commands.GetCommand({ TableName: deps.tableName, Key: key(sessionId), ConsistentRead: true }));
      return res.Item ? { userId: res.Item.userId, planId: res.Item.planId } : null;
    },

    /** Records the session's plan; resolves when it is (or already was) this grower's plan. */
    async putPlan(sessionId, userId, planId) {
      const createdAt = now();
      try {
        await deps.ddb.send(
          new deps.commands.PutCommand({
            TableName: deps.tableName,
            Item: {
              ...key(sessionId),
              entity: GUIDED_PLAN_ENTITY,
              sessionId,
              userId,
              planId,
              createdAt,
              expiresAt: Math.floor(createdAt / 1000) + SESSION_TTL_SECONDS
            },
            ConditionExpression: 'attribute_not_exists(pk) OR (userId = :userId AND planId = :planId)',
            ExpressionAttributeValues: { ':userId': userId, ':planId': planId }
          })
        );
      } catch (error) {
        if (isConditionFailure(error)) throw new SessionRefused('forbidden', 'This conversation belongs to someone else or another plan.');
        throw error;
      }
    },

    /** Writes the session config, or returns the existing one on a retry. */
    async createConfig(options) {
      try {
        return await deps.createSession({ ...options, tableName: deps.tableName });
      } catch (error) {
        if (!isConditionFailure(error)) throw error;
        // A retry after a lost response, or a read that missed a fresh write.
        // The caller checks the owner.
        const existing = await deps.getSessionConfig(options.sessionId, deps.tableName);
        if (!existing) throw new Error('The session is still being created; try again.');
        return existing;
      }
    },

    /**
     * Takes the session's turn lease for `holder` and advances the fencing
     * epoch. Resolves with the new epoch, or throws `session_busy` while
     * another holder's lease is live.
     */
    async acquireTurn(sessionId, userId, holder) {
      const at = now();
      try {
        const res = await deps.ddb.send(
          new deps.commands.UpdateCommand({
            TableName: deps.tableName,
            Key: leaseKey(sessionId),
            UpdateExpression: 'SET entity = :entity, userId = :userId, holder = :holder, leaseExpiresAt = :leaseExpiresAt, expiresAt = :expiresAt ADD epoch :one',
            ConditionExpression: 'attribute_not_exists(pk) OR leaseExpiresAt < :now OR holder = :holder',
            ExpressionAttributeValues: {
              ':entity': TURN_LEASE_ENTITY,
              ':userId': userId,
              ':holder': holder,
              ':leaseExpiresAt': at + TURN_LEASE_MS,
              ':expiresAt': Math.floor(at / 1000) + SESSION_TTL_SECONDS,
              ':now': at,
              ':one': 1
            },
            ReturnValues: 'ALL_NEW'
          })
        );
        return res.Attributes.epoch;
      } catch (error) {
        if (isConditionFailure(error)) {
          throw new SessionRefused('session_busy', 'This conversation is answering in another window. Try again in a moment.');
        }
        throw error;
      }
    },

    /** Extends a held lease. Resolves false when the lease was lost. */
    async renewTurn(sessionId, holder, epoch) {
      try {
        await deps.ddb.send(
          new deps.commands.UpdateCommand({
            TableName: deps.tableName,
            Key: leaseKey(sessionId),
            UpdateExpression: 'SET leaseExpiresAt = :leaseExpiresAt',
            ConditionExpression: 'holder = :holder AND epoch = :epoch',
            ExpressionAttributeValues: { ':holder': holder, ':epoch': epoch, ':leaseExpiresAt': now() + TURN_LEASE_MS }
          })
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    },

    /**
     * Ends a turn and frees the lease. Resolves true, or false when the lease
     * had been lost (the caller then reloads history before its next turn).
     */
    async releaseTurn(sessionId, holder, epoch) {
      try {
        await deps.ddb.send(
          new deps.commands.UpdateCommand({
            TableName: deps.tableName,
            Key: leaseKey(sessionId),
            UpdateExpression: 'SET leaseExpiresAt = :zero REMOVE holder',
            ConditionExpression: 'holder = :holder AND epoch = :epoch',
            ExpressionAttributeValues: { ':holder': holder, ':epoch': epoch, ':zero': 0 }
          })
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    }
  };
}

/**
 * Loads the verified grower's session for the browser's `clientSessionId`,
 * starting it when `planId` names a plan and the session does not exist yet.
 *
 * Everything is keyed by `storageSessionId(userId, clientSessionId)`. The
 * ownership check still runs before any config or history is used: a
 * session whose owner is not `userId` is refused, as is one with no plan row
 * or a plan row for someone else. Returns `{ config, plan, storageSessionId }`.
 */
export async function openGuidedSession({ store, clientSessionId, userId, planId, env }) {
  if (!userId) throw new SessionRefused('unauthenticated', 'Sign in to talk with the garden guide.');
  if (!isSessionId(clientSessionId)) throw new SessionRefused('invalid_session', 'session_id must be a UUID.');
  if (planId !== undefined && !guidedPlan(planId)) throw new SessionRefused('unknown_plan', 'That plan is not available.');
  const sessionId = storageSessionId(userId, clientSessionId);

  let config = await store.getConfig(sessionId);
  if (!config) {
    if (planId === undefined) throw new SessionRefused('not_found', 'Start a plan to begin a conversation.');
    const plan = guidedPlan(planId);
    await store.putPlan(sessionId, userId, plan.id);
    config = await store.createConfig(guidedSessionOptions({ sessionId, userId, plan, env }));
  }

  // Ownership first: nothing else about the session is used until it passes.
  if (!config || config.userId !== userId) {
    throw new SessionRefused('forbidden', 'This conversation belongs to someone else.');
  }

  const stored = await store.getPlan(sessionId);
  if (!stored || stored.userId !== userId || !guidedPlan(stored.planId)) {
    throw new SessionRefused('forbidden', 'This conversation belongs to someone else.');
  }
  if (planId !== undefined && planId !== stored.planId) {
    throw new SessionRefused('plan_mismatch', 'This conversation follows a different plan.');
  }

  return { config, plan: guidedPlan(stored.planId), storageSessionId: sessionId };
}
