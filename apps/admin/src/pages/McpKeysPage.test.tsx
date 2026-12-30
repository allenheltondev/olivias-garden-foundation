// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMcpKey,
  getMcpKeysUrl,
  listMcpKeys,
  McpKeysError,
  revokeMcpKey,
  type McpKey,
  type McpKeyList,
} from '../api';
import { McpKeysPage } from './McpKeysPage';
import { describeScopes, scopesFor, setupSteps } from './mcp-setup';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    McpKeysError: actual.McpKeysError,
    getMcpKeysUrl: vi.fn(),
    listMcpKeys: vi.fn(),
    createMcpKey: vi.fn(),
    revokeMcpKey: vi.fn(),
  };
});
vi.mock('../auth/reauth', () => ({ signInAgain: vi.fn() }));

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };
const AREAS = ['store', 'workshops', 'content', 'queues', 'reports', 'expenses', 'partners'] as McpKeyList['areas'];
const SERVER = 'https://api.example.org/mcp';
const KEY = 'ogfmcp_0123456789abcdef.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function key(overrides: Partial<McpKey> = {}): McpKey {
  return {
    id: '0123456789abcdef',
    label: 'laptop claude',
    scopes: AREAS.map((a) => `${a}:write`),
    operatorEmail: 'admin@example.com',
    mine: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-03-01T00:00:00.000Z',
    lastUsedAt: null,
    expired: false,
    ...overrides,
  };
}

function list(overrides: Partial<McpKeyList> = {}): McpKeyList {
  return {
    keys: [],
    serverUrl: SERVER,
    areas: AREAS,
    maxActiveKeys: 5,
    mintAllowedUntil: '2099-01-01T00:00:00.000Z',
    ...overrides,
  };
}

afterEach(cleanup);
beforeEach(() => {
  vi.mocked(getMcpKeysUrl).mockReset().mockReturnValue(`${SERVER}/keys`);
  vi.mocked(listMcpKeys).mockReset();
  vi.mocked(createMcpKey).mockReset();
  vi.mocked(revokeMcpKey).mockReset();
});

