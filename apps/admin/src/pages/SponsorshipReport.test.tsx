// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSponsorshipReport, type SponsorshipReport as Report } from '../api';
import { SponsorshipReport } from './SponsorshipReport';

vi.mock('../api', () => ({ getSponsorshipReport: vi.fn() }));

const props = { accessToken: 'token', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z', granularity: 'month' as const };
const group = (overrides = {}) => ({
  settledGifts: 0, grossCents: 0, refundedCents: 0, fees: { actualCents: 0, estimatedCents: 0, giftsWithEstimatedFee: 0 },
  netCents: 0, averageGiftCents: null, uniqueDonors: 0, gifts: { pending: 0, failed: 0, paid: 0, refunded: 0 },
  pending: { gifts: 0, amountCents: 0 }, ...overrides,
});
const report: Report = {
  range: { from: props.from, to: props.to, granularity: 'month' },
  definitions: {},
  sponsorships: {
    ...group({ settledGifts: 3, grossCents: 135000, refundedCents: 10000, fees: { actualCents: 1075, estimatedCents: 2930, giftsWithEstimatedFee: 1 }, netCents: 120995, gifts: { pending: 1, failed: 0, paid: 2, refunded: 1 }, pending: { gifts: 1, amountCents: 50000 } }),
    estimatedFundedPackets: 1359,
    impactBasis: { basis: 'estimate', costPerPacketCents: 89, settingsVersion: 3, note: 'Computed at the current packet cost, so it changes when the cost does.' },
    byType: { individual: { settledGifts: 2, grossCents: 35000, netCents: 30000 }, organization: { settledGifts: 1, grossCents: 100000, netCents: 90000 } },
    anonymousGifts: 1,
    recognitionConsentGifts: 1,
    funnel: { basis: 'started-in-range cohort, current state', checkoutsStarted: 6, checkoutsCompleted: 3, checkoutsPending: 1, checkoutCompletionRate: 0.5, settledGiftsWithoutStartRecord: 0 },
    buckets: [],
  },
  requestAssociated: group({ settledGifts: 1, grossCents: 500, netCents: 455 }),
  ordinary: group({ settledGifts: 2, grossCents: 3000, netCents: 2800 }),
  all: { settledGifts: 6, grossCents: 138500, refundedCents: 10000, netCents: 124250 },
};

afterEach(cleanup);
beforeEach(() => vi.mocked(getSponsorshipReport).mockReset());

describe('SponsorshipReport', () => {
  it('shows sponsorship money apart from other gifts, with estimates labelled', async () => {
    vi.mocked(getSponsorshipReport).mockResolvedValue(report);
    render(<SponsorshipReport {...props} />);

    expect(await screen.findByText('Net sponsorship revenue')).toBeTruthy();
    expect(vi.mocked(getSponsorshipReport)).toHaveBeenCalledWith('token', { from: props.from, to: props.to, granularity: 'month' });
    expect(screen.getByText('1,359')).toBeTruthy();
    expect(screen.getByText(/Estimate at \$0\.89 a packet/)).toBeTruthy();
    expect(screen.getByText(/1 sponsorship has no recorded Stripe fee/)).toBeTruthy();
    expect(screen.getByText(/not people or families helped/)).toBeTruthy();
    expect(screen.getByText('1 pending ($500.00), 0 failed')).toBeTruthy();

    const groups = within(screen.getByRole('region', { name: 'Compared with other gifts' }));
    expect(groups.getByRole('rowheader', { name: 'Seed program sponsorships' })).toBeTruthy();
    expect(groups.getByRole('rowheader', { name: 'Gifts after seed requests' })).toBeTruthy();
    expect(groups.getByRole('rowheader', { name: 'Ordinary donations' })).toBeTruthy();
    expect(groups.getByRole('rowheader', { name: 'All gifts' })).toBeTruthy();
  });

  it('shows a dash instead of packets when no packet cost is set', async () => {
    vi.mocked(getSponsorshipReport).mockResolvedValue({
      ...report,
      sponsorships: { ...report.sponsorships, estimatedFundedPackets: null, impactBasis: { ...report.sponsorships.impactBasis, costPerPacketCents: null } },
    });
    render(<SponsorshipReport {...props} />);

    expect(await screen.findByText('Set a packet cost to estimate this')).toBeTruthy();
  });

  it('says so when there are no sponsorships', async () => {
    vi.mocked(getSponsorshipReport).mockResolvedValue({
      ...report,
      sponsorships: { ...report.sponsorships, ...group(), funnel: { basis: 'started-in-range cohort, current state', checkoutsStarted: 0, checkoutsCompleted: 0, checkoutsPending: 0, checkoutCompletionRate: null, settledGiftsWithoutStartRecord: 0 } },
    });
    render(<SponsorshipReport {...props} />);

    expect(await screen.findByText('No sponsorships in this range')).toBeTruthy();
  });

  it('offers a retry when loading fails', async () => {
    vi.mocked(getSponsorshipReport).mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce(report);
    render(<SponsorshipReport {...props} />);

    expect(await screen.findByText('This report is unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Net sponsorship revenue')).toBeTruthy();
  });
});
