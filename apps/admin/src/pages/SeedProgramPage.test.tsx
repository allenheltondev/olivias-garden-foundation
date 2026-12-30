// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  getPayItForwardReport,
  getSeedFulfillmentReport,
  getSponsorshipReport,
  type PayItForwardReport,
  type SeedFulfillmentReport,
  type SponsorshipReport,
} from '../api';
import { SeedProgramPage } from './SeedProgramPage';

vi.mock('../api', () => ({
  getPayItForwardReport: vi.fn(), getSeedFulfillmentReport: vi.fn(), getSponsorshipReport: vi.fn(),
}));

const session = { accessToken: 'token', email: 'admin@example.com', displayName: 'Admin', isAdmin: true };
const costs = { packets: 3, estimatedCents: 258, bestKnownCents: 289, actual: { packets: 1, cents: 120, estimatedCentsForSamePackets: 89 } };
const totals = {
  received: 7, receivedMail: 6, fulfilled: 4, fulfilledMail: 3, cancelled: 1, enteredWaitlist: 1, releasedFromWaitlist: 0,
  handedOut: { handouts: 2, packets: 11 }, packetsDistributed: 15,
  incurred: costs, netDonationsCents: 1853, netDonationsByKind: { payItForwardCents: 853, sponsorshipCents: 1000 }, revenueCoverageRate: 6.4118, netFundingGapCents: -1564,
};

function fulfillment(budget: Partial<SeedFulfillmentReport['budget']> = {}, overrides: Partial<SeedFulfillmentReport['totals']> = {}): SeedFulfillmentReport {
  return {
    range: { from: '', to: '', granularity: 'month', timeZone: 'America/Chicago' },
    definitions: { projection: 'projectedEndOfMonthCents = incurred + outstanding + new' },
    costBasis: { basis: 'estimate', costPerPacketCents: 89, postageCents: 82, packagingCents: 7, settingsVersion: 2, effectiveFrom: '' },
    donationsAvailable: true,
    totals: { ...totals, ...overrides },
    buckets: [{ periodStart: '2026-12-01T06:00:00.000Z', ...totals }],
    current: {
      asOf: '',
      outstanding: { requests: 4, mailRequests: 4, committedEstimatedCents: 356 },
      waitlisted: { requests: 1, mailRequests: 1, uncommittedEstimatedCents: 89 },
      waitlistEnabled: false,
    },
    budget: {
      period: { month: '2026-12', start: '', end: '', timeZone: 'America/Chicago', daysInMonth: 31, elapsedDays: 10, remainingDays: 21 },
      budgetSet: true, monthlyBudgetCents: 1000, costPerPacketCents: 89, settingsVersion: 2, incurred: costs,
      outstandingCommitted: { mailRequests: 4, estimatedCents: 356 },
      waitlistedUncommitted: { mailRequests: 1, estimatedCents: 89 },
      committedCents: 645,
      projection: {
        label: 'projection', formula: 'f', mailRequestsThisMonth: 5, dailyDemand: 0.5, waitlistEnabled: false,
        projectedNewRequests: 10.5, projectedWaitlistAdditions: 0, projectedNewCents: 935, projectedEndOfMonthCents: 1580,
      },
      remainingBudget: { afterCommittedCents: 355, afterProjectedCents: -580 },
      percentOfBudget: { committed: 0.645, projected: 1.58 },
      netDonationsCents: 1853, netDonationsByKind: null, netFundingGap: null, thresholds: [],
      ...budget,
    },
  };
}

// Only the net of each gift group is read.
const sponsorship = { sponsorships: { netCents: 1000 }, requestAssociated: { netCents: 853 } } as SponsorshipReport;
const channel = { requests: 1, eligibleRequests: 1, requestsWithCheckout: 1, convertedRequests: 1, eligibleConversionRate: 1, settledGifts: 2, grossCents: 800, netCents: 716 };
const payItForward = {
  cohort: { totals: { requests: 2 } },
  channels: [
    { ...channel, channel: 'ai' },
    { ...channel, channel: 'email', requests: 0 },
    { ...channel, channel: 'unknown', netCents: 0 },
  ],
} as PayItForwardReport;

