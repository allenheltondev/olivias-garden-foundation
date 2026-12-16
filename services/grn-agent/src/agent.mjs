/**
 * Builds a session's assistant from its stored config: the package's
 * `createAssistant`, the session's MCP servers (grn-mcp, as the grower), and
 * AgentCore Memory when the stack enables it.
 */

import { buildMcpClients } from './mcp.mjs';

/**
 * deps: {
 *   createAssistant, McpClient, Transport, fetch?,
 *   allowedHosts, tableName, memoryManagerFor?(userId, sessionId),
 *   storageFor(fence): the snapshot store, fenced on the turn lease
 * }
 */
export function agentBuilder(deps) {
  return async function buildAgent({ sessionId, userId, config, fence, connectionToken, connectionCorrelationId }) {
    if (!fence || fence.sessionId !== sessionId) throw new Error('A session agent needs its turn fence');
    const mcpClients = buildMcpClients(config.mcpServers, {
      connectionToken,
      allowedHosts: deps.allowedHosts,
      connectionCorrelationId,
      deps
    });
    const agent = deps.createAssistant({
      sessionId,
      tableName: deps.tableName,
      storage: deps.storageFor(fence),
      systemPrompt: config.systemPrompt,
      modelId: config.modelId,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      tools: [...mcpClients],
      memoryManager: deps.memoryManagerFor?.(userId, sessionId)
    });
    return { agent, mcpClients };
  };
}
