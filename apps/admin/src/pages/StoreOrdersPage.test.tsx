// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listStoreOrders, setOrderFulfillment, type StoreOrder } from '../api';
import { PendingContext } from '../services/pending';
import { StoreOrdersPage } from './StoreOrdersPage';

vi.mock('../api', () => ({ listStoreOrders: vi.fn(), setOrderFulfillment: vi.fn() }));

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };
const refresh = vi.fn();

function order(id: string, extra: Partial<StoreOrder> = {}): StoreOrder {
  const item = { id: `${id}-1`, productId: 'p', productSlug: 'tee', productName: 'Okra tee', productKind: 'merch', quantity: 2, unitAmountCents: 2000, totalCents: 4000, selectedVariations: { Size: 'M' } };
  return {
    id, userId: null, email: `${id}@example.org`, customerName: id, status: 'paid', fulfillmentStatus: 'unfulfilled',
    subtotalCents: 4000, shippingCents: 0, taxCents: 0, totalCents: 4000, currency: 'usd',
    shippingAddress: { line1: '1 Garden Way', city: 'McKinney', state: 'TX', postal_code: '75070', country: 'US' },
    items: [item, { ...item, id: `${id}-2`, productName: 'Sticker' }] as StoreOrder['items'],
    createdAt: '2026-12-01T12:00:00Z', paidAt: '2026-12-01T12:00:00Z', ...extra,
  };
}

const orders = [
  order('waiting-order'),
  order('shipped-order', { fulfillmentStatus: 'shipped', userId: 'u1' }),
  order('pending-order', { status: 'pending', paidAt: null }),
];

const open = () => render(
  <PendingContext value={{ entries: {} as never, loading: false, refresh }}>
    <StoreOrdersPage session={session} />
  </PendingContext>
);
const disclosure = (id: string) => screen.getByRole('button', { name: `#${id.slice(0, 8)}` });

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listStoreOrders).mockImplementation(async (_token, filter) => {
    const items = filter?.fulfillmentStatus
      ? orders.filter((order) => order.status === filter.status && order.fulfillmentStatus === filter.fulfillmentStatus)
      : orders;
    return { items, total: items.length };
  });
});

