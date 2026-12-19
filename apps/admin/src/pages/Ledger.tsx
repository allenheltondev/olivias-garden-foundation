import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card } from '@olivias/ui';
import { attachReceipt, getReceipt, listEntries, saveEntry, voidEntry, type FinanceEntry } from '../api';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const receiptTypes = 'application/pdf,image/jpeg,image/png,image/webp';

async function encodeReceipt(file: File) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > 2097152) throw new Error('Choose a PDF no larger than 2 MiB.');
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error('Could not read this PDF.'));
      reader.readAsDataURL(file);
    });
  }
  if (file.size > 20000000) throw new Error('Choose an image under 20 MB.');
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('Unable to read this image. Try a JPEG or PNG.');
  });
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2200 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Image processing unavailable.');
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const jpeg = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
  if (!jpeg || jpeg.length > 2796204) throw new Error('Choose a smaller receipt image.');
  return jpeg;
}

function Receipt({ token, id }: { token: string; id: string }) {
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function toggle() {
    if (src) return setSrc('');
    setBusy(true);
    setFailed(false);
    try {
      const { receipt, mimeType = 'image/jpeg' } = await getReceipt(token, id);
      setSrc(`data:${mimeType};base64,${receipt}`);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <Button size="sm" variant="secondary" disabled={busy} onClick={toggle}>
      {busy ? 'Opening…' : src ? 'Hide receipt' : 'View receipt'}
    </Button>
    {failed && <span role="alert">Could not load receipt. Try again.</span>}
    {src && (src.startsWith('data:application/pdf;')
      ? <a href={src} download={`receipt-${id}.pdf`}>Download PDF receipt</a>
      : <img src={src} alt="Expense receipt" />)}
  </>;
}

interface Props { token: string; from: string; to: string; revenue?: number }

export function Ledger({ token, from, to, revenue }: Props) {
  const [entries, setEntries] = useState<FinanceEntry[]>();
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<FinanceEntry['kind']>('expense');
  const [pending, setPending] = useState<Parameters<typeof saveEntry>[1]>();
  const [committed, setCommitted] = useState<FinanceEntry>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [entryError, setEntryError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setEntries(undefined);
    setFailed(false);
    listEntries(token, from, to).then(result => {
      if (active) setEntries(result.entries);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [token, from, to, refresh]);

  function resetDraft() {
    setKind('expense');
    setId(crypto.randomUUID());
    setPending(undefined);
    setCommitted(undefined);
    setError('');
    setNotice('');
  }

  async function upload(row: FinanceEntry, file: File) {
    setSaving(true);
    setNotice('');
    setEntryError('');
    try {
      if (!navigator.onLine) throw new Error('Offline. Reconnect and try again.');
      await attachReceipt(token, row.id, await encodeReceipt(file));
      setNotice(`Receipt attached to ${row.description}.`);
      setRefresh(value => value + 1);
    } catch (err) {
      setEntryError(err instanceof Error ? err.message : 'Could not attach receipt. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function cancelEntry(row: FinanceEntry) {
    if (!window.confirm('Void ' + row.description + ' (' + usd.format(row.amountCents / 100)
      + ')? The original and any receipt will remain in the history. Enter a replacement separately.')) return;
    setSaving(true);
    setNotice('');
    setEntryError('');
    try {
      await voidEntry(token, row.id);
      setNotice('Entry voided. You can now enter a replacement.');
    } catch {
      setEntryError('Could not confirm the void. Check the history before entering a replacement.');
    } finally {
      setRefresh(value => value + 1);
      setSaving(false);
    }
  }

  async function reconcile(attempt: Parameters<typeof saveEntry>[1]) {
    // The report can change while the request is in flight. Query the original
    // accounting day and match the immutable ID independently of that report.
    try {
      const result = await listEntries(token, attempt.entryDate, attempt.entryDate);
      setCommitted(result.entries.find(row => row.id === attempt.id));
    } catch {
      // No definitive answer. Keep the original payload locked for replay.
    }
  }

  function discard() {
    if (committed || window.confirm('This entry may already have been saved. Starting over and entering it again could create a duplicate. Discard this draft anyway?')) {
      resetDraft();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || committed) return;
    let attempt = pending;
    const fields = new FormData(event.currentTarget);
    setSaving(true);
    setNotice('');
    setError('');
    try {
      if (!navigator.onLine) throw new Error('Offline. Reconnect and save again.');
      if (!attempt) {
        const file = fields.get('receipt');
        const receipt = file instanceof File && file.size ? await encodeReceipt(file) : undefined;
        attempt = {
          id, kind, receipt, entryDate: String(fields.get('date')),
          description: String(fields.get('description')).trim(),
          amountCents: Math.round(Number(fields.get('amount')) * 100),
        };
      }
      await saveEntry(token, attempt);
      resetDraft();
      setNotice('Entry saved.');
      setRefresh(value => value + 1);
    } catch (err) {
      if (attempt) {
        setPending(attempt);
        await reconcile(attempt);
        setRefresh(value => value + 1);
      }
      setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const sum = (type: FinanceEntry['kind']) => entries?.reduce((total, row) =>
    total + (!row.voidedAt && row.kind === type ? row.amountCents : 0), 0) ?? 0;
  const expenses = sum('expense');
  const income = revenue === undefined ? undefined : revenue + sum('income');
  const totals = { Income: income, Expenses: expenses, Net: income === undefined ? undefined : income - expenses };

  return <section className="admin-ledger">
    {entries && <div className="admin-finance__totals">
      {Object.entries(totals).map(([label, cents]) => <Card key={label} className="admin-finance__tile">
        <p className="admin-finance__tile-label">{label}</p>
        <p className="admin-finance__tile-value">{cents === undefined ? '—' : usd.format(cents / 100)}</p>
      </Card>)}
    </div>}
    <Card>
      <h2>Manual entries</h2>
      <p>Income includes donations and merchandise shown below. Only add other income here. Record expenses once, including shipping and fees.</p>
      <form key={id} onSubmit={submit}>
        <label>Type<select disabled={saving || !!pending} value={kind} onChange={e => setKind(e.target.value === 'income' ? 'income' : 'expense')}>
          <option value="expense">Expense</option><option value="income">Income</option>
        </select></label>
        <label>Date<input disabled={saving || !!pending} name="date" type="date" required min={from} max={to} defaultValue={to} /></label>
        <label>Amount (USD)<input disabled={saving || !!pending} name="amount" type="number" inputMode="decimal" min="0.01" max="21474836.47" step="0.01" required /></label>
        <label>Description<input disabled={saving || !!pending} name="description" required maxLength={200} /></label>
        {kind === 'expense' && <label>Receipt (optional PDF or image)<input disabled={saving || !!pending} name="receipt" type="file" accept={receiptTypes} /></label>}
        <Button type="submit" disabled={saving || !!committed}>{saving ? 'Saving…' : 'Save entry'}</Button>
        {pending && <Button type="button" variant="secondary" disabled={saving} onClick={discard}>Discard draft and start new</Button>}
      </form>
      {committed ? <p role="status">Already recorded as {committed.description} ({usd.format(committed.amountCents / 100)}, {committed.entryDate}, {committed.kind}). Choose a range containing that date to review it.</p>
        : pending && <p>Save unconfirmed. Retrying sends the original details and receipt with the same ID.</p>}
      {notice && <p role="status">{notice}</p>}
      {error && !committed && <p role="alert">{error}</p>}
      {entryError && <p role="alert">{entryError}</p>}
      {failed ? <p role="alert">Unable to load entries. <Button onClick={() => setRefresh(n => n + 1)}>Retry</Button></p>
        : !entries ? <p role="status">Loading entries…</p>
        : !entries.length ? <p>No manual entries in this range.</p>
        : <ul>{entries.map(row => <li key={row.id}>
          <strong>{row.description}</strong>
          <strong>{usd.format(row.amountCents / 100)}</strong>
          <span>{row.entryDate} · {row.kind}</span>
          {row.voidedAt
            ? <span>Voided {new Date(row.voidedAt).toLocaleString()} by {row.voidedBy} · Excluded from totals</span>
            : <Button size="sm" variant="secondary" disabled={saving} onClick={() => cancelEntry(row)}>Void entry</Button>}
          {!row.hasReceipt && row.kind === 'expense' && !row.voidedAt &&
            <label>Attach receipt
              <input type="file" accept={receiptTypes} disabled={saving}
                aria-label={`Attach receipt to ${row.description}`}
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void upload(row, file);
                }} />
            </label>}
          {row.hasReceipt && <Receipt token={token} id={row.id} />}
        </li>)}</ul>}
    </Card>
  </section>;
}
