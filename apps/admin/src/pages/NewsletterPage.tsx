import { useEffect, useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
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

function formatSignedCount(value: number): string {
  if (value > 0) return `+${value.toLocaleString()}`;
  return value.toLocaleString();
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
  const tileValue = (value: string, section: NewsletterOverviewSection) =>
    isLoading ? 'Loading…' : !overview || isUnavailable(section) ? 'Unavailable' : value;
  const retry = () => setAttempt((value) => value + 1);
  const unavailableState = (title: string) => (
    <EmptyState compact icon="journal" title={title} actions={(
      <Button variant="secondary" size="sm" onClick={retry}>Try again</Button>
    )}><p>The newsletter service didn&apos;t answer in time. This isn&apos;t the same as having no data.</p></EmptyState>
  );
  const growth = overview?.growth ?? null;
  const engagement = overview?.engagement ?? null;
  const health = overview?.health ?? null;
  const recentIssues = engagement ? [...engagement.issues].reverse() : [];
  const growthRows = growth?.points.map((point) => ({ label: `#${point.issueNumber}`, subscribers: point.subscribers })) ?? [];

  return (
    <>
      {error ? (
        <FormFeedback tone="error">
          {error}{' '}
          <Button variant="secondary" size="sm" onClick={retry}>Try again</Button>
        </FormFeedback>
      ) : null}
      {overview && overview.unavailable.length > 0 ? (
        <FormFeedback tone="info">
          Some newsletter stats couldn&apos;t be loaded right now. Anything marked unavailable may not be zero.
        </FormFeedback>
      ) : null}

      <div className="admin-finance__totals" aria-busy={isLoading}>
        <Card className="admin-finance__tile">
          <p className="admin-finance__tile-label">Subscribers</p>
          <p className="admin-finance__tile-value">{tileValue(formatCount(overview?.totalSubscribers), 'totalSubscribers')}</p>
        </Card>
        <Card className="admin-finance__tile">
          <p className="admin-finance__tile-label">
            Growth{growth && growth.points.length > 1 ? ` over ${growth.points.length} issues` : ''}
          </p>
          <p className="admin-finance__tile-value">
            {tileValue(growth && growth.points.length > 1 ? formatSignedCount(growth.netChange) : '—', 'growth')}
          </p>
        </Card>
        <Card className="admin-finance__tile">
          <p className="admin-finance__tile-label">Average open rate</p>
          <p className="admin-finance__tile-value">{tileValue(formatRate(engagement?.avgOpenRate), 'engagement')}</p>
        </Card>
        <Card className="admin-finance__tile">
          <p className="admin-finance__tile-label">Average click rate</p>
          <p className="admin-finance__tile-value">{tileValue(formatRate(engagement?.avgClickRate), 'engagement')}</p>
        </Card>
      </div>

      {!isLoading && overview ? (
        <div className="admin-newsletter__grid">
          <Card className="admin-finance__chart-card">
            <h2 className="admin-pif__table-title">List size by issue</h2>
            {isUnavailable('growth') ? (
              unavailableState('List size is unavailable')
            ) : growthRows.length < 2 ? (
              <EmptyState compact icon="journal" title="Not enough issues yet">
                <p>List size is recorded each time an issue is sent. The chart appears after the second issue.</p>
              </EmptyState>
            ) : (
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={growthRows} margin={{ top: 12, right: 16, bottom: 4, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.1)" />
                  <XAxis dataKey="label" />
                  <YAxis allowDecimals={false} width={48} />
                  <Tooltip formatter={(value: number) => [value.toLocaleString(), 'Subscribers']} />
                  <Line type="monotone" dataKey="subscribers" stroke="#2a9d8f" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </Card>

          <Card className="admin-finance__chart-card">
            <h2 className="admin-pif__table-title">Audience engagement</h2>
            {isUnavailable('health') ? (
              unavailableState('Engagement is unavailable')
            ) : !health ? (
              <EmptyState compact icon="journal" title="No engagement yet">
                <p>Once an issue goes out, readers are grouped by how recently they opened or clicked.</p>
              </EmptyState>
            ) : health.bootstrap ? (
              <EmptyState compact icon="journal" title="Still collecting">
                <p>No opens or clicks have been recorded yet.</p>
              </EmptyState>
            ) : (
              <ul className="admin-newsletter__cohorts">
                {([
                  ['Highly engaged', health.highlyEngaged, 'admin-newsletter__bar--high'],
                  ['Occasional', health.occasional, 'admin-newsletter__bar--mid'],
                  ['Dormant', health.dormant, 'admin-newsletter__bar--low'],
                ] as const).map(([label, cohort, barClass]) => (
                  <li key={label}>
                    <div className="admin-newsletter__cohort-label">
                      <span>{label}</span>
                      <span>{cohort.count.toLocaleString()} ({cohort.percentage.toFixed(0)}%)</span>
                    </div>
                    <div className="admin-newsletter__bar-track" aria-hidden="true">
                      <div className={`admin-newsletter__bar ${barClass}`} style={{ width: `${Math.min(100, Math.max(0, cohort.percentage))}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}

      {!isLoading && overview && isUnavailable('engagement') ? (
        <Card className="admin-finance__chart-card">
          <h2 className="admin-pif__table-title">Recent issues</h2>
          {unavailableState('Issue stats are unavailable')}
        </Card>
      ) : null}

      {!isLoading && overview && !isUnavailable('engagement') && recentIssues.length > 0 ? (
        <Card className="admin-finance__chart-card">
          <h2 className="admin-pif__table-title" id="admin-newsletter-issues">Recent issues</h2>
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
        </Card>
      ) : null}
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