describe('StoreOrdersPage', () => {
  it('lists orders to fulfill by default, and everything under All', async () => {
    open();
    expect(await screen.findByText('1 order is waiting to be fulfilled.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'To fulfill' }).getAttribute('aria-pressed')).toBe('true');
    expect(disclosure('waiting-order')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '#shipped-' })).toBeNull();
    expect(screen.getByText('2 × Okra tee +1')).toBeTruthy();
    expect(screen.queryByText(/revenue/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(disclosure('shipped-order')).toBeTruthy();
    expect(disclosure('pending-order')).toBeTruthy();
    expect(screen.getByText('account')).toBeTruthy();
  });

  it('lists an order still waiting even when it is older than the newest orders loaded', async () => {
    const old = { ...orders[0], id: 'ancient-order-0001', createdAt: '2020-01-01T00:00:00Z' };
    vi.mocked(listStoreOrders).mockImplementation(async (_token, filter) => (filter?.fulfillmentStatus
      ? { items: [old], total: 1 }
      : { items: orders.filter((order) => order.fulfillmentStatus !== 'unfulfilled'), total: 900 }));
    open();
    expect(await screen.findByText('1 order is waiting to be fulfilled.')).toBeTruthy();
    expect(disclosure('ancient-order-0001')).toBeTruthy();
    expect(listStoreOrders).toHaveBeenCalledWith('token', { status: 'paid', fulfillmentStatus: 'unfulfilled' });
  });

  it('expands a row in place with the email, address and line items', async () => {
    open();
    await screen.findByRole('table');
    expect(disclosure('waiting-order').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByText('2 × Okra tee +1'));
    expect(disclosure('waiting-order').getAttribute('aria-expanded')).toBe('true');
    const details = within(document.getElementById(disclosure('waiting-order').getAttribute('aria-controls')!)!);
    expect(details.getByRole('link', { name: 'waiting-order@example.org' })).toBeTruthy();
    expect(details.getByText('1 Garden Way')).toBeTruthy();
    expect(details.getByText('2 × Sticker (Size: M)')).toBeTruthy();
    fireEvent.click(disclosure('waiting-order'));
    expect(disclosure('waiting-order').getAttribute('aria-expanded')).toBe('false');
  });

  it('marks an order shipped, keeps it open, and refreshes the count', async () => {
    vi.mocked(setOrderFulfillment).mockResolvedValue({ ...orders[0], fulfillmentStatus: 'shipped' });
    open();
    await screen.findByRole('table');
    fireEvent.click(disclosure('waiting-order'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark shipped' }));
    expect(await screen.findByText('Saved. This order is now shipped.')).toBeTruthy();
    expect(setOrderFulfillment).toHaveBeenCalledWith('token', 'waiting-order', 'shipped');
    expect(refresh).toHaveBeenCalledWith(['store-orders']);
    expect(screen.getByText('0 orders are waiting to be fulfilled.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to unfulfilled' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark shipped' })).toBeNull();
  });

  it('recounts and brings the next order into reach when more are waiting than were loaded', async () => {
    // 501 waiting, of which the API returns only its newest page (three here, to
    // keep the render small); "oldest" is the first one left out.
    const loaded = Array.from({ length: 3 }, (_, i) => order(`w${String(i).padStart(3, '0')}-order`, { createdAt: `2026-11-01T00:00:${String(i % 60).padStart(2, '0')}Z` }));
    const oldest = order('oldest-order', { createdAt: '2020-01-01T00:00:00Z' });
    let shipped: string | null = null;
    vi.mocked(listStoreOrders).mockImplementation(async (_token, filter) => {
      if (!filter?.fulfillmentStatus) return { items: [], total: 0 };
      return shipped
        ? { items: [...loaded.filter((item) => item.id !== shipped), oldest], total: 500 }
        : { items: loaded, total: 501 };
    });
    vi.mocked(setOrderFulfillment).mockImplementation(async (_token, id, fulfillmentStatus) => {
      shipped = id;
      return { ...loaded.find((item) => item.id === id)!, fulfillmentStatus };
    });

    open();
    expect(await screen.findByText('501 orders are waiting to be fulfilled.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '#oldest-o' })).toBeNull();

    fireEvent.click(disclosure('w000-order'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark shipped' }));
    expect(await screen.findByText('500 orders are waiting to be fulfilled.')).toBeTruthy();
    expect(disclosure('oldest-order')).toBeTruthy();
    // The order just shipped stays open so it can be undone.
    expect(screen.getByText('Saved. This order is now shipped.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to unfulfilled' })).toBeTruthy();
  });

  it('ignores a refresh that answers after a newer change', async () => {
    const [a, b, c] = ['aaaa-order', 'bbbb-order', 'cccc-order'].map((id) => order(id));
    const oldest = order('oldest-order', { createdAt: '2020-01-01T00:00:00Z' });
    type Page = { items: StoreOrder[]; total: number };
    const refreshes: Array<(page: Page) => void> = [];
    let loaded = false;
    vi.mocked(listStoreOrders).mockImplementation((_token, filter) => {
      if (!filter?.fulfillmentStatus) return Promise.resolve({ items: [], total: 0 });
      if (!loaded) {
        loaded = true;
        return Promise.resolve({ items: [a, b, c], total: 501 });
      }
      return new Promise<Page>((resolve) => { refreshes.push(resolve); });
    });
    vi.mocked(setOrderFulfillment).mockImplementation(async (_token, id, fulfillmentStatus) =>
      ({ ...[a, b, c].find((item) => item.id === id)!, fulfillmentStatus }));

    open();
    await screen.findByText('501 orders are waiting to be fulfilled.');
    fireEvent.click(disclosure('aaaa-order'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark shipped' }));
    await screen.findByText('Saved. This order is now shipped.');
    fireEvent.click(disclosure('bbbb-order'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark shipped' }));
    await screen.findByText('Saved. This order is now shipped.');
    await waitFor(() => expect(refreshes).toHaveLength(2));

    // The second refresh answers first; then the first, asked before B was shipped.
    await act(async () => { refreshes[1]({ items: [c, oldest], total: 499 }); });
    await act(async () => { refreshes[0]({ items: [b, c, oldest], total: 500 }); });

    expect(screen.getByText('499 orders are waiting to be fulfilled.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to unfulfilled' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark shipped' })).toBeNull();
    expect(screen.queryByRole('button', { name: '#aaaa-ord' })).toBeNull();
    expect(disclosure('oldest-order')).toBeTruthy();
  });

  it('warns when the refresh fails, and reads the list again without saving twice', async () => {
    const first = order('aaaa-order');
    const oldest = order('oldest-order', { createdAt: '2020-01-01T00:00:00Z' });
    let calls = 0;
    vi.mocked(listStoreOrders).mockImplementation(async (_token, filter) => {
      if (!filter?.fulfillmentStatus) return { items: [], total: 0 };
      calls += 1;
      if (calls === 1) return { items: [first], total: 501 };
      if (calls === 2) throw new Error('down');
      return { items: [oldest], total: 500 };
    });
    vi.mocked(setOrderFulfillment).mockResolvedValue({ ...first, fulfillmentStatus: 'shipped' });

    open();
    await screen.findByText('501 orders are waiting to be fulfilled.');
    fireEvent.click(disclosure('aaaa-order'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark shipped' }));
    expect(await screen.findByText(/Your change was saved, but the list of waiting orders could not be refreshed/)).toBeTruthy();
    expect(screen.getByText('501 orders are waiting to be fulfilled.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh the list' }));
    expect(await screen.findByText('500 orders are waiting to be fulfilled.')).toBeTruthy();
    expect(disclosure('oldest-order')).toBeTruthy();
    expect(screen.queryByText(/could not be refreshed/)).toBeNull();
    expect(setOrderFulfillment).toHaveBeenCalledTimes(1);
  });

  it('shows a refused change inline and leaves the order as it was', async () => {
    vi.mocked(setOrderFulfillment).mockRejectedValue(new Error('Only paid orders can be fulfilled (this order is refunded)'));
    open();
    await screen.findByRole('table');
    fireEvent.click(disclosure('waiting-order'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark fulfilled' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Only paid orders can be fulfilled');
    expect(screen.getByRole('button', { name: 'Mark fulfilled' })).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('disables fulfilment for unpaid orders and says why', async () => {
    open();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(disclosure('pending-order'));
    for (const name of ['Mark fulfilled', 'Mark shipped', 'Mark delivered']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText('Only paid orders can be fulfilled. Payment for this one is pending.')).toBeTruthy();
  });
});
