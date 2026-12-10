// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getNewsletterOverview,
  getNewsletterSubscriber,
  listNewsletterSubscribers,
  type NewsletterOverview,
  type NewsletterSubscriberSummary,
} from '../api';
import { NewsletterPage } from './NewsletterPage';

vi.mock('../api', () => ({
  getNewsletterOverview: vi.fn(),
  listNewsletterSubscribers: vi.fn(),
  getNewsletterSubscriber: vi.fn(),
}));

// Recharts measures its container; jsdom has no layout.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return { ...actual, ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div> };
});

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };

const overview: NewsletterOverview = {
  totalSubscribers: 42,
  latestIssueNumber: 5,
  growth: { points: [{ issueNumber: 4, subscribers: 30, publishedAt: null }, { issueNumber: 5, subscribers: 41, publishedAt: null }], netChange: 11 },
  engagement: {
    issueCount: 1,
    avgOpenRate: 52.5,
    avgClickRate: 8,
    totalDelivered: 40,
    issues: [{ issueNumber: 5, openRate: 52.5, clickRate: 8, delivered: 40, opens: 21, clicks: 3, newSubscribers: 2 }],
  },
  health: {
    bootstrap: false,
    highlyEngaged: { count: 10, percentage: 25 },
    occasional: { count: 20, percentage: 50 },
    dormant: { count: 10, percentage: 25 },
    total: 40,
  },
  unavailable: [],
};

function subscriber(email: string, extra: Partial<NewsletterSubscriberSummary> = {}): NewsletterSubscriberSummary {
  return { email, firstName: null, lastName: null, addedAt: '2026-12-01T00:00:00Z', engagementCount: 0, lastEngagedIssue: null, suspectedBot: false, ...extra };
}

afterEach(cleanup);
beforeEach(() => {
  vi.mocked(getNewsletterOverview).mockReset().mockResolvedValue(overview);
  vi.mocked(listNewsletterSubscribers).mockReset();
  vi.mocked(getNewsletterSubscriber).mockReset();
});

describe('NewsletterPage', () => {
  it('shows list size, growth, engagement, and recent issues', async () => {
    vi.mocked(listNewsletterSubscribers).mockResolvedValue({ subscribers: [], total: 0 });
    render(<NewsletterPage session={session} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Newsletter' })).toBeTruthy();
    expect(await screen.findByText('42')).toBeTruthy();
    expect(screen.getByText('+11')).toBeTruthy();
    expect(screen.getAllByText('52.5%').length).toBeGreaterThan(0);
    expect(screen.getByText('Highly engaged')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Recent issues' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'No subscribers yet' })).toBeTruthy();
  });

  it('says the integration is not connected instead of showing errors', async () => {
    vi.mocked(getNewsletterOverview).mockRejectedValue(new Error('Service not configured in this environment'));
    vi.mocked(listNewsletterSubscribers).mockRejectedValue(new Error('Service not configured in this environment'));
    render(<NewsletterPage session={session} />);
    expect(await screen.findByRole('heading', { name: "The newsletter isn't connected here" })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Subscribers' })).toBeNull();
  });

  it('searches subscribers and opens a subscriber detail', async () => {
    vi.mocked(listNewsletterSubscribers).mockResolvedValue({
      subscribers: [
        subscriber('olivia@example.com', { firstName: 'Olivia', engagementCount: 3, lastEngagedIssue: 5 }),
        subscriber('bot@spam.example', { suspectedBot: true }),
      ],
      total: 2,
    });
    vi.mocked(getNewsletterSubscriber).mockResolvedValue({
      ...subscriber('olivia@example.com', { firstName: 'Olivia', engagementCount: 3, lastEngagedIssue: 5 }),
      timeZone: 'America/Chicago',
      interests: [{ topic: 'okra', score: 5, lastScoredAt: null }],
      recentActivity: [{ type: 'click', issue: 5, at: '2026-12-02T15:00:00Z', url: 'https://oliviasgarden.org/okra' }],
    });

    render(<NewsletterPage session={session} />);
    expect(await screen.findByText('2 subscribers, newest first')).toBeTruthy();
    expect(screen.getByText('Possible bot')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search subscribers'), { target: { value: 'olivia' } });
    expect(screen.getByText('1 of 2 subscribers')).toBeTruthy();
    expect(screen.queryByText('bot@spam.example')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'olivia@example.com' }));
    expect(vi.mocked(getNewsletterSubscriber)).toHaveBeenCalledWith('token', 'olivia@example.com');
    expect(await screen.findByText('America/Chicago')).toBeTruthy();
    expect(screen.getByText('okra')).toBeTruthy();
    expect(screen.getByText('Clicked issue #5')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('America/Chicago')).toBeNull();

    fireEvent.change(screen.getByLabelText('Search subscribers'), { target: { value: 'nobody' } });
    const empty = await screen.findByRole('heading', { name: 'No matches' });
    expect(within(empty.parentElement as HTMLElement).getByText(/nobody/)).toBeTruthy();
  });
});
