import { useEffect, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, PageHeading } from '@olivias/ui';
import { listDonorBees, setDonorBeeStatus, type DonorBee, type DonorBeePage, type DonorBeeStatus } from '../api';
import type { AdminSession } from '../auth/session';
import { usePending } from '../services/pending';
import './community-store.css';

const PAGE_SIZE = 100;

const FILTERS: Array<{ status: DonorBeeStatus; label: string }> = [
  { status: 'pending', label: 'Pending' },
  { status: 'cut', label: 'Cut' },
];

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return '—';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function DonorBeesPage({ session }: { session: AdminSession }) {
  const { refresh } = usePending();
  const [status, setStatus] = useState<DonorBeeStatus>('pending');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<DonorBeePage | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    listDonorBees(session.accessToken, status, page, PAGE_SIZE)
      .then((next) => {
        if (!active) return;
        // The last sign on a later page was just moved: step back a page.
        if (next.data.length === 0 && page > 1) setPage(page - 1);
        else setResult(next);
      })
      .catch((err: Error) => {
        if (active) setLoadError(err.message || 'Unable to load donor bee signs.');
      });
    return () => {
      active = false;
    };
  }, [session.accessToken, status, page, attempt]);

  const show = (next: DonorBeeStatus) => {
    if (next === status) return;
    setResult(null);
    setNotice(null);
    setPage(1);
    setStatus(next);
  };

  const turnTo = (next: number) => {
    setResult(null);
    setPage(next);
  };

  const mark = async (bee: DonorBee) => {
    const next: DonorBeeStatus = bee.status === 'pending' ? 'cut' : 'pending';
    setBusyId(bee.id);
    setNotice(null);
    try {
      await setDonorBeeStatus(session.accessToken, bee.id, next);
      setNotice({ tone: 'success', text: next === 'cut' ? `Marked ${bee.name} as cut.` : `Moved ${bee.name} back to pending.` });
      setResult((current) => current && {
        ...current,
        total: current.total - 1,
        data: current.data.filter((item) => item.id !== bee.id),
      });
      refresh(['donor-bees']);
      setAttempt((value) => value + 1);
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error && err.message ? err.message : 'Unable to update this sign.' });
    } finally {
      setBusyId(null);
    }
  };

  const pages = result ? Math.ceil(result.total / result.limit) : 0;

  return (
    <section className="admin-section">
      <PageHeading title="Donor bee signs">
        <p>Acrylic bee signs for donors, oldest gift first.</p>
      </PageHeading>

      <div className="admin-activity__filters" role="group" aria-label="Show">
        {FILTERS.map((filter) => (
          <button
            key={filter.status}
            type="button"
            aria-pressed={filter.status === status}
            className={`admin-activity__filter ${filter.status === status ? 'is-active' : ''}`.trim()}
            disabled={busyId !== null}
            onClick={() => show(filter.status)}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {notice ? <FormFeedback tone={notice.tone}>{notice.text}</FormFeedback> : null}
      {loadError ? (
        <FormFeedback tone="error">
          {loadError}{' '}
          <Button size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
        </FormFeedback>
      ) : null}
      {!result && !loadError ? <p role="status">Loading signs…</p> : null}

      {result && result.data.length === 0 && result.total === 0 ? (
        <EmptyState compact icon="bed" title={status === 'pending' ? 'No signs waiting to be cut' : 'No signs marked cut yet'}>
          <p>{status === 'pending' ? 'New donor signs will appear here.' : 'Signs you mark as cut will appear here.'}</p>
        </EmptyState>
      ) : null}

      {result && result.data.length > 0 ? (
        <Card>
          <p className="admin-bees__count">
            {result.total.toLocaleString()} {result.total === 1 ? 'sign' : 'signs'} {status === 'pending' ? 'to cut' : 'cut'}
          </p>
          <div className="admin-table-scroll" role="region" aria-label="Donor bee signs" tabIndex={0}>
            <table className="admin-bees">
              <thead>
                <tr>
                  <th scope="col">Name on sign</th>
                  <th scope="col">First gift</th>
                  {status === 'cut' ? <th scope="col">Cut on</th> : null}
                  <th scope="col"><span className="admin-visually-hidden">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {result.data.map((bee) => (
                  <tr key={bee.id}>
                    <th scope="row">{bee.name}</th>
                    <td>{formatDate(bee.firstPaidAt)}</td>
                    {status === 'cut' ? <td>{formatDate(bee.cutAt)}</td> : null}
                    <td>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyId !== null}
                        aria-label={`${bee.status === 'pending' ? 'Mark cut' : 'Back to pending'}: ${bee.name}`}
                        onClick={() => void mark(bee)}
                      >
                        {bee.status === 'pending' ? 'Mark cut' : 'Back to pending'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 ? (
            <div className="admin-bees__pages">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => turnTo(page - 1)}>Previous</Button>
              <span>Page {page} of {pages}</span>
              <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => turnTo(page + 1)}>Next</Button>
            </div>
          ) : null}
        </Card>
      ) : null}
    </section>
  );
}
