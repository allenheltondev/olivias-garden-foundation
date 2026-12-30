// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { loadAdminSession } from './auth/session';

vi.mock('./auth/session', () => ({ loadAdminSession: vi.fn() }));

type Reply = object | 'fail';
let replies: Record<string, Reply>;
let requested: string[];

const QUIET: Record<string, Reply> = {
  'okra/stats': { userCount: 4321, openSeedRequestCount: 0, pendingOkraCount: 0, seedMailTiers: {} },
  'okra/requests/bulk-mail': { data: [] },
  'okra/donor-bees': { total: 0, data: [] },
  'store/admin/orders': { items: [] },
  'admin/finance/in-kind': { contributions: [] },
  'admin/finance/offline-donations': { donations: [] },
  'admin/partners/report': { followUpsOverdue: 0, followUpsDueThisWeek: 0, byStatus: {}, byType: {} },
  'grn/admin/api-access-requests': { items: [], total: 0 },
  'admin/activity': { items: [], nextCursor: null },
};
const BUSY: Record<string, Reply> = {
  ...QUIET,
  'okra/stats': { userCount: 4321, openSeedRequestCount: 12, pendingOkraCount: 3, seedMailTiers: { standard: 9, international: 1, stamped: 0 } },
  'okra/requests/bulk-mail': { data: [
    { label: 'January', status: 'ready', releaseRemaining: null },
    { label: 'December', status: 'sent', releaseRemaining: null },
    { label: null, status: 'cancelled', releaseRemaining: 0 },
  ] },
  'store/admin/orders': { items: [
    { id: 'o1', status: 'paid', fulfillmentStatus: 'unfulfilled', items: [], totalCents: 0, currency: 'usd' },
    { id: 'o2', status: 'paid', fulfillmentStatus: 'shipped', items: [], totalCents: 0, currency: 'usd' },
    { id: 'o3', status: 'refunded', fulfillmentStatus: 'unfulfilled', items: [], totalCents: 0, currency: 'usd' },
  ], total: 1 },
  'admin/finance/in-kind': { contributions: [
    { id: 'c1', valueCents: 25000 },
    { id: 'c2', valueCents: 24999 },
    { id: 'c3', valueCents: 90000, acknowledgedOn: '2026-01-01' },
    { id: 'c4', valueCents: 90000, voidedAt: '2026-01-01' },
  ] },
  'admin/partners/report': { followUpsOverdue: 1, followUpsDueThisWeek: 5, byStatus: {}, byType: {} },
};

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}
const open = (path = '/') => render(<MemoryRouter initialEntries={[path]}><App /><Address /></MemoryRouter>);
const address = () => screen.getByTestId('address').textContent;
const nav = async () => within(await screen.findByRole('complementary', { name: 'Admin sections' }));

