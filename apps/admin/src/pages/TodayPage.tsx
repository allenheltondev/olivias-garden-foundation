import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, EmptyState, FormFeedback, PageHeading, SectionHeading } from '@olivias/ui';
import { listActivity, type ActivityEvent } from '../api';
import type { AdminSession } from '../auth/session';
import { ActivityDetails } from '../components/ActivityDetails';
import { usePending, type PendingEntry, type PendingId } from '../services/pending';

interface Queue {
  id: PendingId;
  label: string;
  /** Where the work is done. Left out when it is only done through the assistant. */
  to?: string;
  hint?: string;
}

const QUEUES: Queue[] = [
  { id: 'seed-requests', label: 'Open seed requests', to: '/seeds/requests' },
  { id: 'mail-batches', label: 'Mailing batches in progress', to: '/seeds/batches' },
  { id: 'okra-photos', label: 'Okra photos to review', to: '/seeds/map-review' },
  { id: 'store-orders', label: 'Store orders to fulfill', to: '/store/orders' },
  { id: 'donor-bees', label: 'Donor bee signs to cut', to: '/community/donor-bees' },
  { id: 'in-kind', label: 'In-kind donors to acknowledge in writing', to: '/money/in-kind', hint: 'Gifts of $250 or more.' },
  {
    id: 'offline-donations',
    label: 'Cash and cheque donors to acknowledge in writing',
    hint: 'Named gifts of $250 or more. Record the letter through your AI assistant.',
  },
  { id: 'partner-follow-ups', label: 'Partner follow-ups due', to: '/community/partners?followUp=week' },
  { id: 'api-requests', label: 'API access requests', to: '/site/api-requests' },
];

const TYPE_FILTERS: Array<{ id: string; label: string; chip: string; detailType?: string; tone?: string }> = [
  { id: 'all', label: 'All', chip: '' },
  { id: 'donations', label: 'Donations', chip: 'Donation', detailType: 'donation.completed', tone: 'donation' },
  { id: 'signups', label: 'Signups', chip: 'Signup', detailType: 'user.signed-up', tone: 'signup' },
  { id: 'okra', label: 'Okra submissions', chip: 'Okra', detailType: 'submission.created', tone: 'okra' },
  { id: 'seed-requests', label: 'Seed requests', chip: 'Seed request', detailType: 'seed-request.created', tone: 'seed' },
  { id: 'inquiries', label: 'Good Roots inquiries', chip: 'Good Roots', detailType: 'org-inquiry.received', tone: 'inquiry' },
  { id: 'contact', label: 'Contact messages', chip: 'Contact', detailType: 'general-inquiry.received', tone: 'inquiry' },
];

const PAGE_SIZE = 25;

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return iso;
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return time;
  return `${date.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })}, ${time}`;
}

function QueueRow({ queue, entry }: { queue: Queue; entry: Exclude<PendingEntry, { status: 'loading' }> }) {
  const failed = entry.status === 'unavailable';
  const note = failed ? 'Unavailable right now' : [entry.detail, queue.hint].filter(Boolean).join(' · ');
  const content = (
    <>
      <span className="admin-queue__count">{failed ? <span aria-hidden="true">–</span> : entry.count.toLocaleString()}</span>
      <span className="admin-queue__text">
        <span className="admin-queue__label">{queue.label}</span>
        {note ? <span className="admin-queue__note">{note}</span> : null}
      </span>
    </>
  );
  return (
    <li className={failed ? 'is-unavailable' : undefined}>
      {queue.to
        ? <Link className="admin-queue__row" to={queue.to}>{content}</Link>
        : <div className="admin-queue__row">{content}</div>}
    </li>
  );
}

function NeedsYou() {
  const { entries } = usePending();
  const names = (queues: Queue[]) => queues.map((queue) => queue.label.toLowerCase().replace('api', 'API')).join(', ');
  const checking = QUEUES.filter(({ id }) => entries[id].status === 'loading');
  const clear = QUEUES.filter(({ id }) => {
    const entry = entries[id];
    return entry.status === 'ready' && entry.count === 0;
  });

  if (clear.length === QUEUES.length) {
    return <EmptyState compact icon="bed" title="All clear"><p>Nothing is waiting on you right now.</p></EmptyState>;
  }

  return (
    <div className="admin-queue">
      <ul role="list" aria-labelledby="needs-you">
        {QUEUES.map((queue) => {
          const entry = entries[queue.id];
          if (entry.status === 'loading' || (entry.status === 'ready' && entry.count === 0)) return null;
          return <QueueRow key={queue.id} queue={queue} entry={entry} />;
        })}
      </ul>
      {checking.length ? <p className="admin-queue__quiet" role="status">Checking {names(checking)}…</p> : null}
      {clear.length ? <p className="admin-queue__quiet">Nothing waiting in: {names(clear)}.</p> : null}
    </div>
  );
}

