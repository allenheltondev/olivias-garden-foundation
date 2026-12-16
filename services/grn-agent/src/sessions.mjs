/**
 * Guided sessions: who owns one, which plan it follows, and how a grower
 * starts one.
 *
 * A session is two rows in the agent chat table, both under
 * `pk = SESSION#<sessionId>`:
 *
 * - `sk = CONFIG`: the @readysetcloud/agent session config (owner, prompt,
 *   model, MCP servers), written with the package's `createSession`.
 * - `sk = GUIDED_PLAN`: the plan the session follows and its owner, written
 *   by this runtime.
 *
 * Only the runtime writes either row, with the grower the AgentCore authorizer
 * verified, so the owner never comes from the browser. Both writes are
 * conditional and a retry with the same session, grower and plan succeeds,
 * so starting a session is idempotent.
 */

import { guidedPlan, guidedSessionOptions } from './plans.mjs';

const SESSION_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Matches the package's session config retention.
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export const GUIDED_PLAN_ENTITY = 'GuidedPlan';

export class SessionRefused extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID_SHAPE.test(value);
}

function isConditionFailure(error) {
  return error?.name === 'ConditionalCheckFailedException';
}

/**
 * DynamoDB access for guided sessions.
 * deps: { ddb (a DynamoDBDocumentClient), commands: { GetCommand, PutCommand },
 *         createSession, getSessionConfig, tableName, now? }
 */
export function sessionStore(deps) {
  const now = deps.now ?? Date.now;
  const key = (sessionId) => ({ pk: `SESSION#${sessionId}`, sk: 'GUIDED_PLAN' });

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
    }
  };
}

/**
 * Loads a session for the verified grower, starting it when `planId` names a
 * plan and the session does not exist yet.
 *
 * The ownership check runs before any config or history is used: a session
 * whose owner is not `userId` is refused, as is one with no plan row or a
 * plan row for someone else. Returns `{ config, plan }`.
 */
export async function openGuidedSession({ store, sessionId, userId, planId, env }) {
  if (!userId) throw new SessionRefused('unauthenticated', 'Sign in to talk with the garden guide.');
  if (!isSessionId(sessionId)) throw new SessionRefused('invalid_session', 'session_id must be a UUID.');
  if (planId !== undefined && !guidedPlan(planId)) throw new SessionRefused('unknown_plan', 'That plan is not available.');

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

  return { config, plan: guidedPlan(stored.planId) };
}