beforeEach(() => {
  replies = { ...QUIET };
  requested = [];
  vi.stubEnv('VITE_ADMIN_API_URL', 'https://api.test/admin');
  vi.stubEnv('VITE_OKRA_ADMIN_API_URL', 'https://api.test/okra');
  vi.stubEnv('VITE_GRN_API_URL', 'https://api.test/grn');
  vi.stubEnv('VITE_STORE_API_URL', 'https://api.test/store');
  vi.mocked(loadAdminSession).mockResolvedValue({ accessToken: 'token', email: 'a@example.org', displayName: 'Ada Admin', isAdmin: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const key = new URL(url).pathname.slice(1);
    requested.push(key);
    const reply = replies[key];
    return reply && reply !== 'fail' ? Response.json(reply) : Response.json({ message: 'down' }, { status: 503 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('navigation', () => {
  it('has the six groups, with counts only where something waits', async () => {
    replies = { ...BUSY };
    open();
    const rail = await nav();
    // 12 requests + 3 photos + 1 batch in progress.
    expect(await rail.findByRole('link', { name: 'Seeds, 16 waiting' })).toBeTruthy();
    await rail.findByRole('link', { name: 'Community, 6 waiting' });
    await rail.findByRole('link', { name: 'Store, 1 waiting' });
    expect(rail.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual([
      'Today', 'Seeds, 16 waiting', 'Money, 1 waiting', 'Community, 6 waiting', 'Store, 1 waiting', 'Site & access',
    ]);
  });

  it('still works when every count fails', async () => {
    replies = {};
    open();
    const rail = await nav();
    await waitFor(() => expect(screen.getAllByText('Unavailable right now')).toHaveLength(9));
    expect(rail.getAllByRole('link').map((link) => link.getAttribute('aria-label')))
      .toEqual(['Today', 'Seeds', 'Money', 'Community', 'Store', 'Site & access']);
  });

  it('loads the counts once, not on every page', async () => {
    open();
    fireEvent.click((await nav()).getByRole('link', { name: 'Site & access' }));
    await waitFor(() => expect(address()).toBe('/site/content'));
    fireEvent.click((await nav()).getByRole('link', { name: 'Today' }));
    await screen.findByRole('heading', { name: 'Today' });
    expect(requested.filter((key) => key === 'okra/stats')).toHaveLength(1);
  });
});

describe('routes', () => {
  it.each([
    ['/finance', '/money/overview'],
    ['/newsletter', '/community/newsletter'],
    ['/seed-requests', '/seeds/requests'],
    ['/api-access', '/site/api-requests'],
    ['/okra-queue?submission=sub-1', '/seeds/map-review?submission=sub-1'],
    ['/store', '/store/orders'],
    ['/workshops', '/community/workshops'],
    ['/partners?followUp=overdue', '/community/partners?followUp=overdue'],
    ['/partners/p1', '/community/partners/p1'],
    ['/impact', '/site/content'],
    ['/ai-assistant', '/site/keys'],
    ['/seeds', '/seeds/requests'],
    ['/money', '/money/overview'],
    ['/community', '/community/partners'],
    ['/site', '/site/content'],
    ['/nowhere', '/'],
  ])('sends %s to %s', async (from, to) => {
    open(from);
    await waitFor(() => expect(address()).toBe(to));
  });

  it('marks the open page in the section tabs', async () => {
    open('/money/in-kind');
    const tabs = within(await screen.findByRole('navigation', { name: 'Money pages' }));
    expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual(['Overview', 'Expenses', 'In-kind', 'Seed program']);
    expect(tabs.getByRole('link', { current: 'page' }).textContent).toBe('In-kind');
  });
});

describe('Today', () => {
  const needsYou = async () => within(await screen.findByRole('list', { name: 'Needs you' }));

  it('lists what is waiting, with links to where it is handled, and groups the rest', async () => {
    replies = { ...BUSY };
    open();
    const list = await needsYou();
    await waitFor(() => expect(list.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['12Open seed requestsMail: 9 standard · 1 international', '/seeds/requests'],
      ['1Mailing batches in progressJanuary: ready to mail', '/seeds/batches'],
      ['3Okra photos to review', '/seeds/map-review'],
      ['1Store orders to fulfill', '/store/orders'],
      ['1In-kind donors to acknowledge in writingGifts of $250 or more.', '/money/in-kind'],
      ['6Partner follow-ups due1 overdue · 5 due this week', '/community/partners?followUp=week'],
    ]));
    expect(screen.getByText('Nothing waiting in: donor bee signs to cut, cash and cheque donors to acknowledge in writing, API access requests.')).toBeTruthy();
    expect(screen.queryByText(/registered users|4,321/i)).toBeNull();
  });

  it('counts a named cash or cheque gift of $250 or more that has no acknowledgment', async () => {
    replies = { ...QUIET, 'admin/finance/offline-donations': { donations: [
      { id: 'd1', amountCents: 30000, method: 'check', donorName: 'Ana Ruiz' },
      { id: 'd2', amountCents: 30000, method: 'cash', donorName: null },
      { id: 'd3', amountCents: 24999, method: 'cash', donorName: 'Bo' },
      { id: 'd4', amountCents: 30000, method: 'check', donorName: 'Cy', acknowledgedOn: '2026-02-01' },
      { id: 'd5', amountCents: 30000, method: 'check', donorName: 'Di', voidedAt: '2026-02-01' },
    ] } };
    open();
    const list = await needsYou();
    await waitFor(() => expect(list.getByText('Cash and cheque donors to acknowledge in writing')).toBeTruthy());
    expect(list.getAllByRole('listitem')[0].textContent).toMatch(/^1Cash and cheque donors/);
    expect(screen.queryByText('All clear')).toBeNull();
    expect((await nav()).getByRole('link', { name: 'Money, 1 waiting' })).toBeTruthy();
    expect(requested).toContain('admin/finance/offline-donations');
  });

  it('links donor bee signs to their page', async () => {
    replies = { ...BUSY, 'okra/donor-bees': { total: 2, data: [] } };
    open();
    const link = await (await needsYou()).findByRole('link', { name: /Donor bee signs to cut/ });
    expect(link.getAttribute('href')).toBe('/community/donor-bees');
    expect(screen.queryByText(/AI assistant/)).toBeNull();
  });

  it('marks only the failing source unavailable, and recovers on refresh', async () => {
    replies = { ...BUSY, 'store/admin/orders': 'fail' };
    open();
    const list = await needsYou();
    expect((await list.findByText('Unavailable right now')).closest('a')?.getAttribute('href')).toBe('/store/orders');
    expect(list.getAllByText('Unavailable right now')).toHaveLength(1);
    await list.findByText('Okra photos to review');
    expect(screen.queryByText('All clear')).toBeNull();

    replies['store/admin/orders'] = BUSY['store/admin/orders'];
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(list.queryByText('Unavailable right now')).toBeNull());
  });

  it('says so when nothing is waiting', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'All clear' })).toBeTruthy();
  });
});

describe('recent activity', () => {
  const event = {
    eventId: 'e1', source: 'test', detailType: 'general-inquiry.received', occurredAt: '2026-01-02T15:00:00Z',
    summary: 'A question about okra', data: { name: 'Grace', email: 'grace@example.org', message: 'When do I plant?' },
  };

  it('opens and closes details from the row itself', async () => {
    replies['admin/activity'] = { items: [event], nextCursor: null };
    open();
    const row = await screen.findByRole('button', { name: /A question about okra/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('When do I plant?')).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(row.getAttribute('aria-controls')!)?.textContent).toContain('When do I plant?');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('When do I plant?')).toBeNull();
  });

  it('adds the next page under the first', async () => {
    replies['admin/activity'] = { items: [event], nextCursor: 'next' };
    open();
    const more = await screen.findByRole('button', { name: 'Load more' });
    replies['admin/activity'] = { items: [{ ...event, eventId: 'e2', summary: 'An older one' }], nextCursor: null };
    fireEvent.click(more);
    await screen.findByRole('button', { name: /An older one/ });
    expect(screen.getByRole('button', { name: /A question about okra/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('offers a retry when it fails', async () => {
    replies['admin/activity'] = 'fail';
    open();
    expect((await screen.findByRole('alert')).textContent).toBe('Unable to load activity.');
    replies['admin/activity'] = { items: [event], nextCursor: null };
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('button', { name: /A question about okra/ });
  });
});