const open = () => render(<MemoryRouter><SeedProgramPage session={session} /></MemoryRouter>);
const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

beforeEach(() => {
  vi.mocked(getSeedFulfillmentReport).mockReset().mockResolvedValue(fulfillment());
  vi.mocked(getSponsorshipReport).mockReset().mockResolvedValue(sponsorship);
  vi.mocked(getPayItForwardReport).mockReset().mockResolvedValue(payItForward);
});
afterEach(cleanup);

it('summarizes requests, packets, cost, gifts, coverage and budget, then channels', async () => {
  open();
  expect(await screen.findByText('Yes. Seed program gifts covered the mailing cost, with $15.64 to spare.')).toBeTruthy();
  expect(fact('Requests received')).toBe('7');
  expect(fact('Requests fulfilled')).toBe('4');
  expect(fact('Outstanding now')).toBe('4');
  expect(fact('Waitlisted now')).toBe('1');
  expect(fact('Packets handed out in person')).toBe('11');
  expect(fact('Total packets distributed')).toBe('15');
  expect(fact('Mailing cost')).toBe('$2.89');
  expect(fact('Gifts after seed requests')).toBe('$8.53');
  expect(fact('Sponsorships')).toBe('$10.00');
  expect(fact('Coverage (gifts ÷ cost)')).toBe('641.2%');
  expect(fact('Funding gap')).toBe('None ($15.64 over cost)');
  expect(screen.getByRole('heading', { name: 'Mailing budget for December 2026' })).toBeTruthy();
  expect(fact('Budget')).toBe('$10.00');
  expect(fact('Spent so far')).toBe('$2.89');
  expect(fact('Remaining after open requests')).toBe('$3.55');
  expect(fact('Projected by month end')).toBe('$15.80 ($5.80 over budget)');
  expect(screen.getByText('How these numbers are worked out')).toBeTruthy();

  const table = within(screen.getByRole('region', { name: 'By where requests came from' }));
  expect(table.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['AI assistants', 'Unknown']);
  expect(screen.getAllByRole('table')).toHaveLength(1);
});

it('asks all three reports for the same range', async () => {
  open();
  await screen.findByRole('table');
  const [token, range] = vi.mocked(getSeedFulfillmentReport).mock.calls[0];
  expect(range).toMatchObject({ granularity: 'month' });
  expect(vi.mocked(getSponsorshipReport).mock.calls[0]).toEqual([token, range]);
  expect(vi.mocked(getPayItForwardReport).mock.calls[0]).toEqual([token, range]);
});

it('names the gap, the missing budget, and omits hand-out lines an older API does not send', async () => {
  vi.mocked(getSeedFulfillmentReport).mockResolvedValue(fulfillment(
    { budgetSet: false, monthlyBudgetCents: null, remainingBudget: null, percentOfBudget: null },
    { handedOut: undefined, packetsDistributed: undefined, netDonationsCents: 100, revenueCoverageRate: 0.346, netFundingGapCents: 189 },
  ));
  open();
  expect(await screen.findByText(/Not yet\. .*34\.6%.*leaving \$1\.89/)).toBeTruthy();
  expect(screen.getByText(/No monthly budget is set/)).toBeTruthy();
  expect(screen.queryByText('Remaining after open requests')).toBeNull();
  expect(screen.queryByText('Packets handed out in person')).toBeNull();
  expect(screen.queryByText('Total packets distributed')).toBeNull();
});

it.each([
  ['Requests and mailing costs are', getSeedFulfillmentReport, 'Sponsorships'],
  ['Gifts are', getSponsorshipReport, 'Requests received'],
  ['Channels are', getPayItForwardReport, 'Requests received'],
])('shows only that part as unavailable when %s failing, with retry', async (message, call, other) => {
  vi.mocked(call).mockRejectedValueOnce(new Error('Service unavailable'));
  open();
  expect(await screen.findByText(`${message} unavailable. Service unavailable`)).toBeTruthy();
  expect(await screen.findByText(other)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('table')).toBeTruthy();
  expect(await screen.findByText('Sponsorships')).toBeTruthy();
  expect(await screen.findByText('Requests received')).toBeTruthy();
});
