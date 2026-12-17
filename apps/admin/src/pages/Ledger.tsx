import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card } from '@olivias/ui';
import { getReceipt, listEntries, saveEntry, type FinanceEntry } from '../api';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

async function resizeReceipt(file: File) {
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
      setSrc('data:image/jpeg;base64,' + (await getReceipt(token, id)).receipt);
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
    {src && <img src={src} alt="Expense receipt" />}
  </>;
}

interface Props { token: string; from: string; to: string; revenue?: number }

export function Ledger({ token, from, to, revenue }: Props) {
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const [entries, setEntries] = useState<FinanceEntry[]>();
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<FinanceEntry['kind']>('expense');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setSaving(true);
    setNotice('');
    setError('');
    try {
      if (!navigator.onLine) throw new Error('Offline. Reconnect and save again.');
      const file = fields.get('receipt');
      const receipt = file instanceof File && file.size ? await resizeReceipt(file) : undefined;
      await saveEntry(token, {
        id, kind, receipt, entryDate: String(fields.get('date')),
        description: String(fields.get('description')).trim(),
        amountCents: Math.round(Number(fields.get('amount')) * 100),
      });
      form.reset();
      setKind('expense');
      setId(crypto.randomUUID());
      setNotice('Entry saved.');
      setRefresh(value => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const sum = (type: FinanceEntry['kind']) => entries?.reduce((total, row) =>
    total + (row.kind === type ? row.amountCents : 0), 0) ?? 0;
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
      <form onSubmit={submit}>
        <label>Type<select disabled={saving} value={kind} onChange={e => setKind(e.target.value === 'income' ? 'income' : 'expense')}>
          <option value="expense">Expense</option><option value="income">Income</option>
        </select></label>
        <label>Date<input disabled={saving} name="date" type="date" required min={from} max={to} defaultValue={today >= from && today <= to ? today : to} /></label>
        <label>Amount (USD)<input disabled={saving} name="amount" type="number" inputMode="decimal" min="0.01" max="21474836.47" step="0.01" required /></label>
        <label>Description<input disabled={saving} name="description" required maxLength={200} /></label>
        {kind === 'expense' && <label>Receipt (optional)<input disabled={saving} name="receipt" type="file" accept="image/jpeg,image/png,image/webp" /></label>}
        <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save entry'}</Button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {failed ? <p role="alert">Unable to load entries. <Button onClick={() => setRefresh(n => n + 1)}>Retry</Button></p>
        : !entries ? <p role="status">Loading entries…</p>
        : !entries.length ? <p>No manual entries in this range.</p>
        : <ul>{entries.map(row => <li key={row.id}>
          <strong>{row.description}</strong>
          <strong>{usd.format(row.amountCents / 100)}</strong>
          <span>{row.entryDate} · {row.kind}</span>
          {row.hasReceipt && <Receipt token={token} id={row.id} />}
        </li>)}</ul>}
    </Card>
  </section>;
}
