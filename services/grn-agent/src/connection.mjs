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
 * Turns on one connection run one at a time, in the order they arrive.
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
 *   openSession({ sessionId, userId, planId }) → { config, plan },
 *   buildAgent({ sessionId, userId, config, plan }) → { agent, mcpClients },
 *   handleUserMessage(agent, options),
 *   closeMcpClients(clients),
 *   flushMemory?(agent)
 * }
 */
export function createConnection({ userId, send, log, deps }) {
  let current = null; // { sessionId, agent, mcpClients }
  let queue = Promise.resolve();
  let closed = false;

  const sendError = (error, message, correlationId) =>
    send({ type: 'error', error, ...(message ? { message } : {}), ...(correlationId ? { correlation_id: correlationId } : {}) });

  async function useSession(message) {
    if (current && current.sessionId === message.sessionId) {
      // A plan id on a later message must still match the session's plan.
      if (message.planId !== undefined && message.planId !== current.planId) {
        throw new SessionRefused('plan_mismatch', 'This conversation follows a different plan.');
      }
      return current;
    }
    const { config, plan } = await deps.openSession({ sessionId: message.sessionId, userId, planId: message.planId });
    const built = await deps.buildAgent({ sessionId: message.sessionId, userId, config, plan });
    const previous = current;
    current = { sessionId: message.sessionId, planId: plan.id, ...built };
    if (previous) await deps.closeMcpClients(previous.mcpClients);
    return current;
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
        const session = await useSession(message);
        log.info({ correlationId: message.correlationId, userId, sessionId: session.sessionId, planId: session.planId, chip: Boolean(message.reply) }, 'Turn started');
        await deps.handleUserMessage(session.agent, {
          request: message.request,
          sessionId: session.sessionId,
          send,
          userId,
          reply: message.reply,
          correlationId: message.correlationId
        });
        log.info({ correlationId: message.correlationId, sessionId: session.sessionId, ms: Date.now() - started }, 'Turn finished');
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
