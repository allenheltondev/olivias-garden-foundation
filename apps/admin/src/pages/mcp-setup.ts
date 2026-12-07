import type { McpArea } from '../api';

export type AreaAccess = 'none' | 'read' | 'write';
export type SetupPlatform = 'windows' | 'unix';

export const AREA_LABELS: Record<McpArea, string> = {
  store: 'Store products and orders',
  workshops: 'Workshops and sign-ups',
  content: 'Impact numbers and testimonials',
  queues: 'Seed requests, okra photos, API access',
  reports: 'Dashboard, activity and revenue',
};

/** The scopes a key is minted with: `all:write` / `all:read` when every area agrees. */
export function scopesFor(access: Partial<Record<McpArea, AreaAccess>>, areas: McpArea[]): string[] {
  const levels = areas.map((area) => access[area] ?? 'none');
  if (levels.length > 0 && levels.every((l) => l === 'write')) return ['all:write'];
  if (levels.length > 0 && levels.every((l) => l === 'read')) return ['all:read'];
  return areas.flatMap((area) => {
    const level = access[area] ?? 'none';
    return level === 'none' ? [] : [`${area}:${level}`];
  });
}

/** A short description of a key's scopes, for the list. */
export function describeScopes(scopes: string[], areas: McpArea[]): string {
  const writes = areas.filter((a) => scopes.includes(`${a}:write`));
  const reads = areas.filter((a) => scopes.includes(`${a}:read`) && !writes.includes(a));
  if (areas.length > 0 && writes.length === areas.length) return 'Full access';
  if (areas.length > 0 && reads.length === areas.length) return 'Read only';
  const parts: string[] = [];
  if (writes.length) parts.push(`Read and change ${writes.join(', ')}`);
  if (reads.length) parts.push(`Read ${reads.join(', ')}`);
  return parts.join(' · ') || 'No access';
}

export interface SetupStep {
  title: string;
  detail?: string;
  command?: string;
}

/**
 * How to connect Claude Code. The key never appears in a command: it is pasted
 * at a prompt (or into a shell profile), so it stays out of shell history, and
 * every command reads it from OGF_MCP_KEY, which the repository's .mcp.json uses too.
 */
export function setupSteps(platform: SetupPlatform, serverUrl: string): SetupStep[] {
  if (platform === 'windows') {
    return [
      {
        title: 'Save the key as a user environment variable',
        detail: 'Run this in PowerShell and paste the key when asked. Pasting at the prompt keeps it out of your command history.',
        command: "[Environment]::SetEnvironmentVariable('OGF_MCP_KEY', (Read-Host 'Paste your MCP key'), 'User')",
      },
      {
        title: 'Restart Claude',
        detail: 'Quit and reopen the Claude desktop app, or open a new terminal for the Claude Code CLI, so it sees OGF_MCP_KEY.',
      },
      {
        title: 'In the olivias-garden-foundation repository',
        detail: 'Its .mcp.json already lists the server as ogf-operator. Start Claude Code there, approve ogf-operator when asked, then ask "whoami".',
      },
      {
        title: 'Anywhere else',
        detail: 'Add the server for your user. The key is stored in your Claude Code settings.',
        command: `claude mcp add --transport http --scope user ogf-operator ${serverUrl} --header "Authorization: Bearer $env:OGF_MCP_KEY"`,
      },
    ];
  }
  return [
    {
      title: 'Save the key in your shell profile',
      detail: 'Add this line to ~/.zshrc or ~/.bashrc, with your key in place of the placeholder, then open a new terminal.',
      command: "export OGF_MCP_KEY='ogfmcp_…'",
    },
    {
      title: 'In the olivias-garden-foundation repository',
      detail: 'Its .mcp.json already lists the server as ogf-operator. Start Claude Code there, approve ogf-operator when asked, then ask "whoami".',
    },
    {
      title: 'Anywhere else',
      detail: 'Add the server for your user. The key is stored in your Claude Code settings.',
      command: `claude mcp add --transport http --scope user ogf-operator ${serverUrl} --header "Authorization: Bearer $OGF_MCP_KEY"`,
    },
  ];
}

export function guessPlatform(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): SetupPlatform {
  return /windows/i.test(userAgent) ? 'windows' : 'unix';
}
