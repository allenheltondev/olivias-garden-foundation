// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPayItForwardReport, type PayItForwardReport as Report } from '../api';
import { PayItForwardReport } from './PayItForwardReport';

vi.mock('../api', () => ({ getPayItForwardReport: vi.fn() }));

const props = { accessToken: 'token', from: '2026-11-30T00:00:00.000Z', to: '2026-12-14T00:00:00.000Z', granularity: 'week' as const };
const money = { settledGifts: 4, grossCents: 4300, refundedCents: 1500, fees: { actualCents: 207, estimatedCents: 39, giftsWithEstimatedFee: 1 }, netCents: 2554, averageGiftCents: 1075, uniqueDonors: 2 };
const cohortTotals = {
  ...money,
  requests: 5, eligibleRequests: 4, requestsWithCheckout: 3, uniqueRequesters: 4, checkoutsStarted: 7, checkoutsCompleted: 4, checkoutCompletionRate: 0.5714,
  convertedRequests: 2, eligibleConversionRate: 0.5, gifts: { pending: 1, failed: 1, paid: 3, refunded: 1 }, netPerEligibleRequestCents: 639, netPerRequestCents: 511,
};
const report: Report = {
  range: { from: props.from, to: props.to, granularity: 'week' },
  definitions: {},
  cohort: {
    totals: cohortTotals,
    buckets: [
      { ...cohortTotals, periodStart: '2026-11-30T00:00:00.000Z', requests: 2, eligibleRequests: 2, requestsWithCheckout: 2, convertedRequests: 1, eligibleConversionRate: 0.5, netCents: 657 },
      { ...cohortTotals, periodStart: '2026-12-07T00:00:00.000Z', requests: 3, eligibleRequests: 2, requestsWithCheckout: 2, convertedRequests: 1, eligibleConversionRate: 0.5, netCents: 1897 },
    ],
  },
  settlement: { totals: { ...money, netCents: 2554 }, buckets: [] },
  channels: [
    { channel: 'ai', requests: 1, eligibleRequests: 1, requestsWithCheckout: 1, convertedRequests: 1, eligibleConversionRate: 1, settledGifts: 2, grossCents: 800, netCents: 716 },
    { channel: 'email', requests: 0, eligibleRequests: 0, requestsWithCheckout: 0, convertedRequests: 0, eligibleConversionRate: null, settledGifts: 0, grossCents: 0, netCents: 0 },
    { channel: 'unknown', requests: 1, eligibleRequests: 1, requestsWithCheckout: 0, convertedRequests: 0, eligibleConversionRate: 0, settledGifts: 0, grossCents: 0, netCents: 0 },
  ],
};

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }

afterEach(cleanup);
beforeEach(() => vi.mocked(getPayItForwardReport).mockReset());

describe('PayItForwardReport', () => {
  it('shows conversion, completion, money with estimated fees labelled, channels and periods', async () => {
    vi.mocked(getPayItForwardReport).mockResolvedValue(report);
    render(<PayItForwardReport {...props} />);

    expect(await screen.findByText('4 of 5')).toBeTruthy();
    expect(vi.mocked(getPayItForwardReport)).toHaveBeenCalledWith('token', { from: props.from, to: props.to, granularity: 'week' });
    const gave = screen.getByText('Eligible requests that gave').parentElement?.textContent;
    expect(gave).toContain('50.0%');
    expect(gave).toContain('2 of 4');
    expect(screen.getByText('3 opened checkout, 4 people asked')).toBeTruthy();
    expect(screen.getByText('57.1%')).toBeTruthy();
    expect(screen.getByText('4 of 7 started')).toBeTruthy();
    expect(screen.getByText('$10.75')).toBeTruthy();
    expect(screen.getAllByText('$25.54').length).toBeGreaterThan(0);
    expect(screen.getByText('$0.39')).toBeTruthy();
    expect(screen.getByText(/1 gift has no recorded Stripe fee/)).toBeTruthy();

    const channels = within(screen.getByRole('region', { name: 'By where requests came from' }));
    expect(channels.getByRole('rowheader', { name: 'AI assistants' })).toBeTruthy();
    expect(channels.getByRole('rowheader', { name: 'Unknown' })).toBeTruthy();
    // Channels with no requests are left out, except unknown.
    expect(channels.queryByRole('rowheader', { name: 'Email' })).toBeNull();

    const periods = within(screen.getByRole('region', { name: 'By when the request was made' }));
    expect(periods.getAllByRole('row')).toHaveLength(3);
    expect(periods.getByRole('columnheader', { name: 'Eligible' })).toBeTruthy();
  });

  it('distinguishes loading, an empty range and an unavailable report, with retry', async () => {
    const pending = deferred<Report>();
    const emptyRange: Report = {
      ...report,
      cohort: { totals: { ...cohortTotals, requests: 3, eligibleRequests: 0 }, buckets: [] },
      settlement: { totals: { ...money, settledGifts: 0 }, buckets: [] },
    };
    vi.mocked(getPayItForwardReport)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('Service unavailable'))
      .mockResolvedValueOnce(report);

    const { rerender } = render(<PayItForwardReport {...props} />);
    expect(screen.getByRole('status').textContent).toContain('Loading');
    await act(async () => pending.resolve(emptyRange));
    expect(await screen.findByRole('heading', { name: 'No requests eligible for the gift in this range' })).toBeTruthy();
    expect(screen.getByText('3 seed requests in this range, none eligible for the gift.')).toBeTruthy();

    rerender(<PayItForwardReport {...props} granularity="month" />);
    expect(await screen.findByRole('heading', { name: 'This report is unavailable' })).toBeTruthy();
    expect(screen.getByText('Service unavailable')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('4 of 5')).toBeTruthy();
  });
});
