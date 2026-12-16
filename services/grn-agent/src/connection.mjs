/**
 * One grower's WebSocket connection to the runtime.
 *
 * Wire protocol: the @readysetcloud/agent ServerMessage / ClientMessage shapes,
 * plus three optional client fields that only add to it:
 *
 * - `plan_id` starts a guided session on its first message (`first-garden`).
 * - `correlation_id` names the turn across the runtime, grn-mcp and grn-api.
 * - `reply` is the quick reply the grower tapped, as in rsc-core#302.
 *
 * Error messages carry a stable `error` code and, for unexpected failures,
 * the turn's `correlation_id` so a grower's report can be traced.
 *
 * Turns on one connection run one at a time, in the order they arrive. Across
 * connections and runtime instances, a per-conversation lease in the chat
 * table lets one turn run at a time; a second socket gets `session_busy`.
 */

import { turnCorrelationId, withTurn } from './correlation.mjs';
import { SessionRefused } from './sessions.mjs';

export const MAX_REQUEST_LENGTH = 4000;
const MAX_REPLY_FIELD_LENGTH = 200;

function optionalString(value, max) {
  return value === undefined || (typeof value === 'string' && value.length <= max);
}

/** Validates a client message. Returns `{ message }` or `{ error, detail }`. */
export function parseClientMessage(raw) {
  let data;
  try {
    data = JSON.parse(String(raw));
  } catch {
    return { error: 'invalid_json', detail: 'Messages must be JSON.' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: 'invalid_message', detail: 'Messages must be JSON objects.' };
  }
  const { request, session_id: sessionId, plan_id: planId, correlation_id: correlationId, reply } = data;
  if (typeof request !== 'string' || !request.trim()) {
    return { error: 'invalid_message', detail: 'Missing required field: request' };
  }
  if (request.length > MAX_REQUEST_LENGTH) {
    return { error: 'invalid_message', detail: `Keep messages under ${MAX_REQUEST_LENGTH} characters.` };
  }
  if (typeof sessionId !== 'string' || !sessionId) {
    return { error: 'invalid_message', detail: 'Missing required field: session_id' };
  }
  if (!optionalString(planId, 64)) return { error: 'invalid_message', detail: 'plan_id must be a string.' };
  if (reply !== undefined) {
    const valid =
      reply &&
      typeof reply === 'object' &&
      typeof reply.label === 'string' &&
      reply.label.length <= MAX_REPLY_FIELD_LENGTH &&
      optionalString(reply.value, MAX_REPLY_FIELD_LENGTH) &&
      optionalString(reply.action, MAX_REPLY_FIELD_LENGTH);
    if (!valid) return { error: 'invalid_message', detail: 'reply must be { label, value?, action? }.' };
  }
  return {
    message: {
      request,
      sessionId,
      planId,
      correlationId: turnCorrelationId(correlationId),
      reply: reply ? { label: reply.label, value: reply.value, action: reply.action } : undefined
    }
  };
}

/**
 * deps: {
 *   openSession({ clientSessionId, userId, planId }) → { config, plan, storageSessionId },
 *   buildAgent({ sessionId, userId, config, plan }) → { agent, mcpClients },
 *   handleUserMessage(agent, options),
 *   closeMcpClients(clients),
 *   acquireTurn(storageSessionId, userId, holder) → turns finished so far (throws session_busy),
 *   renewTurn(storageSessionId, holder) → false when the lease was lost,
 *   releaseTurn(storageSessionId, holder) → new turn count, or null when lost,
 *   newHolderId() → a unique lease holder id,
 *   flushMemory?(agent),
 *   renewEveryMs?
 * }
 */
