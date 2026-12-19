import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card } from '@olivias/ui';
import {
  ApiError,
  acknowledgeContribution,
  listContributions,
  saveContribution,
  voidContribution,
  type InKindCategory,
  type InKindContribution,
  type InKindDraft,
} from '../api';
import { accountingRange } from './accounting-range';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const CATEGORIES: Array<{ id: InKindCategory; label: string }> = [
  { id: 'goods', label: 'Goods' },
  { id: 'services', label: 'Services' },
  { id: 'facilities', label: 'Use of facilities or equipment' },
  { id: 'other', label: 'Other' },
];
const categoryLabel = (id: InKindCategory) => CATEGORIES.find(c => c.id === id)?.label ?? id;

// Donors need a written acknowledgment for contributions of $250 or more.
const ACKNOWLEDGMENT_THRESHOLD_CENTS = 25000;

interface Props { token: string; from: string; to: string }

function Acknowledge({ row, saving, onSave }: {
  row: InKindContribution; saving: boolean; onSave: (row: InKindContribution, date: string) => void;
}) {
  const [today] = useState(() => accountingRange(1).last);
  const [date, setDate] = useState(today);
  // The input is not in a form, so min/max are not enforced on click. The date
  // is set once and cannot be corrected, so check it here (the API does too).
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= row.receivedDate && date <= today;
  return <span className="admin-in-kind__ack">
    <label>Acknowledgment sent
      <input type="date" value={date} min={row.receivedDate} max={today} disabled={saving}
        aria-label={`Acknowledgment date for ${row.donorName}`} aria-invalid={!valid}
        onChange={event => setDate(event.target.value)} />
    </label>
    <Button size="sm" variant="secondary" disabled={saving || !valid} onClick={() => onSave(row, date)}>
      Mark acknowledged
    </Button>
    {!valid && <span role="alert">Choose a date from {row.receivedDate} to today.</span>}
  </span>;
}

