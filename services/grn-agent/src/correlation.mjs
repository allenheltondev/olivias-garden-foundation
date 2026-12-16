/**
 * One correlation id per chat turn, carried from the grower's client through
 * the runtime into grn-mcp and on to grn-api (AGENTS.md, "Correlation ID and
 * observability are mandatory").
 *
 * The MCP connection to grn-mcp is opened once per session, so a header fixed
 * at connect time would name the first turn only. Instead the turn runs inside
 * an AsyncLocalStorage scope and the MCP transport's fetch reads the current
 * turn's id for each request it sends.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const turns = new AsyncLocalStorage();

// The browser's id is accepted only in a log-safe shape; anything else is replaced.
const CORRELATION_SHAPE = /^[A-Za-z0-9-]{8,64}$/;

/** The client's correlation id when it is usable, otherwise a new one. */
export function turnCorrelationId(fromClient) {
  return typeof fromClient === 'string' && CORRELATION_SHAPE.test(fromClient) ? fromClient : randomUUID();
}

/** Runs `fn` with `correlationId` as the current turn's id. */
export function withTurn(correlationId, fn) {
  return turns.run({ correlationId }, fn);
}

/** The current turn's correlation id, or undefined outside a turn. */
export function currentCorrelationId() {
  return turns.getStore()?.correlationId;
}

/**
 * A fetch that adds the current turn's `x-correlation-id` to every request.
 * Outside a turn (connect, tool listing) it sends the connection's id.
 */
export function correlatedFetch(connectionCorrelationId, fetcher = fetch) {
  return (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('x-correlation-id', currentCorrelationId() ?? connectionCorrelationId);
    return fetcher(input, { ...init, headers });
  };
}
