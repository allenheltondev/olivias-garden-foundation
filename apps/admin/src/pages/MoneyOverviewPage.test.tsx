// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getFinanceRevenue, listEntries, type FinanceRevenueResponse } from '../api';
import { MoneyLayout } from './MoneyShell';
import { MoneyOverviewPage } from './MoneyOverviewPage';

vi.mock('../api', () => ({ getFinanceRevenue: vi.fn(), listEntries: vi.fn() }));

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };
const zero = { totalCents: 0, donationOneTimeCents: 0, donationRecurringCents: 0, donationOfflineCents: 0, merchandiseCents: 0 };
const empty: FinanceRevenueResponse = { range: { from: '', to: '', granularity: 'month' }, totals: zero, buckets: [] };
const revenue: FinanceRevenueResponse = {
  ...empty,
  buckets: [
    { periodStart: '2026-01-01T06:00:00.000Z', totalCents: 10000, donationOneTimeCents: 1000, donationRecurringCents: 2000, donationOfflineCents: 3000, merchandiseCents: 4000 },
    { periodStart: '2026-03-01T06:00:00.000Z', totalCents: 500, donationOneTimeCents: 500, donationRecurringCents: 0, donationOfflineCents: 0, merchandiseCents: 0 },
  ],
};
const entry = { id: 'a', entryDate: '2026-01-31', description: 'Soil', amountCents: 2500, kind: 'expense' as const, hasReceipt: false };
const entries = [
  entry,
  { ...entry, id: 'b', kind: 'income' as const, amountCents: 700 },
  { ...entry, id: 'c', amountCents: 99900, voidedAt: '2026-02-01T00:00:00Z' },
];

function open(path = '/money/overview') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/money" element={<MoneyLayout />}>
          <Route path="overview" element={<MoneyOverviewPage session={session} />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}
const cellsOf = (name: string) =>
  within(screen.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').map((cell) => cell.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-15T18:00:00Z') });
  vi.mocked(getFinanceRevenue).mockReset().mockResolvedValue(revenue);
  vi.mocked(listEntries).mockReset().mockResolvedValue({ entries });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('shows a row per month with offline gifts counted once, voided entries left out, and totals', async () => {
  open();
  await screen.findByRole('region', { name: 'Income and expenses by month' });
  expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Jan 2026', 'Feb 2026', 'Mar 2026', 'Total']);
  expect(screen.getByRole('columnheader', { name: 'Cash & cheque donations' })).toBeTruthy();
  expect(cellsOf('Jan 2026')).toEqual(['$10.00', '$20.00', '$30.00', '$40.00', '$7.00', '$25.00', '$82.00']);
  expect(cellsOf('Feb 2026')).toEqual(Array(7).fill('$0.00'));
  expect(cellsOf('Total')).toEqual(['$15.00', '$20.00', '$30.00', '$40.00', '$7.00', '$25.00', '$87.00']);
  expect(getFinanceRevenue).toHaveBeenCalledWith('token', {
    from: '2026-01-01T06:00:00.000Z', to: '2026-03-16T05:00:00.000Z', granularity: 'month',
  });
  expect(listEntries).toHaveBeenCalledWith('token', '2026-01-01', '2026-03-15');
});

it('keeps the chosen range in the address and the tab links, by week for 30 days', async () => {
  open();
  await screen.findByRole('table');
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: '30d' } });
  expect(await screen.findByRole('region', { name: 'Income and expenses by week' })).toBeTruthy();
  expect(screen.getByRole('rowheader', { name: 'Week of Mar 9, 2026' })).toBeTruthy();
  expect(vi.mocked(getFinanceRevenue).mock.calls.at(-1)?.[1]).toMatchObject({ granularity: 'week' });
  expect(screen.getByRole('link', { name: 'Expenses' }).getAttribute('href')).toBe('/money/expenses?range=30d');
});

it('leaves net blank when donations cannot load, then recovers on retry', async () => {
  vi.mocked(getFinanceRevenue).mockRejectedValueOnce(new Error('Service unavailable'));
  open();
  await screen.findByRole('table');
  expect(screen.getByText(/Donations and merchandise are unavailable\. Service unavailable/)).toBeTruthy();
  expect(cellsOf('Total')).toEqual(['—', '—', '—', '—', '$7.00', '$25.00', '—']);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('$87.00')).toBeTruthy();
});

it('says when nothing was recorded, and ignores an older answer after the range changes', async () => {
  let resolve!: (value: FinanceRevenueResponse) => void;
  vi.mocked(getFinanceRevenue)
    .mockReturnValueOnce(new Promise((r) => { resolve = r; }))
    .mockResolvedValue(empty);
  vi.mocked(listEntries).mockResolvedValue({ entries: [] });
  open();
  expect(screen.getByRole('status').textContent).toContain('Loading');
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'last-year' } });
  expect(await screen.findByText('Nothing recorded in this range')).toBeTruthy();
  await act(async () => resolve(revenue));
  expect(screen.queryByRole('table')).toBeNull();
});