export function InKindContributions({ token, from, to }: Props) {
  const [rows, setRows] = useState<InKindContribution[]>();
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState<InKindDraft>();
  const [committed, setCommitted] = useState<InKindContribution>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [rowError, setRowError] = useState('');
  const [notice, setNotice] = useState('');
  const [awaitingOnly, setAwaitingOnly] = useState(false);

  useEffect(() => {
    let active = true;
    setRows(undefined);
    setFailed(false);
    listContributions(token, from, to).then(result => {
      if (active) setRows(result.contributions);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [token, from, to, refresh]);

  function resetDraft() {
    setId(crypto.randomUUID());
    setPending(undefined);
    setCommitted(undefined);
    setError('');
  }

  async function reconcile(attempt: InKindDraft) {
    // Look the immutable ID up on its own received date, whatever range is shown.
    try {
      const result = await listContributions(token, attempt.receivedDate, attempt.receivedDate);
      setCommitted(result.contributions.find(row => row.id === attempt.id));
    } catch {
      // No definitive answer. Keep the original details locked for replay.
    }
  }

  function discard() {
    if (committed || window.confirm('This contribution may already have been saved. Starting over and entering it again could create a duplicate. Discard this draft anyway?')) {
      resetDraft();
      setNotice('');
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || committed) return;
    const fields = new FormData(event.currentTarget);
    const text = (name: string) => String(fields.get(name) ?? '').trim();
    const attempt: InKindDraft = pending ?? {
      id,
      receivedDate: text('receivedDate'),
      donorName: text('donorName'),
      donorEmail: text('donorEmail') || null,
      category: text('category') as InKindCategory,
      description: text('description'),
      valueCents: Math.round(Number(fields.get('value')) * 100),
      valuationBasis: text('valuationBasis'),
    };
    setSaving(true);
    setNotice('');
    setError('');
    try {
      if (!navigator.onLine) throw new Error('Offline. Reconnect and save again.');
      await saveContribution(token, attempt);
      resetDraft();
      setNotice('Contribution saved.');
      setRefresh(value => value + 1);
    } catch (err) {
      // The API refused these details before saving anything: let the operator fix them.
      // Any other failure is uncertain, so lock the draft and replay it unchanged.
      if (!pending && err instanceof ApiError && err.status === 400) {
        setError(err.message);
        return;
      }
      setPending(attempt);
      await reconcile(attempt);
      setRefresh(value => value + 1);
      setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function act(work: () => Promise<unknown>, success: string, failure: string) {
    setSaving(true);
    setNotice('');
    setRowError('');
    try {
      if (!navigator.onLine) throw new Error('Offline. Reconnect and try again.');
      await work();
      setNotice(success);
    } catch (err) {
      setRowError(err instanceof Error && err.message ? err.message : failure);
    } finally {
      setRefresh(value => value + 1);
      setSaving(false);
    }
  }

  function acknowledge(row: InKindContribution, date: string) {
    void act(() => acknowledgeContribution(token, row.id, date),
      `Marked ${row.donorName} acknowledged.`, 'Could not record the acknowledgment. Try again.');
  }

  function cancel(row: InKindContribution) {
    if (!window.confirm(`Void ${row.description} from ${row.donorName} (${usd.format(row.valueCents / 100)})? `
      + 'It stays in the history. Enter a corrected contribution separately.')) return;
    void act(() => voidContribution(token, row.id),
      'Contribution voided. You can now enter a replacement.',
      'Could not confirm the void. Check the history before entering a replacement.');
  }

  const active = rows?.filter(row => !row.voidedAt) ?? [];
  const totalCents = active.reduce((sum, row) => sum + row.valueCents, 0);
  const awaiting = active.filter(row => !row.acknowledgedOn && row.valueCents >= ACKNOWLEDGMENT_THRESHOLD_CENTS);
  const shown = awaitingOnly ? active.filter(row => !row.acknowledgedOn) : rows ?? [];
  const locked = saving || !!pending;

  return <section className="admin-ledger admin-in-kind">
    <h2>In-kind contributions</h2>
    {rows && <div className="admin-finance__totals">
      <Card className="admin-finance__tile">
        <p className="admin-finance__tile-label">In-kind value</p>
        <p className="admin-finance__tile-value">{usd.format(totalCents / 100)}</p>
      </Card>
      <Card className="admin-finance__tile">
        <p className="admin-finance__tile-label">Owed an acknowledgment ($250+)</p>
        <p className="admin-finance__tile-value">{awaiting.length}</p>
      </Card>
    </div>}
    <Card>
      <p>Donated goods, services and use of facilities, at fair market value. Cash and card donations are counted automatically; don't add them here.</p>
      <form key={id} onSubmit={submit}>
        <label>Date received<input disabled={locked} name="receivedDate" type="date" required min={from} max={to} defaultValue={to} /></label>
        <label>Donor<input disabled={locked} name="donorName" required maxLength={200} autoComplete="off" /></label>
        <label>Donor email (optional)<input disabled={locked} name="donorEmail" type="email" maxLength={254} autoComplete="off" /></label>
        <label>Category<select disabled={locked} name="category" defaultValue="goods">
          {CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select></label>
        <label>What was given<input disabled={locked} name="description" required maxLength={500} placeholder="Include quantities" /></label>
        <label>Fair market value (USD)<input disabled={locked} name="value" type="number" inputMode="decimal" min="0.01" max="21474836.47" step="0.01" required /></label>
        <label>How the value was determined<input disabled={locked} name="valuationBasis" required maxLength={500} placeholder="Donor invoice, retail price, comparable rate" /></label>
        <Button type="submit" disabled={saving || !!committed}>{saving ? 'Saving…' : 'Save contribution'}</Button>
        {pending && <Button type="button" variant="secondary" disabled={saving} onClick={discard}>Discard draft and start new</Button>}
      </form>
      {committed ? <p role="status">Already recorded: {committed.description} from {committed.donorName} ({usd.format(committed.valueCents / 100)}, {committed.receivedDate}). Choose a range containing that date to review it.</p>
        : pending && <p>Save unconfirmed. Retrying sends the original details with the same ID.</p>}
      {notice && <p role="status">{notice}</p>}
      {error && !committed && <p role="alert">{error}</p>}
      {rowError && <p role="alert">{rowError}</p>}
      <label className="admin-in-kind__filter">
        <input type="checkbox" checked={awaitingOnly} onChange={event => setAwaitingOnly(event.target.checked)} />
        Only show contributions not yet acknowledged
      </label>
      {failed ? <p role="alert">Unable to load contributions. <Button onClick={() => setRefresh(n => n + 1)}>Retry</Button></p>
        : !rows ? <p role="status">Loading contributions…</p>
        : !shown.length ? <p>{awaitingOnly ? 'Every contribution in this range has been acknowledged.' : 'No in-kind contributions in this range.'}</p>
        : <ul>{shown.map(row => <li key={row.id}>
          <strong>{row.donorName}</strong>
          <strong>{usd.format(row.valueCents / 100)}</strong>
          <span>{row.receivedDate} · {categoryLabel(row.category)}{row.donorEmail ? ` · ${row.donorEmail}` : ''}</span>
          <span>{row.description}</span>
          <span>Valued by: {row.valuationBasis}</span>
          {row.acknowledgedOn && <span>Acknowledged {row.acknowledgedOn}</span>}
          {row.voidedAt
            ? <span>Voided {new Date(row.voidedAt).toLocaleString()} by {row.voidedBy} · Excluded from totals</span>
            : <>
              {!row.acknowledgedOn && <Acknowledge row={row} saving={saving} onSave={acknowledge} />}
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => cancel(row)}>Void contribution</Button>
            </>}
        </li>)}</ul>}
    </Card>
  </section>;
}
