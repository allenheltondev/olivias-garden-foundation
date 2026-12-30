import { useCallback } from 'react';
import { EmptyState } from '@olivias/ui';
import { getFinanceRevenue, listEntries, type FinanceBucket, type FinanceEntry } from '../api';
import type { AdminSession } from '../auth/session';
import { centralDate } from './accounting-range';
import { formatDate, formatMoney, useMoneyRange, useReport } from './money';
import { MoneyHeader, Unavailable } from './MoneyShell';

type Grain = 'week' | 'month';

const COLUMNS = [
  { key: 'oneTime', label: 'One-time donations' },
  { key: 'recurring', label: 'Recurring donations' },
  { key: 'offline', label: 'Cash & cheque donations' },
  { key: 'merchandise', label: 'Merchandise' },
  { key: 'other', label: 'Other income' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'net', label: 'Net' },
] as const;

/** A null cell means its source could not be loaded. */
type Cells = Record<(typeof COLUMNS)[number]['key'], number | null>;

/** The month (YYYY-MM) or Monday (YYYY-MM-DD) a calendar date is reported under. */
function periodKey(date: string, grain: Grain): string {
  if (grain === 'month') return date.slice(0, 7);
  const day = new Date(date);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function periodLabel(key: string, grain: Grain): string {
  if (grain === 'week') return `Week of ${formatDate(key)}`;
  return new Date(`${key}-01`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', year: 'numeric' });
}

/** Every period in the range, including ones where nothing happened. */
function periodsIn(first: string, last: string, grain: Grain): string[] {
  const keys = new Set<string>();
  for (const day = new Date(first); day.toISOString().slice(0, 10) <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    keys.add(periodKey(day.toISOString().slice(0, 10), grain));
  }
  return [...keys];
}

// totalCents already includes the cash and cheque gifts; do not add them again.
function cells(revenue: FinanceBucket[] | undefined, entries: FinanceEntry[] | undefined): Cells {
  const sum = <T,>(rows: T[] | undefined, value: (row: T) => number) =>
    rows ? rows.reduce((total, row) => total + value(row), 0) : null;
  const ledger = (kind: FinanceEntry['kind']) =>
    sum(entries, (row) => (row.kind === kind && !row.voidedAt ? row.amountCents : 0));
  const total = sum(revenue, (row) => row.totalCents);
  const other = ledger('income');
  const expenses = ledger('expense');
  return {
    oneTime: sum(revenue, (row) => row.donationOneTimeCents),
    recurring: sum(revenue, (row) => row.donationRecurringCents),
    offline: sum(revenue, (row) => row.donationOfflineCents ?? 0),
    merchandise: sum(revenue, (row) => row.merchandiseCents),
    other,
    expenses,
    net: total === null || other === null || expenses === null ? null : total + other - expenses,
  };
}

export function MoneyOverviewPage({ session }: { session: AdminSession }) {
  const { first, last, from, to, granularity } = useMoneyRange();
  const token = session.accessToken;
  const revenue = useReport(useCallback(() => getFinanceRevenue(token, { from, to, granularity }), [token, from, to, granularity]));
  const ledger = useReport(useCallback(() => listEntries(token, first, last), [token, first, last]));

  const buckets = revenue.data?.buckets;
  const entries = ledger.data?.entries;
  const isLoading = revenue.isLoading || ledger.isLoading;
  const isEmpty = buckets?.length === 0 && entries?.every((row) => row.voidedAt);

  const rows = periodsIn(first, last, granularity).map((key) => ({
    key,
    cells: cells(
      buckets?.filter((bucket) => periodKey(centralDate(bucket.periodStart), granularity) === key),
      entries?.filter((entry) => periodKey(entry.entryDate, granularity) === key)
    ),
  }));
  const totals = cells(buckets, entries);
  const amounts = (row: Cells) => COLUMNS.map((column) => <td key={column.key}>{formatMoney(row[column.key])}</td>);
  const caption = `Income and expenses by ${granularity}`;

  return (
    <section className="admin-section admin-money" aria-busy={isLoading}>
      <MoneyHeader title="Money overview" />
      {revenue.error ? <Unavailable what="Donations and merchandise are" error={revenue.error} onRetry={revenue.retry} /> : null}
      {ledger.error ? <Unavailable what="Ledger income and expenses are" error={ledger.error} onRetry={ledger.retry} /> : null}

      {isLoading ? (
        <p role="status">Loading income and expenses…</p>
      ) : isEmpty ? (
        <EmptyState compact icon="journal" title="Nothing recorded in this range">
          <p>Choose another date range to look further back.</p>
        </EmptyState>
      ) : revenue.error && ledger.error ? null : (
        <div className="admin-table-scroll money-table-wrap" role="region" aria-label={caption} tabIndex={0}>
          <table className="money-table money-table--overview">
            <thead>
              <tr>
                <th scope="col">{granularity === 'week' ? 'Week' : 'Month'}</th>
                {COLUMNS.map((column) => <th key={column.key} scope="col">{column.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{periodLabel(row.key, granularity)}</th>
                  {amounts(row.cells)}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                {amounts(totals)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}
