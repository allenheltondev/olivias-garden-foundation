/**
 * The Good Roots agent runtime (#482): hosts @readysetcloud/agent on AgentCore
 * Runtime behind its WebSocket endpoint (/ws).
 *
 * Adapted from rsc-core's agent-runtime/src/index.ts. The two checks it asks
 * every host to make are kept:
 *
 * - Session ownership: the grower AgentCore verified must own the session
 *   before its config or history loads (sessions.mjs).
 * - The MCP_ALLOWED_HOSTS allowlist for forwarding the grower's token. An
 *   empty list fails closed (mcp.mjs).
 *
 * The guide is also Pro only: every turn checks the grower's entitlements with
 * grn-api first (chat-entitlement.mjs).
 *
 * Deployed as a NODE_22 arm64 CodeZip (scripts/build.mjs and
 * scripts/package-artifact.mjs; template.yaml).
 */

import { randomUUID } from 'node:crypto';
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime';
import { createAgentCoreMemoryStores } from 'bedrock-agentcore/experimental/memory/strands';
import { createAssistant, createSession, getSessionConfig, handleUserMessage } from '@readysetcloud/agent';
import { McpClient, MemoryManager } from '@strands-agents/sdk';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { agentBuilder } from './agent.mjs';
import { checkChatEntitlement, entitlementsUrlFor } from './chat-entitlement.mjs';
import { fencedSnapshotStorage } from './fenced-storage.mjs';
import { createConnection } from './connection.mjs';
import { bearerToken, verifiedUserId } from './identity.mjs';
import { closeMcpClients, parseAllowedHosts } from './mcp.mjs';
import { openGuidedSession, sessionStore } from './sessions.mjs';

const env = process.env;
const tableName = env.TABLE_NAME;
if (!tableName) throw new Error('TABLE_NAME is not set');

const allowedHosts = parseAllowedHosts(env.MCP_ALLOWED_HOSTS);
const memoryId = env.AGENT_MEMORY_ID;
// Unset refuses every turn (chat-entitlement.mjs fails closed).
const entitlementsUrl = entitlementsUrlFor(env.GRN_API_URL);

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const store = sessionStore({
  ddb,
  commands: { GetCommand, PutCommand, UpdateCommand },
  createSession,
  getSessionConfig,
  tableName
});

/**
 * AgentCore Memory scoped to the verified grower, as rsc-core does it. Off
 * unless the stack sets AGENT_MEMORY_ID (EnableAgentMemory).
 */
function memoryManagerFor(userId, sessionId) {
  if (!memoryId || !userId) return undefined;
  const stores = createAgentCoreMemoryStores({
    memoryId,
    actorId: userId,
    sessionId,
    namespaces: [
      { namespace: `/facts/${userId}`, writable: true },
      { namespace: `/users/${userId}/preferences` }
    ],
    extraction: true
  });
  return new MemoryManager({ stores });
}

const buildAgent = agentBuilder({
  createAssistant,
  McpClient,
  Transport: StreamableHTTPClientTransport,
  allowedHosts,
  tableName,
  memoryManagerFor,
  storageFor: (fence) => fencedSnapshotStorage({ ddb, commands: { GetCommand, QueryCommand, TransactWriteCommand }, tableName }, fence)
});

const app = new BedrockAgentCoreApp({
  // AgentCore requires an HTTP entry point. Good Roots chats only over the
  // WebSocket, so this answers with a pointer rather than running a turn.
  invocationHandler: {
    requestSchema: z.object({}).passthrough(),
    process: async () => ({ error: 'use_websocket', message: 'Connect to /ws to talk with the garden guide.' })
  },

  websocketHandler: async (socket, context) => {
    const userId = verifiedUserId(context.headers);
    // The grower's live access token, forwarded only to allowlisted grn-mcp.
    // A reconnect brings a fresh one.
    const connectionToken = bearerToken(context.headers);
    const connectionCorrelationId = randomUUID();
    const log = context.log.child({ connectionCorrelationId, runtimeSessionId: context.sessionId });
    const send = (message) => socket.send(JSON.stringify(message));

    if (!userId) {
      log.warn('WebSocket without a verified grower');
      send({ type: 'error', error: 'unauthenticated', message: 'Sign in to talk with the garden guide.' });
      socket.close(1008, 'unauthenticated');
      return;
    }

    const connection = createConnection({
      userId,
      send,
      log,
      deps: {
        checkChatEntitlement: ({ correlationId }) =>
          checkChatEntitlement({
            fetchImpl: fetch,
            entitlementsUrl,
            token: connectionToken,
            correlationId,
            onLookupFailure: (reason) => log.warn({ correlationId, reason }, 'Entitlement lookup failed')
          }),
        openSession: ({ clientSessionId, planId }) => openGuidedSession({ store, clientSessionId, userId, planId, env }),
        buildAgent: (args) => buildAgent({ ...args, connectionToken, connectionCorrelationId }),
        handleUserMessage,
        closeMcpClients,
        acquireTurn: (sessionId, owner, holder) => store.acquireTurn(sessionId, owner, holder),
        renewTurn: (sessionId, holder, epoch) => store.renewTurn(sessionId, holder, epoch),
        releaseTurn: (sessionId, holder, epoch) => store.releaseTurn(sessionId, holder, epoch),
        newHolderId: () => `${connectionCorrelationId}:${randomUUID()}`,
        flushMemory: (agent) => agent?.memoryManager?.flush()
      }
    });

    log.info({ userId }, 'WebSocket connected');
    socket.on('message', (raw) => {
      void connection.onMessage(raw);
    });
    socket.on('close', () => {
      void connection.onClose().then(() => log.info('WebSocket closed'));
    });
  }
});

app.run();
