import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, Input, PageHeading, Select } from '@olivias/ui';
import {
  createMcpKey,
  getMcpKeysUrl,
  listMcpKeys,
  McpKeysError,
  revokeMcpKey,
  type McpArea,
  type McpKey,
  type McpKeyList,
  type MintedMcpKey,
} from '../api';
import type { AdminSession } from '../auth/session';
import { signInAgain } from '../auth/reauth';
import {
  AREA_LABELS,
  describeScopes,
  guessPlatform,
  scopesFor,
  setupSteps,
  type AreaAccess,
  type SetupPlatform,
} from './mcp-setup';

export interface McpKeysPageProps {
  session: AdminSession;
  /** For tests; defaults to the real sign-out-and-back flow. */
  onSignInAgain?: () => void;
}

const ACCESS_OPTIONS = [
  { value: 'write', label: 'Read and change' },
  { value: 'read', label: 'Read only' },
  { value: 'none', label: 'No access' },
];

const LIFETIME_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '1 year' },
];

const LABEL_SHAPE = /^[A-Za-z0-9 ._:/-]+$/;

function formatDate(value: string | null): string {
  if (!value) return 'Never';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function SetupInstructions({ serverUrl }: { serverUrl: string }) {
  const [platform, setPlatform] = useState<SetupPlatform>(() => guessPlatform());
  return (
    <div className="admin-mcp__setup">
      <div className="admin-tabs" role="tablist" aria-label="Your computer">
        {(
          [
            ['windows', 'Windows'],
            ['unix', 'macOS or Linux'],
          ] as const
        ).map(([id, label]) => (
          <Button
            key={id}
            size="sm"
            variant={platform === id ? 'primary' : 'ghost'}
            role="tab"
            aria-selected={platform === id}
            onClick={() => setPlatform(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      <ol className="admin-mcp__steps">
        {setupSteps(platform, serverUrl).map((step) => (
          <li key={step.title}>
            <strong>{step.title}</strong>
            {step.detail ? <p>{step.detail}</p> : null}
            {step.command ? <pre className="admin-mcp__code"><code>{step.command}</code></pre> : null}
          </li>
        ))}
      </ol>
      <p className="admin-mcp__note">
        Server address: <code>{serverUrl}</code>. Any MCP client that can send an{' '}
        <code>Authorization: Bearer &lt;key&gt;</code> header works the same way.
      </p>
    </div>
  );
}

function KeyRow({
  item,
  areas,
  busy,
  onRevoke,
}: {
  item: McpKey;
  areas: McpArea[];
  busy: boolean;
  onRevoke: (item: McpKey) => void;
}) {
  return (
    <li>
      <Card padding="6">
        <h3>{item.label}</h3>
        <p>
          {item.mine ? 'Yours' : (item.operatorEmail ?? 'Another admin')} · {describeScopes(item.scopes, areas)}
        </p>
        <p>
          Created {formatDate(item.createdAt)} ·{' '}
          {item.expired ? <strong>Expired {formatDate(item.expiresAt)}</strong> : `Expires ${formatDate(item.expiresAt)}`} ·
          Last used {formatDate(item.lastUsedAt)}
        </p>
        <div className="admin-actions">
          <Button variant="danger" size="sm" disabled={busy} onClick={() => onRevoke(item)}>
            {item.expired ? 'Remove' : 'Revoke'}
          </Button>
        </div>
      </Card>
    </li>
  );
}

export function McpKeysPage({ session, onSignInAgain }: McpKeysPageProps) {
  const available = getMcpKeysUrl() !== null;
  const [data, setData] = useState<McpKeyList | null>(null);
  const [loading, setLoading] = useState(available);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [label, setLabel] = useState('');
  const [labelError, setLabelError] = useState<string | undefined>();
  const [access, setAccess] = useState<Partial<Record<McpArea, AreaAccess>>>({});
  const [days, setDays] = useState('90');
  const [creating, setCreating] = useState(false);
  const [minted, setMinted] = useState<MintedMcpKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const loadId = useRef(0);

  const reauth = onSignInAgain ?? (() => void signInAgain());

  const load = useCallback(() => {
    if (!available) return Promise.resolve();
    loadId.current += 1;
    const thisLoad = loadId.current;
    setLoading(true);
    return listMcpKeys(session.accessToken)
      .then((next) => {
        if (loadId.current !== thisLoad) return;
        setData(next);
        setNeedsSignIn(next.mintAllowedUntil === null);
        setLoadError(null);
      })
      .catch((err: Error) => {
        if (loadId.current !== thisLoad) return;
        setLoadError(err.message || 'Unable to load MCP keys.');
      })
      .finally(() => {
        if (loadId.current === thisLoad) setLoading(false);
      });
  }, [available, session.accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const areas = data?.areas ?? [];
  const accessFor = (area: McpArea): AreaAccess => access[area] ?? 'write';
  const scopes = scopesFor(Object.fromEntries(areas.map((a) => [a, accessFor(a)])), areas);
  const activeMine = (data?.keys ?? []).filter((k) => k.mine && !k.expired).length;
  const atLimit = data ? activeMine >= data.maxActiveKeys : false;

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = label.trim();
    if (!trimmed || trimmed.length > 60 || !LABEL_SHAPE.test(trimmed)) {
      setLabelError('Name the key in up to 60 letters, digits, spaces or . _ : / -, e.g. "laptop claude".');
      return;
    }
    if (scopes.length === 0) {
      setActionError('Give the key access to at least one area.');
      return;
    }
    setLabelError(undefined);
    setActionError(null);
    setCreating(true);
    try {
      const result = await createMcpKey(session.accessToken, { label: trimmed, scopes, days: Number(days) });
      setMinted(result);
      setCopied(false);
      setLabel('');
      await load();
    } catch (err) {
      if (err instanceof McpKeysError && err.code === 'reauth_required') {
        setNeedsSignIn(true);
      } else {
        setActionError((err as Error).message || 'The key could not be created.');
      }
    } finally {
      setCreating(false);
    }
  };

  const copy = async () => {
    if (!minted) return;
    try {
      await navigator.clipboard.writeText(minted.key);
      setCopied(true);
    } catch {
      setActionError('Copy failed. Select the key and copy it yourself.');
    }
  };

  const revoke = async (item: McpKey) => {
    const who = item.mine ? '' : ` It belongs to ${item.operatorEmail ?? 'another admin'}.`;
    if (!window.confirm(`Revoke "${item.label}"? Anything using it stops working right away.${who}`)) return;
    setBusyId(item.id);
    setActionError(null);
    try {
      await revokeMcpKey(session.accessToken, item.id);
      await load();
    } catch (err) {
      setActionError((err as Error).message || 'The key could not be revoked.');
    } finally {
      setBusyId(null);
    }
  };

  const serverUrl = minted?.serverUrl ?? data?.serverUrl ?? null;

  return (
    <section className="admin-section">
      <PageHeading title="Assistant keys">
        <p>
          Connect Claude or another AI assistant to the operator MCP server to run the back office in
          conversation. A key acts as you: everything it changes is recorded under your name, and it stops
          working if you leave the admin group.
        </p>
      </PageHeading>

      {!available ? (
        <EmptyState compact icon="journal" title="MCP keys aren't available here">
          <p>This environment has no shared API domain. Use <code>npm run mcp:keys</code> with AWS credentials instead.</p>
        </EmptyState>
      ) : null}

      {loading && !data ? <p>Loading keys…</p> : null}

      {loadError ? (
        <FormFeedback tone="error">
          {loadError}{' '}
          <Button size="sm" variant="ghost" onClick={() => void load()}>
            Try again
          </Button>
        </FormFeedback>
      ) : null}

      {minted ? (
        <Card padding="6" className="admin-mcp__minted">
          <div role="status">
            <h2>Copy your new key now</h2>
            <p>This is the only time it is shown. If you lose it, revoke it and create another.</p>
            <pre className="admin-mcp__code">
              <code aria-label="New MCP key">{minted.key}</code>
            </pre>
            <div className="admin-actions">
              <Button size="sm" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy key'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMinted(null)}>
                Done
              </Button>
            </div>
          </div>
          {serverUrl ? (
            <>
              <h3>Set it up</h3>
              <SetupInstructions serverUrl={serverUrl} />
            </>
          ) : null}
        </Card>
      ) : null}

      {data ? (
        <Card padding="6">
          <h2>Create a key</h2>
          {needsSignIn ? (
            <FormFeedback tone="info">
              For your security, keys can only be created within 15 minutes of signing in.{' '}
              <Button size="sm" onClick={reauth}>
                Sign in again
              </Button>
            </FormFeedback>
          ) : atLimit ? (
            <FormFeedback tone="info">
              You have {data.maxActiveKeys} active keys, the most allowed. Revoke one you no longer use to create another.
            </FormFeedback>
          ) : (
            <form className="admin-form" onSubmit={(e) => void create(e)} noValidate>
              <Input
                label="Name"
                value={label}
                maxLength={60}
                placeholder="laptop claude"
                error={labelError}
                onChange={(e) => setLabel(e.target.value)}
              />
              {areas.map((area) => (
                <Select
                  key={area}
                  label={AREA_LABELS[area] ?? area}
                  value={accessFor(area)}
                  options={ACCESS_OPTIONS}
                  onChange={(value) => setAccess((current) => ({ ...current, [area]: value as AreaAccess }))}
                />
              ))}
              <Select label="Expires after" value={days} options={LIFETIME_OPTIONS} onChange={setDays} />
              <div className="admin-form__actions">
                <Button type="submit" disabled={creating}>
                  {creating ? 'Creating…' : 'Create key'}
                </Button>
              </div>
            </form>
          )}
          {actionError ? <FormFeedback tone="error">{actionError}</FormFeedback> : null}
        </Card>
      ) : null}

      {data ? (
        <>
          <h2>Keys</h2>
          {data.keys.length === 0 ? (
            <EmptyState compact icon="journal" title="No keys yet">
              <p>Create a key above to connect an AI assistant.</p>
            </EmptyState>
          ) : (
            <ul className="admin-list" aria-label="MCP keys">
              {data.keys.map((item) => (
                <KeyRow key={item.id} item={item} areas={areas} busy={busyId === item.id} onRevoke={(k) => void revoke(k)} />
              ))}
            </ul>
          )}
        </>
      ) : null}

      {data?.serverUrl && !minted ? (
        <Card padding="6">
          <h2>Setting up a key</h2>
          <SetupInstructions serverUrl={data.serverUrl} />
        </Card>
      ) : null}
    </section>
  );
}

export default McpKeysPage;