function ActivityRow({ event }: { event: ActivityEvent }) {
  const [open, setOpen] = useState(false);
  const type = TYPE_FILTERS.find((filter) => filter.detailType === event.detailType);
  const detailsId = `activity-${event.eventId}`;
  return (
    <li className={`admin-activity__item ${open ? 'is-open' : ''}`.trim()}>
      <button
        type="button"
        className="admin-activity__row"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={`admin-activity__chip ${type?.tone ? `admin-activity__chip--${type.tone}` : ''}`.trim()}>
          {type?.chip ?? event.detailType}
        </span>
        <span className="admin-activity__summary">{event.summary ?? '(no summary)'}</span>
        <time className="admin-activity__time" dateTime={event.occurredAt} title={new Date(event.occurredAt).toString()}>
          {formatWhen(event.occurredAt)}
        </time>
      </button>
      {open ? <div id={detailsId} className="admin-activity__details"><ActivityDetails event={event} /></div> : null}
    </li>
  );
}

function RecentActivity({ token, refreshKey }: { token: string; refreshKey: number }) {
  const [filterId, setFilterId] = useState('all');
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<'first' | 'more' | null>('first');
  const [error, setError] = useState<string | null>(null);
  // The newest request, so a slow answer for an earlier filter is dropped.
  const latest = useRef(0);
  const detailType = TYPE_FILTERS.find((filter) => filter.id === filterId)?.detailType;

  const load = useCallback(async (from?: string) => {
    const attempt = ++latest.current;
    setLoading(from ? 'more' : 'first');
    setError(null);
    if (!from) {
      setEvents([]);
      setCursor(null);
    }
    try {
      const page = await listActivity(token, { cursor: from, detailType, limit: PAGE_SIZE });
      if (attempt !== latest.current) return;
      setEvents((current) => (from ? [...current, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch {
      if (attempt !== latest.current) return;
      setError(from ? 'Unable to load more activity. Try again.' : 'Unable to load activity.');
    }
    setLoading(null);
  }, [token, detailType]);

  useEffect(() => {
    void load();
    return () => { latest.current += 1; };
  }, [load, refreshKey]);

  return (
    <section className="admin-activity" aria-labelledby="recent-activity">
      <SectionHeading><h2 id="recent-activity" className="og-section-heading-block__title">Recent activity</h2></SectionHeading>

      <div className="admin-activity__filters" role="group" aria-label="Show">
        {TYPE_FILTERS.map((filter) => (
          <button
            key={filter.id}
            type="button"
            aria-pressed={filter.id === filterId}
            className={`admin-activity__filter ${filter.id === filterId ? 'is-active' : ''}`.trim()}
            onClick={() => setFilterId(filter.id)}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {events.length ? (
        <ul className="admin-activity__list" role="list">
          {events.map((event) => <ActivityRow key={event.eventId} event={event} />)}
        </ul>
      ) : null}

      {loading === 'first' ? <p className="admin-activity__loading" role="status">Loading activity…</p> : null}

      {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}
      {error && !events.length ? <div><Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button></div> : null}

      {!loading && !error && !events.length ? (
        <EmptyState
          compact
          icon="journal"
          title={detailType ? 'No activity for this filter' : 'No activity yet'}
          actions={detailType ? <Button variant="secondary" size="sm" onClick={() => setFilterId('all')}>Show all activity</Button> : undefined}
        >
          <p>New foundation activity will appear here as it happens.</p>
        </EmptyState>
      ) : null}

      {cursor ? (
        <div className="admin-activity__pagination">
          <Button size="sm" variant="secondary" onClick={() => void load(cursor)} disabled={loading !== null}>
            {loading === 'more' ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function TodayPage({ session }: { session: AdminSession }) {
  const { refresh, loading } = usePending();
  const [refreshKey, setRefreshKey] = useState(0);

  return (
    <section className="admin-section admin-today">
      <div className="admin-today__header">
        <PageHeading title="Today" />
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => {
            refresh();
            setRefreshKey((key) => key + 1);
          }}
        >
          {loading ? 'Checking…' : 'Refresh'}
        </Button>
      </div>

      <section className="admin-stack" aria-labelledby="needs-you">
        <SectionHeading><h2 id="needs-you" className="og-section-heading-block__title">Needs you</h2></SectionHeading>
        <NeedsYou />
      </section>

      <RecentActivity token={session.accessToken} refreshKey={refreshKey} />
    </section>
  );
}
