import { useCallback, useEffect, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, PageHeading } from '@olivias/ui';
import {
  ApiError,
  exportBulkMailAddresses,
  getBulkMailBatch,
  listBulkMailBatches,
  type BulkMailBatch,
  type BulkMailBatchDetail,
  type MailingList,
} from '../api';
import type { AdminSession } from '../auth/session';
import { SeedTable, SeedTableRow, type SeedTableColumn } from './SeedTable';

const COLUMNS: SeedTableColumn[] = [
  { key: 'batch', label: 'Batch' },
  { key: 'status', label: 'Status' },
  { key: 'packets', label: 'Packets ready', labelWhenStacked: true },
  { key: 'envelopes', label: 'Envelopes ready', labelWhenStacked: true },
  { key: 'requests', label: 'Requests set aside', labelWhenStacked: true },
  { key: 'started', label: 'Started', labelWhenStacked: true },
];

const STATUS_LABEL: Record<BulkMailBatch['status'], string> = {
  preparing: 'Being prepared',
  closing: 'Being closed',
  ready: 'Closed, ready to mail',
  sending: 'Being marked sent',
  sent: 'Sent',
  cancelled: 'Cancelled',
};

/** The API only has a mailing list once a batch is closed. */
const HAS_MAILING_LIST: BulkMailBatch['status'][] = ['ready', 'sending', 'sent'];

const COUNT_LABEL: [keyof BulkMailBatchDetail['counts'], string][] = [
  ['open', 'waiting to be marked sent'],
  ['handled', 'done'],
  ['cancelled', 'cancelled'],
  ['waitlisted', 'on the waitlist'],
  ['leftBatch', 'no longer in the batch'],
];

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—';
}

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