describe('AI assistant page', () => {
  it('creates a key as full access, shows it once with setup steps, and forgets it on Done', async () => {
    vi.mocked(listMcpKeys).mockResolvedValueOnce(list()).mockResolvedValueOnce(list({ keys: [key()] }));
    vi.mocked(createMcpKey).mockResolvedValueOnce({ key: KEY, info: key(), serverUrl: SERVER });
    render(<McpKeysPage session={session} />);

    expect(await screen.findByRole('heading', { name: 'No keys yet' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'laptop claude' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    });

    expect(createMcpKey).toHaveBeenCalledWith('token', { label: 'laptop claude', scopes: ['all:write'], days: 90 });
    expect(screen.getByLabelText('New MCP key').textContent).toBe(KEY);
    expect(screen.getByRole('heading', { name: 'Set it up' })).toBeTruthy();
    // Setup commands read the key from OGF_MCP_KEY; the key itself is never in a command.
    for (const pre of document.querySelectorAll('.admin-mcp__steps pre')) {
      expect(pre.textContent).not.toContain(KEY);
    }
    expect(await screen.findByRole('list', { name: 'MCP keys' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(KEY)).toBeNull();
  });

  it('sends only the areas chosen, at the level chosen', async () => {
    vi.mocked(listMcpKeys).mockResolvedValue(list());
    vi.mocked(createMcpKey).mockResolvedValueOnce({ key: KEY, info: key(), serverUrl: SERVER });
    render(<McpKeysPage session={session} />);
    await screen.findByLabelText('Name');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'reader' } });
    fireEvent.change(screen.getByLabelText('Store products and orders'), { target: { value: 'read' } });
    for (const area of ['Workshops and sign-ups', 'Impact numbers and testimonials', 'Seed requests, okra photos, API access', 'Partners, outreach and satellite growers']) {
      fireEvent.change(screen.getByLabelText(area), { target: { value: 'none' } });
    }
    fireEvent.change(screen.getByLabelText('Expenses, receipts, in-kind gifts and offline (cash and cheque) donations'), { target: { value: 'read' } });
    fireEvent.change(screen.getByLabelText('Expires after'), { target: { value: '30' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    });
    expect(createMcpKey).toHaveBeenCalledWith('token', { label: 'reader', scopes: ['store:read', 'reports:write', 'expenses:read'], days: 30 });
  });

  it('asks for a fresh sign-in instead of showing the form when the session is too old', async () => {
    const onSignInAgain = vi.fn();
    vi.mocked(listMcpKeys).mockResolvedValue(list({ mintAllowedUntil: null }));
    render(<McpKeysPage session={session} onSignInAgain={onSignInAgain} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    expect(onSignInAgain).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Create key' })).toBeNull();
  });

  it('switches to the sign-in prompt when the server says the sign-in has gone stale', async () => {
    vi.mocked(listMcpKeys).mockResolvedValue(list());
    vi.mocked(createMcpKey).mockRejectedValueOnce(new McpKeysError('sign in again', 'reauth_required', 403));
    render(<McpKeysPage session={session} />);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'laptop' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    });
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy();
    expect(screen.queryByLabelText('New MCP key')).toBeNull();
  });

  it('refuses a bad name before calling the server, and shows server errors', async () => {
    vi.mocked(listMcpKeys).mockResolvedValue(list());
    vi.mocked(createMcpKey).mockRejectedValueOnce(new McpKeysError('You already have 5 active keys.', 'key_limit', 409));
    render(<McpKeysPage session={session} />);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ann <ann@example.org>' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText(/Name the key/)).toBeTruthy();
    expect(createMcpKey).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'laptop' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('You already have 5 active keys.');
  });

  it('hides the form at the key limit, and revokes after confirming', async () => {
    const mine = Array.from({ length: 5 }, (_, i) => key({ id: `000000000000000${i}`, label: `k${i}` }));
    const theirs = key({ id: 'ffffffffffffffff', label: 'their laptop', mine: false, operatorEmail: 'other@example.org' });
    vi.mocked(listMcpKeys).mockResolvedValue(list({ keys: [...mine, theirs] }));
    vi.mocked(revokeMcpKey).mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<McpKeysPage session={session} />);

    expect(await screen.findByText(/the most allowed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create key' })).toBeNull();

    const row = screen.getByRole('heading', { name: 'their laptop' }).closest('li')!;
    expect(within(row).getByText(/other@example.org/)).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
    expect(revokeMcpKey).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
    });
    expect(confirm.mock.calls[1][0]).toContain('other@example.org');
    expect(revokeMcpKey).toHaveBeenCalledWith('token', 'ffffffffffffffff');
    confirm.mockRestore();
  });

  it('says so when this environment has no keys endpoint, and offers retry on a load error', async () => {
    vi.mocked(getMcpKeysUrl).mockReturnValue(null);
    render(<McpKeysPage session={session} />);
    expect(screen.getByRole('heading', { name: "MCP keys aren't available here" })).toBeTruthy();
    expect(listMcpKeys).not.toHaveBeenCalled();
    cleanup();

    vi.mocked(getMcpKeysUrl).mockReturnValue(`${SERVER}/keys`);
    vi.mocked(listMcpKeys).mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce(list());
    render(<McpKeysPage session={session} />);
    expect(await screen.findByText(/Service unavailable/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(await screen.findByRole('heading', { name: 'No keys yet' })).toBeTruthy();
  });
});

describe('MCP setup helpers', () => {
  it('collapses uniform access to all:read / all:write and drops no-access areas', () => {
    expect(scopesFor({ store: 'write', workshops: 'write', content: 'write', queues: 'write', reports: 'write', expenses: 'write', partners: 'write' }, AREAS)).toEqual(['all:write']);
    expect(scopesFor({ store: 'read', workshops: 'read', content: 'read', queues: 'read', reports: 'read', expenses: 'read', partners: 'read' }, AREAS)).toEqual(['all:read']);
    expect(scopesFor({ store: 'write', queues: 'read' }, AREAS)).toEqual(['store:write', 'queues:read']);
    expect(scopesFor({}, AREAS)).toEqual([]);
  });

  it('describes scopes in plain words', () => {
    expect(describeScopes(AREAS.map((a) => `${a}:write`), AREAS)).toBe('Full access');
    expect(describeScopes(AREAS.map((a) => `${a}:read`), AREAS)).toBe('Read only');
    expect(describeScopes(['store:write', 'queues:read'], AREAS)).toBe('Read and change store · Read queues');
  });

  it('gives PowerShell steps that paste the key at a prompt, and POSIX steps', () => {
    const windows = setupSteps('windows', SERVER).map((s) => s.command ?? '').join('\n');
    expect(windows).toContain("Read-Host 'Paste your MCP key'");
    // A single-quoted literal that no shell expands: the key is never a process
    // argument, and Claude Code fills it in from OGF_MCP_KEY when it connects.
    expect(windows).toContain(`ogf-operator ${SERVER} --header 'Authorization: Bearer \${OGF_MCP_KEY}'`);
    expect(windows).not.toContain('$env:OGF_MCP_KEY');
    const unix = setupSteps('unix', SERVER).map((s) => s.command ?? '').join('\n');
    expect(unix).toContain("--header 'Authorization: Bearer ${OGF_MCP_KEY}'");
    expect(unix).not.toContain('"Authorization: Bearer $OGF_MCP_KEY"');
  });
});
