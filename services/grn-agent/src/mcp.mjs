/**
 * Connects a session's MCP servers. In Good Roots that is only grn-mcp, called
 * as the grower with the access token they connected with.
 *
 * The allowlist check is copied from rsc-core (create-session.mjs and
 * agent-runtime/src/index.ts): `MCP_ALLOWED_HOSTS` names the hosts a session
 * may reach and the only hosts the grower's token is forwarded to. An empty
 * list allows nothing. Here a server outside the list is refused outright
 * rather than connected without the token.
 */

import { resolveMcpServerConfigs } from '@readysetcloud/agent/memory';
import { correlatedFetch } from './correlation.mjs';

/** Parses the comma-separated `MCP_ALLOWED_HOSTS`. Empty means none. */
export function parseAllowedHosts(value) {
  return String(value ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/** The host (with any port) of an MCP server url, or null when it is not https. */
export function mcpHost(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Throws unless every server in `specs` is an https url on an allowed host.
 * Stdio servers have no place in a grower session and are refused too.
 */
export function assertAllowedServers(specs, allowedHosts) {
  for (const [name, spec] of Object.entries(specs ?? {})) {
    const host = mcpHost(spec?.url);
    if (!host) throw new Error(`MCP server "${name}" must be an https url`);
    if (!allowedHosts.includes(host)) throw new Error(`MCP host not allowed: ${host}`);
  }
}

/**
 * Builds connected-on-demand MCP clients for `specs`.
 *
 * deps: { McpClient, Transport, fetch? } so tests need no network.
 * Each client gets a fetch that stamps the current turn's correlation id.
 */
export function buildMcpClients(specs, { connectionToken, allowedHosts, connectionCorrelationId, deps }) {
  if (!specs || Object.keys(specs).length === 0) return [];
  assertAllowedServers(specs, allowedHosts);
  const resolved = resolveMcpServerConfigs(specs, { connectionToken, allowedHosts });
  return Object.entries(resolved).map(([name, config]) => {
    const transport = new deps.Transport(new URL(config.url), {
      requestInit: { headers: { ...(config.headers ?? {}) } },
      fetch: correlatedFetch(connectionCorrelationId, deps.fetch)
    });
    return new deps.McpClient({ applicationName: `grn-agent:${name}`, transport, continueOnError: config.continueOnError });
  });
}

/** Best-effort disconnect; never throws. */
export async function closeMcpClients(clients) {
  await Promise.all(
    (clients ?? []).map(async (client) => {
      try {
        await client.disconnect();
      } catch {
        // Cleanup is best effort.
      }
    })
  );
}