function save(list: MailingList) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([list.csv], { type: 'text/csv;charset=utf-8' }));
  link.download = list.filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function MailingListDownload({ token, batchId }: { token: string; batchId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<MailingList | null>(null);

  async function download() {
    setBusy(true);
    setError('');
    setSaved(null);
    try {
      const list = await exportBulkMailAddresses(token, batchId);
      save(list);
      setSaved(list);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409
        ? 'The batch changed or isn’t ready to export yet. Nothing was downloaded. Try again.'
        : messageOf(err, 'Could not download the mailing list. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="admin-request-card__actions">
        <Button variant="outline" size="sm" loading={busy} onClick={() => void download()}>Download mailing list (CSV)</Button>
      </div>
      {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}
      {saved ? (
        <>
          <FormFeedback tone="success">
            Downloaded {saved.count} {saved.count === 1 ? 'address' : 'addresses'}.
          </FormFeedback>
          {saved.notes.map((note) => <p key={note}>{note}</p>)}
          {saved.issues.length > 0 ? (
            <details>
              <summary>{saved.issues.length} in the file to check before mailing</summary>
              <ul>
                {saved.issues.map((row) => <li key={row.recordId}>Row {row.sequence}, {row.name}: {row.issues.join('; ')}</li>)}
              </ul>
            </details>
          ) : null}
          {saved.excluded.length > 0 ? (
            <details>
              <summary>{saved.excluded.length} left out of the file</summary>
              <ul>{saved.excluded.map((row) => <li key={row.id}>{row.name || row.id}: {row.reason}</li>)}</ul>
            </details>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function BatchDetail({ token, batchId }: { token: string; batchId: string }) {
  const [detail, setDetail] = useState<BulkMailBatchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (offset: number, isActive: () => boolean = () => true) => {
    setLoading(true);
    setError('');
    try {
      const page = await getBulkMailBatch(token, batchId, offset);
      if (!isActive()) return;
      setDetail((current) => (offset > 0 && current
        ? { ...page, requests: [...current.requests, ...page.requests] }
        : page));
    } catch (err) {
      if (isActive()) setError(messageOf(err, 'Could not load this batch.'));
    } finally {
      if (isActive()) setLoading(false);
    }
  }, [token, batchId]);

  useEffect(() => {
    let active = true;
    void load(0, () => active);
    return () => { active = false; };
  }, [load]);

  if (!detail) {
    return error ? (
      <>
        <FormFeedback tone="error">{error}</FormFeedback>
        <div><Button variant="outline" size="sm" onClick={() => void load(0)}>Try again</Button></div>
      </>
    ) : <p role="status">Loading batch…</p>;
  }

  const { batch, counts, requests, nextOffset } = detail;
  const facts: [string, string | null][] = [
    ['Requests', COUNT_LABEL.filter(([key]) => counts[key] > 0).map(([key, label]) => `${counts[key]} ${label}`).join(' · ')
      || 'None set aside yet. Closing the batch does that.'],
    ['Mail tiers', batch.includedTiers?.join(', ') || null],
    ['Came up short', batch.shortfall ? `${batch.shortfall} fewer requests than the ${batch.targetCount} asked for` : null],
    ['Closed', batch.readyAt && formatDate(batch.readyAt)],
    ['Sent', batch.sentAt && `${formatDate(batch.sentAt)}${batch.sentCount == null ? '' : ` · ${batch.sentCount} marked done`}`],
    ['Cancelled', batch.cancelledAt && formatDate(batch.cancelledAt)],
    ['Reason', batch.cancelReason],
    ['Still releasing', batch.releaseRemaining ? `${batch.releaseRemaining} requests not back in the open queue yet` : null],
    ['Notes', batch.notes],
  ];

  return (
    <div className="seed-batch">
      <dl className="admin-request-card__details">
        {facts.map(([label, value]) => (value ? <div key={label}><dt>{label}</dt><dd>{value}</dd></div> : null))}
      </dl>
      {HAS_MAILING_LIST.includes(batch.status) ? <MailingListDownload token={token} batchId={batch.id} /> : null}
      {requests.length > 0 ? (
        <details>
          <summary>Who is in this batch</summary>
          <ul className="seed-batch__people">
            {requests.map((request) => (
              <li key={request.id}>
                {[
                  request.name || 'Unknown contributor',
                  [request.shippingAddress?.city, request.shippingAddress?.region].filter(Boolean).join(', '),
                ].filter(Boolean).join(' · ')}
              </li>
            ))}
          </ul>
          {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}
          {nextOffset !== null ? (
            <Button variant="outline" size="sm" loading={loading} onClick={() => void load(nextOffset)}>Show more</Button>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}

/** Read-only view of the bulk mailings run through the assistant. */
export function SeedBatchesPage({ session }: { session: AdminSession }) {
  const token = session.accessToken;
  const [batches, setBatches] = useState<BulkMailBatch[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadCount, setLoadCount] = useState(0);
  const [error, setError] = useState('');
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    setLoading(true);
    try {
      const next = await listBulkMailBatches(token);
      if (!isActive()) return;
      setBatches(next);
      setLoadCount((n) => n + 1);
      setError('');
    } catch (err) {
      if (isActive()) setError(messageOf(err, 'Could not load mailing batches.'));
    } finally {
      if (isActive()) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  const toggle = (id: string) => setOpenIds((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  return (
    <section className="admin-section">
      <div className="admin-section__header">
        <PageHeading title="Mailing batches">
          <p>Seed packets mailed in bulk. Recording progress, closing, marking sent and cancelling are done through your AI assistant.</p>
        </PageHeading>
        <Button className="admin-refresh-action" variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
          Refresh
        </Button>
      </div>

      {error ? (
        <>
          <FormFeedback tone="error">{error}</FormFeedback>
          <div><Button variant="outline" onClick={() => void load()} loading={loading}>Try again</Button></div>
        </>
      ) : null}

      {batches === null ? (
        loading && !error ? <Card><p role="status">Loading mailing batches…</p></Card> : null
      ) : batches.length === 0 ? (
        <EmptyState compact icon="seeds" title="No mailing batches yet">
          <p>Ask your AI assistant to start one, and it will show here.</p>
        </EmptyState>
      ) : (
        <SeedTable label="Mailing batches" columns={COLUMNS} layout="batches" busy={loading}>
          {batches.map((batch) => (
            <SeedTableRow
              key={batch.id}
              columns={COLUMNS}
              open={openIds.has(batch.id)}
              onToggle={() => toggle(batch.id)}
              cells={{
                batch: batch.label || `Batch from ${formatDate(batch.openedAt)}`,
                status: STATUS_LABEL[batch.status] ?? batch.status,
                packets: batch.packetsPrepared,
                envelopes: batch.envelopesPrepared,
                requests: batch.requestCount,
                started: formatDate(batch.openedAt),
              }}
            >
              {/* Remounts on Refresh so an open batch is fetched again too. */}
              {() => <BatchDetail key={loadCount} token={token} batchId={batch.id} />}
            </SeedTableRow>
          ))}
        </SeedTable>
      )}
    </section>
  );
}
