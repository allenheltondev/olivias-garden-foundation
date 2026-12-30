import { useEffect, useMemo, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, Input, PageHeading } from '@olivias/ui';
import {
  getNewsletterOverview,
  getNewsletterSubscriber,
  listNewsletterSubscribers,
  type NewsletterOverview,
  type NewsletterOverviewSection,
  type NewsletterSubscriberDetail,
  type NewsletterSubscriberSummary,
} from '../api';
import type { AdminSession } from '../auth/session';
import './community-store.css';

export interface NewsletterPageProps {
  session: AdminSession;
}

const PAGE_SIZE = 50;
const NOT_CONFIGURED_MESSAGE = 'Service not configured in this environment';

const newsletterAppUrl = 'https://newsletter.readysetcloud.io';

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function formatCount(value: number | null | undefined): string {
  return typeof value === 'number' ? value.toLocaleString() : '—';
}

function formatRate(value: number | null | undefined): string {
  return typeof value === 'number' ? `${value.toFixed(1)}%` : '—';
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '—';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '—';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function displayName(subscriber: NewsletterSubscriberSummary): string {
  return [subscriber.firstName, subscriber.lastName].filter(Boolean).join(' ');
}

function matchesSearch(subscriber: NewsletterSubscriberSummary, term: string): boolean {
  if (!term) return true;
  const haystack = `${subscriber.email} ${displayName(subscriber)}`.toLowerCase();
  return haystack.includes(term);
}

function NotConnected() {
  return (
    <Card className="admin-finance__chart-card">
      <EmptyState compact icon="journal" title="The newsletter isn't connected here">
        <p>This environment doesn&apos;t have the newsletter service settings yet, so subscribers and issue stats can&apos;t be shown.</p>
      </EmptyState>
    </Card>
  );
}

function OverviewSection({ session }: { session: AdminSession }) {
  const [overview, setOverview] = useState<NewsletterOverview | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    void getNewsletterOverview(session.accessToken)
      .then((response) => { if (active) setOverview(response); })
      .catch((err: unknown) => { if (active) setError(errorMessage(err, 'Unable to load newsletter stats.')); })
      .finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [session.accessToken, attempt]);

  if (error === NOT_CONFIGURED_MESSAGE) {
    return <NotConnected />;
  }

  // A section the API could not load is "unavailable", never "empty".
  const isUnavailable = (section: NewsletterOverviewSection) => Boolean(overview?.unavailable.includes(section));
  const retry = () => setAttempt((value) => value + 1);
  const retryButton = <Button variant="secondary" size="sm" onClick={retry}>Try again</Button>;

  if (error) {
    return <FormFeedback tone="error">{error} {retryButton}</FormFeedback>;
  }
  if (isLoading || !overview) {
    return <p role="status">Loading newsletter stats…</p>;
  }

  const engagement = overview.engagement;
  const engagementUnavailable = isUnavailable('engagement');
  const countUnavailable = isUnavailable('totalSubscribers') || overview.totalSubscribers === null;
  const summary = [
    countUnavailable
      ? 'Subscriber count unavailable'
      : `${formatCount(overview.totalSubscribers)} ${overview.totalSubscribers === 1 ? 'subscriber' : 'subscribers'}`,
    engagementUnavailable && 'open and click rates unavailable',
    typeof engagement?.avgOpenRate === 'number' && `${formatRate(engagement.avgOpenRate)} average open rate`,
    typeof engagement?.avgClickRate === 'number' && `${formatRate(engagement.avgClickRate)} average click rate`,
  ].filter(Boolean).join(' · ');
  const recentIssues = engagement ? [...engagement.issues].reverse() : [];

  return (
    <>
      <p className="admin-newsletter__summary">
        {summary} {countUnavailable ? retryButton : null}
      </p>

      <Card className="admin-finance__chart-card">
        <h2 className="admin-pif__table-title" id="admin-newsletter-issues">Recent issues</h2>
        {engagementUnavailable ? (
          <EmptyState compact icon="journal" title="Issue stats are unavailable" actions={retryButton}>
            <p>The newsletter service didn&apos;t answer in time. This isn&apos;t the same as having no data.</p>
          </EmptyState>
        ) : recentIssues.length === 0 ? (
          <EmptyState compact icon="journal" title="No issues sent yet">
            <p>Each issue&apos;s results show up here after it goes out.</p>
          </EmptyState>
        ) : (
          <div className="admin-table-scroll" role="region" aria-labelledby="admin-newsletter-issues" tabIndex={0}>
            <table className="admin-pif__table">
              <thead>
                <tr>
                  <th scope="col">Issue</th>
                  <th scope="col">Delivered</th>
                  <th scope="col">Open rate</th>
                  <th scope="col">Click rate</th>
                  <th scope="col">New subscribers</th>
                </tr>
              </thead>
              <tbody>
                {recentIssues.map((issue) => (
                  <tr key={issue.issueNumber}>
                    <th scope="row">#{issue.issueNumber}</th>
                    <td>{issue.delivered.toLocaleString()}</td>
                    <td>{formatRate(issue.openRate)}</td>
                    <td>{formatRate(issue.clickRate)}</td>
                    <td>{issue.newSubscribers.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function SubscriberDetailCard({
  session,
  email,
  onClose,
}: {
  session: AdminSession;
  email: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<NewsletterSubscriberDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setDetail(null);
    setError(null);
    void getNewsletterSubscriber(session.accessToken, email)
      .then((response) => { if (active) setDetail(response); })
      .catch((err: unknown) => { if (active) setError(errorMessage(err, 'Unable to load this subscriber.')); });
    return () => { active = false; };
  }, [session.accessToken, email]);

  return (
    <Card className="admin-finance__chart-card admin-newsletter__detail" aria-live="polite">
      <div className="admin-newsletter__detail-header">
        <h3 className="admin-pif__table-title">{email}</h3>
        <Button variant="secondary" size="sm" onClick={onClose}>Close</Button>
      </div>
      {error ? (
        <FormFeedback tone="error">{error}</FormFeedback>
      ) : !detail ? (
        <p role="status">Loading subscriber…</p>
      ) : (
        <div className="admin-newsletter__detail-body">
          <dl className="admin-newsletter__facts">
            <div><dt>Name</dt><dd>{displayName(detail) || '—'}</dd></div>
            <div><dt>Joined</dt><dd>{formatDate(detail.addedAt)}</dd></div>
            <div><dt>Issues engaged with</dt><dd>{detail.engagementCount.toLocaleString()}</dd></div>
            <div><dt>Last engaged</dt><dd>{detail.lastEngagedIssue ? `Issue #${detail.lastEngagedIssue}` : 'Not yet'}</dd></div>
            <div><dt>Time zone</dt><dd>{detail.timeZone ?? 'Not known yet'}</dd></div>
          </dl>
          {detail.interests.length > 0 ? (
            <div>
              <h4>Interests</h4>
              <p className="admin-newsletter__chips">
                {detail.interests.map((interest) => (
                  <span key={interest.topic} className="admin-newsletter__chip">{interest.topic}</span>
                ))}
              </p>
            </div>
          ) : null}
          <div>
            <h4>Recent activity</h4>
            {detail.recentActivity.length === 0 ? (
              <p>No opens or clicks yet.</p>
            ) : (
              <ul className="admin-newsletter__activity">
                {detail.recentActivity.map((item, index) => (
                  <li key={`${item.type}-${item.at ?? index}-${index}`}>
                    <span>{item.type === 'click' ? 'Clicked' : 'Opened'} issue #{item.issue ?? '?'}</span>
                    {item.url ? <span className="admin-newsletter__activity-url">{item.url}</span> : null}
                    <span className="admin-newsletter__activity-time">{formatDateTime(item.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function SubscribersSection({ session }: { session: AdminSession }) {
  const [subscribers, setSubscribers] = useState<NewsletterSubscriberSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selectedEmail, setSelectedEmail] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSubscribers(null);
    setError(null);
    void listNewsletterSubscribers(session.accessToken)
      .then((response) => { if (active) setSubscribers(response.subscribers); })
      .catch((err: unknown) => { if (active) setError(errorMessage(err, 'Unable to load subscribers.')); });
    return () => { active = false; };
  }, [session.accessToken, attempt]);

  const term = search.trim().toLowerCase();
  const filtered = useMemo(
    () => (subscribers ?? []).filter((subscriber) => matchesSearch(subscriber, term)),
    [subscribers, term]
  );
  const visible = filtered.slice(0, visibleCount);

  if (error === NOT_CONFIGURED_MESSAGE) {
    return null;
  }

  return (
    <section className="admin-newsletter__subscribers" aria-labelledby="admin-newsletter-subscribers">
      <div className="admin-newsletter__subscribers-header">
        <h2 id="admin-newsletter-subscribers">Subscribers</h2>
        <Input
          type="search"
          label="Search subscribers"
          placeholder="Email or name"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setVisibleCount(PAGE_SIZE);
          }}
        />
      </div>

      {selectedEmail ? (
        <SubscriberDetailCard session={session} email={selectedEmail} onClose={() => setSelectedEmail(null)} />
      ) : null}

      <Card className="admin-finance__chart-card">
        {error ? (
          <EmptyState compact icon="journal" title="Subscribers are unavailable" actions={(
            <Button variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
          )}><p>{error}</p></EmptyState>
        ) : !subscribers ? (
          <p role="status">Loading subscribers…</p>
        ) : subscribers.length === 0 ? (
          <EmptyState compact icon="journal" title="No subscribers yet">
            <p>People who sign up on the website will show up here.</p>
          </EmptyState>
        ) : filtered.length === 0 ? (
          <EmptyState compact icon="journal" title="No matches">
            <p>No subscriber matches &ldquo;{search.trim()}&rdquo;.</p>
          </EmptyState>
        ) : (
          <>
            <p className="admin-newsletter__count">
              {term
                ? `${filtered.length.toLocaleString()} of ${subscribers.length.toLocaleString()} subscribers`
                : `${subscribers.length.toLocaleString()} subscribers, newest first`}
            </p>
            <div className="admin-table-scroll" role="region" aria-labelledby="admin-newsletter-subscribers" tabIndex={0}>
              <table className="admin-pif__table admin-newsletter__table">
                <thead>
                  <tr>
                    <th scope="col">Email</th>
                    <th scope="col">Name</th>
                    <th scope="col">Joined</th>
                    <th scope="col">Issues engaged</th>
                    <th scope="col">Last engaged</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((subscriber) => (
                    <tr key={subscriber.email} className={subscriber.email === selectedEmail ? 'is-selected' : undefined}>
                      <th scope="row">
                        <button
                          type="button"
                          className="admin-newsletter__email"
                          onClick={() => setSelectedEmail(subscriber.email)}
                        >
                          {subscriber.email}
                        </button>
                        {subscriber.suspectedBot ? <span className="admin-newsletter__flag">Possible bot</span> : null}
                      </th>
                      <td>{displayName(subscriber) || '—'}</td>
                      <td>{formatDate(subscriber.addedAt)}</td>
                      <td>{subscriber.engagementCount.toLocaleString()}</td>
                      <td>{subscriber.lastEngagedIssue ? `#${subscriber.lastEngagedIssue}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filtered.length > visibleCount ? (
              <div className="admin-newsletter__more">
                <Button variant="secondary" size="sm" onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}>
                  Show more
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </section>
  );
}

export function NewsletterPage({ session }: NewsletterPageProps) {
  return (
    <section className="admin-section admin-finance admin-newsletter">
      <PageHeading title="Newsletter">
        <p>
          Who&apos;s on the list and how recent issues did. Issues are written and sent from the newsletter app.
          {' '}
          <a href={newsletterAppUrl} target="_blank" rel="noreferrer">Open the newsletter app</a>
        </p>
      </PageHeading>
      <OverviewSection session={session} />
      <SubscribersSection session={session} />
    </section>
  );
}
