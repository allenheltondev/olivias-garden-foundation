#!/usr/bin/env node
// Delete old versions of the agent runtime before a deploy.
//
// Every deploy publishes a new AgentCore runtime version and nothing removes
// the old ones, so an account eventually hits maxAgentVersions and the stack
// update fails. This keeps the newest few versions plus any version an
// endpoint still serves or is moving to, and deletes the rest, oldest first.
//
// Usage: node prune-runtime-versions.mjs <agent-runtime-id> [--keep N]
// Env: AWS_REGION. A failure is reported as a warning and exits 0, so the
// deploy itself still runs (and only fails if the limit is really reached).

import { pathToFileURL } from 'node:url';

export const DEFAULT_KEEP = 3;

async function listAll(client, Command, input, key) {
  const items = [];
  let nextToken;
  do {
    const page = await client.send(new Command({ ...input, nextToken }));
    items.push(...(page[key] ?? []));
    nextToken = page.nextToken;
  } while (nextToken);
  return items;
}

/** Versions to delete: everything but the newest `keep` and endpoint versions. */
export function versionsToDelete(versions, endpoints, keep = DEFAULT_KEEP) {
  const protectedVersions = new Set(
    endpoints.flatMap(e => [e.liveVersion, e.targetVersion]).filter(Boolean).map(String)
  );
  const numbers = [...new Set(versions.map(v => String(v.agentRuntimeVersion)))]
    .filter(v => /^\d+$/.test(v))
    .sort((a, b) => Number(b) - Number(a));
  const newest = new Set(numbers.slice(0, Math.max(keep, 1)));
  return numbers
    .filter(v => !newest.has(v) && !protectedVersions.has(v))
    .sort((a, b) => Number(a) - Number(b));
}

export async function prune({ client, commands, agentRuntimeId, keep = DEFAULT_KEEP, log = console.log }) {
  const { ListAgentRuntimeVersionsCommand, ListAgentRuntimeEndpointsCommand, DeleteAgentRuntimeCommand } = commands;
  const versions = await listAll(client, ListAgentRuntimeVersionsCommand, { agentRuntimeId }, 'agentRuntimes');
  const endpoints = await listAll(client, ListAgentRuntimeEndpointsCommand, { agentRuntimeId }, 'runtimeEndpoints');
  const doomed = versionsToDelete(versions, endpoints, keep);
  log(`Agent runtime ${agentRuntimeId}: ${versions.length} versions, deleting ${doomed.length}`);
  const failed = [];
  let deleted = 0;
  for (const agentRuntimeVersion of doomed) {
    try {
      await client.send(new DeleteAgentRuntimeCommand({ agentRuntimeId, agentRuntimeVersion }));
      deleted += 1;
    } catch (error) {
      if (error?.name === 'ResourceNotFoundException') continue;
      failed.push(`${agentRuntimeVersion} (${error?.name ?? error})`);
      if (error?.name === 'AccessDeniedException') break;
    }
  }
  return { total: versions.length, deleted, failed };
}

async function main() {
  const args = process.argv.slice(2);
  const agentRuntimeId = args.find(a => !a.startsWith('--'));
  const keepIndex = args.indexOf('--keep');
  const keep = keepIndex >= 0 ? Number(args[keepIndex + 1]) : DEFAULT_KEEP;
  if (!agentRuntimeId || !Number.isInteger(keep) || keep < 1) {
    console.error('Usage: prune-runtime-versions.mjs <agent-runtime-id> [--keep N>=1]');
    process.exit(2);
  }
  try {
    const sdk = await import('@aws-sdk/client-bedrock-agentcore-control');
    const client = new sdk.BedrockAgentCoreControlClient({ region: process.env.AWS_REGION });
    const result = await prune({ client, commands: sdk, agentRuntimeId, keep });
    if (result.failed.length) {
      console.warn(`::warning::Could not delete agent runtime versions: ${result.failed.join(', ')}`);
    }
  } catch (error) {
    console.warn(`::warning::Skipped pruning agent runtime versions: ${error?.name ?? ''} ${error?.message ?? error}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
