import { Fragment, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, FormFeedback, PageHeading } from '@olivias/ui';
import { listStoreOrders, setOrderFulfillment, type StoreOrder } from '../api';
import type { AdminSession } from '../auth/session';
import { usePending } from '../services/pending';
import './community-store.css';

export interface StoreOrdersPageProps {
  session: AdminSession;
}

type Fulfillment = StoreOrder['fulfillmentStatus'];

const STATUS_LABEL: Record<StoreOrder['status'], string> = {
  pending: 'Pending',
  paid: 'Paid',
  failed: 'Failed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

const FULFILLMENT_LABEL: Record<Fulfillment, string> = {
  unfulfilled: 'Unfulfilled',
  fulfilled: 'Fulfilled',
  shipped: 'Shipped',
  delivered: 'Delivered',
};

const FULFILLMENT_ACTIONS: Array<{ value: Fulfillment; label: string }> = [
  { value: 'fulfilled', label: 'Mark fulfilled' },
  { value: 'shipped', label: 'Mark shipped' },
  { value: 'delivered', label: 'Mark delivered' },
  { value: 'unfulfilled', label: 'Back to unfulfilled' },
];

const COLUMNS = ['Order', 'Date', 'Customer', 'Items', 'Total', 'Payment', 'Fulfillment'];

const needsFulfilling = (order: StoreOrder) => order.status === 'paid' && order.fulfillmentStatus === 'unfulfilled';

function formatMoney(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return iso;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function itemsSummary(items: StoreOrder['items']): string {
  const [first, ...rest] = items;
  if (!first) return '—';
  return `${first.quantity} × ${first.productName}${rest.length ? ` +${rest.length}` : ''}`;
}

function OrderDetails({
  order,
  token,
  onUpdated,
}: {
  order: StoreOrder;
  token: string;
  onUpdated: (order: StoreOrder) => void;
}) {
  const { refresh } = usePending();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paid = order.status === 'paid';
  const address = order.shippingAddress;
  const addressLines = address
    ? [
        address.name,
        address.line1,
        address.line2,
        [address.city, address.state, address.postal_code].filter(Boolean).join(' '),
        address.country,
      ].filter(Boolean)
    : [];

  const change = async (status: Fulfillment) => {
    setSaving(true);
    setSaved(null);
    setError(null);
    try {
      onUpdated(await setOrderFulfillment(token, order.id, status));
      setSaved(`Saved. This order is now ${FULFILLMENT_LABEL[status].toLowerCase()}.`);
      refresh(['store-orders']);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Unable to update this order.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-orders__details">
      <div className="admin-orders__facts">
        <div>
          <h2>Email</h2>
          <p><a href={`mailto:${order.email}`}>{order.email}</a></p>
        </div>
        <div>
          <h2>Ship to</h2>
          {addressLines.length ? (
            <address>{addressLines.map((line, index) => <span key={index}>{line}</span>)}</address>
          ) : <p>No shipping address.</p>}
        </div>
        <div>
          <h2>Items</h2>
          <ul>
            {order.items.map((item) => (
              <li key={item.id}>
                <span>
                  {item.quantity} × {item.productName}
                  {item.selectedVariations
                    ? ` (${Object.entries(item.selectedVariations).map(([name, value]) => `${name}: ${value}`).join(', ')})`
                    : ''}
                </span>
                <span>{formatMoney(item.totalCents, order.currency)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="admin-orders__actions" role="group" aria-label="Change fulfillment">
        {FULFILLMENT_ACTIONS.filter(({ value }) => value !== order.fulfillmentStatus).map(({ value, label }) => (
          <Button
            key={value}
            size="sm"
            variant={value === 'unfulfilled' ? 'ghost' : 'secondary'}
            disabled={saving || (!paid && value !== 'unfulfilled')}
            onClick={() => void change(value)}
          >
            {label}
          </Button>
        ))}
      </div>
      {!paid ? (
        <p className="admin-orders__reason">
          Only paid orders can be fulfilled. Payment for this one is {STATUS_LABEL[order.status].toLowerCase()}.
        </p>
      ) : null}
      {saving ? <p role="status">Saving…</p> : null}
      {saved ? <FormFeedback tone="success">{saved}</FormFeedback> : null}
      {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}
    </div>
  );
}

export function StoreOrdersPage({ session }: StoreOrdersPageProps) {
  const [orders, setOrders] = useState<StoreOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [totals, setTotals] = useState({ waiting: 0, waitingLoaded: 0, all: 0 });
  const [attempt, setAttempt] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  // Every save and every reload starts a new generation. An answer from an
  // older one is dropped: it may predate a change saved since it was asked for.
  const generation = useRef(0);
  const reloading = useRef(false);
  const [refreshFailed, setRefreshFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const mine = ++generation.current;
    const current = () => active && mine === generation.current;
    reloading.current = true;
    setError(null);
    setRefreshFailed(false);
    // Orders to fulfill are asked for on their own, so one older than the
    // newest 500 orders is still listed.
    Promise.all([
      listStoreOrders(session.accessToken, { status: 'paid', fulfillmentStatus: 'unfulfilled' }),
      listStoreOrders(session.accessToken),
    ])
      .then(([toFulfill, recent]) => {
        if (!current()) return;
        reloading.current = false;
        const byId = new Map([...recent.items, ...toFulfill.items].map((order) => [order.id, order]));
        setOrders([...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        setTotals({ waiting: toFulfill.total, waitingLoaded: toFulfill.items.length, all: recent.total });
      })
      .catch((err: Error) => {
        if (!current()) return;
        reloading.current = false;
        setError(err.message || 'Unable to load orders.');
      });
    return () => {
      active = false;
    };
  }, [session.accessToken, attempt]);

  const loadedWaiting = orders?.filter(needsFulfilling).length ?? 0;
  // With more waiting than one request returns, only the newest are loaded; the
  // server's count says how many there are.
  const truncated = totals.waiting > totals.waitingLoaded;
  const waiting = truncated ? totals.waiting : loadedWaiting;
  // The open order stays listed after it is marked, so the result can be read or undone.
  const visible = (orders ?? []).filter((order) => showAll || needsFulfilling(order) || order.id === openId);

  // Reads the waiting orders again, without writing anything. `keepId` is an
  // order just changed here, whose saved row is not replaced.
  const refreshWaiting = (mine: number, keepId?: string) => {
    setRefreshFailed(false);
    void listStoreOrders(session.accessToken, { status: 'paid', fulfillmentStatus: 'unfulfilled' })
      .then((toFulfill) => {
        if (mine !== generation.current) return;
        setOrders((current) => {
          const byId = new Map((current ?? []).map((order) => [order.id, order]));
          for (const order of toFulfill.items) if (order.id !== keepId) byId.set(order.id, order);
          return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        });
        setTotals((current) => ({ ...current, waiting: toFulfill.total, waitingLoaded: toFulfill.items.length }));
      })
      .catch(() => {
        if (mine === generation.current) setRefreshFailed(true);
      });
  };

  const update = (next: StoreOrder) => {
    setOrders((current) => current?.map((order) => (order.id === next.id ? next : order)) ?? null);
    const mine = ++generation.current;
    if (reloading.current) {
      // A full reload was under way and may predate this change: start it again.
      setAttempt((value) => value + 1);
      return;
    }
    // Some waiting orders were not loaded. Ask again, so the count is right and
    // the next one comes into reach.
    if (truncated) refreshWaiting(mine, next.id);
  };

  return (
    <section className="admin-section">
      <PageHeading title="Customer orders">
        <p>Every order placed through the store, including guest checkouts.</p>
      </PageHeading>

      {error ? (
        <FormFeedback tone="error">
          {error}{' '}
          <Button size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
        </FormFeedback>
      ) : null}
      {refreshFailed ? (
        <FormFeedback tone="error">
          Your change was saved, but the list of waiting orders could not be refreshed, so the count may be out of date and some waiting orders may be missing.{' '}
          <Button size="sm" variant="secondary" onClick={() => refreshWaiting(++generation.current)}>Refresh the list</Button>
        </FormFeedback>
      ) : null}
      {orders === null && !error ? <p role="status">Loading orders…</p> : null}

      {orders && orders.length === 0 ? (
        <EmptyState compact icon="basket" title="No customer orders yet"><p>Orders from the public store will appear here, including guest purchases.</p></EmptyState>
      ) : null}

      {orders && orders.length > 0 ? (
        <>
          <div className="admin-orders__bar">
            <p>{waiting === 1 ? '1 order is' : `${waiting.toLocaleString()} orders are`} waiting to be fulfilled.</p>
            <div className="admin-activity__filters" role="group" aria-label="Show">
              {([['To fulfill', false], ['All', true]] as const).map(([label, all]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={showAll === all}
                  className={`admin-activity__filter ${showAll === all ? 'is-active' : ''}`.trim()}
                  onClick={() => {
                    setShowAll(all);
                    setOpenId(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {visible.length === 0 ? (
            <EmptyState compact icon="basket" title="Nothing to fulfill"><p>Choose All to see past orders.</p></EmptyState>
          ) : (
            // Explicit roles keep the table semantics when phones lay the rows out as blocks.
            <table className="admin-orders" role="table" aria-label="Customer orders">
              <thead role="rowgroup">
                <tr role="row">
                  {COLUMNS.map((column) => <th key={column} role="columnheader" scope="col">{column}</th>)}
                </tr>
              </thead>
              <tbody role="rowgroup">
                {visible.map((order) => {
                  const open = order.id === openId;
                  const detailsId = `order-${order.id}`;
                  const toggle = () => setOpenId(open ? null : order.id);
                  return (
                    <Fragment key={order.id}>
                      <tr role="row" className={`admin-orders__row ${open ? 'is-open' : ''}`.trim()} onClick={toggle}>
                        <td role="cell" className="admin-orders__id">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-controls={open ? detailsId : undefined}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggle();
                            }}
                          >
                            #{order.id.slice(0, 8)}
                          </button>
                        </td>
                        <td role="cell" className="admin-orders__date">{formatDate(order.createdAt)}</td>
                        <td role="cell" className="admin-orders__customer">
                          {order.customerName ?? order.email}
                          <small>{order.userId ? 'account' : 'guest'}</small>
                        </td>
                        <td role="cell" className="admin-orders__items">{itemsSummary(order.items)}</td>
                        <td role="cell" className="admin-orders__total">{formatMoney(order.totalCents, order.currency)}</td>
                        <td role="cell" className="admin-orders__payment" data-label="Payment">{STATUS_LABEL[order.status]}</td>
                        <td role="cell" className="admin-orders__fulfillment" data-label="Fulfillment">{FULFILLMENT_LABEL[order.fulfillmentStatus]}</td>
                      </tr>
                      {open ? (
                        <tr role="row" className="admin-orders__details-row">
                          <td role="cell" id={detailsId} colSpan={COLUMNS.length}>
                            <OrderDetails order={order} token={session.accessToken} onUpdated={update} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      ) : null}
    </section>
  );
}
