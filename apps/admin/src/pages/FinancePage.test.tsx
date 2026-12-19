// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFinanceRevenue, getPayItForwardReport, type FinanceRevenueResponse, type PayItForwardReport } from '../api';
import { FinancePage, formatBucketLabel } from './FinancePage';
vi.mock('../api', () => ({
  listEntries: vi.fn(() => new Promise(() => {})),
  listContributions: vi.fn(() => new Promise(() => {})),
  getFinanceRevenue: vi.fn(),
  getPayItForwardReport: vi.fn(),
  getSponsorshipReport: vi.fn(() => new Promise(() => {})),
  // Seed mailing costs (#455) have their own tests; keep them loading here.
  getSeedFulfillmentReport: vi.fn(() => new Promise(() => {})),
  getSeedFulfillmentSettings: vi.fn(() => new Promise(() => {})),
}));
const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };
const empty: FinanceRevenueResponse = { range: { from: '2026-01-01', to: '2026-06-30', granularity: 'month' }, totals: { totalCents: 0, donationOneTimeCents: 0, donationRecurringCents: 0, merchandiseCents: 0 }, buckets: [] };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
afterEach(cleanup);
const money = { settledGifts: 0, grossCents: 0, refundedCents: 0, fees: { actualCents: 0, estimatedCents: 0, giftsWithEstimatedFee: 0 }, netCents: 0, averageGiftCents: null, uniqueDonors: 0 };
const noGifts: PayItForwardReport = { range: empty.range, definitions: {}, cohort: { totals: { ...money, requests: 0, eligibleRequests: 0, requestsWithCheckout: 0, uniqueRequesters: 0, checkoutsStarted: 0, checkoutsCompleted: 0, checkoutCompletionRate: null, convertedRequests: 0, eligibleConversionRate: null, gifts: { pending: 0, failed: 0, paid: 0, refunded: 0 }, netPerEligibleRequestCents: null, netPerRequestCents: null }, buckets: [] }, settlement: { totals: money, buckets: [] }, channels: [] };
beforeEach(() => {
  vi.mocked(getFinanceRevenue).mockReset();
  vi.mocked(getPayItForwardReport).mockReset().mockResolvedValue(noGifts);
});
describe('finance data states', () => {
  it('distinguishes loading, unavailable, and a successful zero total, with retry', async () => {
    const pending = deferred<FinanceRevenueResponse>();
    vi.mocked(getFinanceRevenue).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce(empty);
    render(<FinancePage session={session} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Finance' })).toBeTruthy();
    expect(screen.getAllByText('Loading…')).toHaveLength(4);
    expect(screen.queryByText('$0.00')).toBeNull();
    await act(async () => pending.resolve(empty));
    expect(await screen.findByRole('heading', { name: 'No revenue in this range yet' })).toBeTruthy();
    expect(screen.getAllByText('$0.00')).toHaveLength(4);
    fireEvent.click(screen.getByRole('tab', { name: 'Last 30 days' }));
    expect(await screen.findByRole('heading', { name: 'Revenue is unavailable' })).toBeTruthy();
    expect(screen.getAllByText('Unavailable')).toHaveLength(4);
    expect(screen.queryByText('$0.00')).toBeNull();
    expect(screen.queryByText('No revenue in this range yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No revenue in this range yet')).toBeTruthy();
    expect(screen.getAllByText('$0.00')).toHaveLength(4);
  });
  it('ignores an older response after a date range changes', async () => {
    const older = deferred<FinanceRevenueResponse>();
    vi.mocked(getFinanceRevenue).mockReturnValueOnce(older.promise).mockResolvedValueOnce(empty);
    render(<FinancePage session={session} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Last 30 days' }));
    await waitFor(() => expect(screen.getAllByText('$0.00')).toHaveLength(4));
    await act(async () => older.resolve({ ...empty, totals: { ...empty.totals, totalCents: 5000 } }));
    expect(screen.queryByText('$50.00')).toBeNull();
    expect(screen.getAllByText('$0.00')).toHaveLength(4);
  });
});
describe('gifts after seed requests', () => {
  it('asks for the same range and granularity as the revenue chart', async () => {
    vi.mocked(getFinanceRevenue).mockResolvedValue(empty);
    render(<FinancePage session={session} />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Gifts after seed requests' })).toBeTruthy();
    const [revenueToken, revenueRange] = vi.mocked(getFinanceRevenue).mock.calls[0];
    expect(vi.mocked(getPayItForwardReport).mock.calls[0]).toEqual([revenueToken, revenueRange]);
    fireEvent.click(screen.getByRole('tab', { name: 'Weekly' }));
    await waitFor(() => expect(vi.mocked(getPayItForwardReport).mock.calls.at(-1)?.[1]).toMatchObject({ granularity: 'week', from: revenueRange?.from }));
  });
});

it('labels the Central day and month independently of browser timezone', () => {
  const instant = '2026-07-01T04:59:00Z';
  expect(formatBucketLabel(instant, 'day')).toBe('Jun 30');
  expect(formatBucketLabel(instant, 'month')).toBe('Jun 2026');
  expect(formatBucketLabel('2026-07-01T05:00:00Z', 'month')).toBe('Jul 2026');
  expect(formatBucketLabel('2026-06-29T05:00:00Z', 'week')).toBe('Wk of Jun 29');
});