export function createConnection({ userId, send, log, deps }) {
  // The agent for the session this socket last used, and the turn count its
  // in-memory history reflects. Another socket's turn moves the stored count
  // on, and the agent is then rebuilt from the saved snapshot.
  let current = null; // { storageSessionId, agent, mcpClients, turnSeq }
  let queue = Promise.resolve();
  let closed = false;
  const renewEveryMs = deps.renewEveryMs ?? 30_000;

  const sendError = (error, message, correlationId) =>
    send({ type: 'error', error, ...(message ? { message } : {}), ...(correlationId ? { correlation_id: correlationId } : {}) });

  async function agentFor(opened, turnSeq) {
    if (current && current.storageSessionId === opened.storageSessionId && current.turnSeq === turnSeq) return current;
    const built = await deps.buildAgent({ sessionId: opened.storageSessionId, userId, config: opened.config, plan: opened.plan });
    const previous = current;
    current = { storageSessionId: opened.storageSessionId, turnSeq, ...built };
    if (previous) await deps.closeMcpClients(previous.mcpClients);
    return current;
  }

  async function runTurn(message) {
    // Ownership is checked again on every turn, before anything is loaded.
    const opened = await deps.openSession({ clientSessionId: message.sessionId, userId, planId: message.planId });
    const holder = deps.newHolderId();
    const turnSeq = await deps.acquireTurn(opened.storageSessionId, userId, holder);
    let finished = false;
    const renewal = setInterval(() => {
      deps
        .renewTurn(opened.storageSessionId, holder)
        .then((held) => held || log.warn({ correlationId: message.correlationId, sessionId: message.sessionId }, 'Turn lease lost'))
        .catch((err) => log.warn({ correlationId: message.correlationId, err }, 'Turn lease renewal failed'));
    }, renewEveryMs);
    renewal.unref?.();
    try {
      const session = await agentFor(opened, turnSeq);
      log.info({ correlationId: message.correlationId, userId, sessionId: message.sessionId, planId: opened.plan.id, turnSeq, chip: Boolean(message.reply) }, 'Turn started');
      await deps.handleUserMessage(session.agent, {
        request: message.request,
        sessionId: opened.storageSessionId,
        // The browser knows its own id, never the storage id.
        send: (out) => send(out?.type === 'complete' ? { ...out, session_id: message.sessionId } : out),
        userId,
        reply: message.reply,
        correlationId: message.correlationId
      });
      finished = true;
    } finally {
      clearInterval(renewal);
      const next = await deps.releaseTurn(opened.storageSessionId, holder).catch((err) => {
        log.warn({ correlationId: message.correlationId, err }, 'Turn lease release failed');
        return null;
      });
      // After a failed or contested turn the in-memory history may differ
      // from what was saved, so the next turn reloads it.
      if (current?.storageSessionId === opened.storageSessionId) {
        current.turnSeq = finished && next !== null ? next : -1;
      }
    }
  }

  async function turn(raw) {
    const parsed = parseClientMessage(raw);
    if (parsed.error) {
      sendError(parsed.error, parsed.detail);
      return;
    }
    const { message } = parsed;
    await withTurn(message.correlationId, async () => {
      const started = Date.now();
      try {
        await runTurn(message);
        log.info({ correlationId: message.correlationId, sessionId: message.sessionId, ms: Date.now() - started }, 'Turn finished');
      } catch (error) {
        if (error instanceof SessionRefused) {
          log.warn({ correlationId: message.correlationId, userId, sessionId: message.sessionId, code: error.code }, 'Session refused');
          sendError(error.code, error.message, message.correlationId);
          return;
        }
        log.error({ correlationId: message.correlationId, userId, sessionId: message.sessionId, err: error }, 'Turn failed');
        sendError('internal_error', 'Something went wrong. Please try again.', message.correlationId);
      }
    });
  }

  return {
    onMessage(raw) {
      if (closed) return queue;
      queue = queue.then(() => turn(raw));
      return queue;
    },
    async onClose() {
      closed = true;
      await queue;
      if (current) {
        await deps.flushMemory?.(current.agent);
        await deps.closeMcpClients(current.mcpClients);
      }
      current = null;
    }
  };
}
