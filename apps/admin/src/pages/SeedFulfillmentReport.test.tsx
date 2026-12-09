// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getSeedFulfillmentReport,
  getSeedFulfillmentSettings,
  updateSeedFulfillmentSettings,
  type SeedFulfillmentReport as Report,
  type SeedFulfillmentSettings,
} from '../api';
import { SeedFulfillmentReport } from './SeedFulfillmentReport';
import { parseDollarsToCents } from './SeedFulfillmentSettingsPanel';

vi.mock('../api', () => ({
  getSeedFulfillmentReport: vi.fn(),
  getSeedFulfillmentSettings: vi.fn(),
  updateSeedFulfillmentSettings: vi.fn(),
}));

afterEach(cleanup);

const costs = { packets: 3, estimatedCents: 258, bestKnownCents: 289, actual: { packets: 1, cents: 120, estimatedCentsForSamePackets: 89 } };
const totals = {
  received: 7, receivedMail: 6, fulfilled: 4, fulfilledMail: 3, cancelled: 1, enteredWaitlist: 1, releasedFromWaitlist: 0,
  incurred: costs, netDonationsCents: 1853, netDonationsByKind: { payItForwardCents: 853, sponsorshipCents: 1000 }, revenueCoverageRate: 6.4118, netFundingGapCents: -1564,
};

function report(overrides: Partial<Report['budget']> = {}): Report {
  return {
    range: { from: '2026-12-01T06:00:00.000Z', to: '2027-01-01T06:00:00.000Z', granularity: 'day', timeZone: 'America/Chicago' },
    definitions: { projection: 'projectedEndOfMonthCents = incurred + outstanding + new' },
    costBasis: { basis: 'estimate', costPerPacketCents: 89, postageCents: 82, packagingCents: 7, settingsVersion: 2, effectiveFrom: '2026-12-09T00:00:00.000Z' },
    donationsAvailable: true,
    totals,
    buckets: [{ periodStart: '2026-12-04T06:00:00.000Z', ...totals }],
    current: {
      asOf: '2026-12-11T06:00:00.000Z',
      outstanding: { requests: 4, mailRequests: 4, committedEstimatedCents: 356 },
      waitlisted: { requests: 1, mailRequests: 1, uncommittedEstimatedCents: 89 },
      waitlistEnabled: false,
    },
    budget: {
      period: { month: '2026-12', start: '', end: '', timeZone: 'America/Chicago', daysInMonth: 31, elapsedDays: 10, remainingDays: 21 },
      budgetSet: true,
      monthlyBudgetCents: 1000,
      costPerPacketCents: 89,
      settingsVersion: 2,
      incurred: costs,
      outstandingCommitted: { mailRequests: 4, estimatedCents: 356 },
      waitlistedUncommitted: { mailRequests: 1, estimatedCents: 89 },
      committedCents: 645,
      projection: {
        label: 'projection', formula: 'f', mailRequestsThisMonth: 5, dailyDemand: 0.5, waitlistEnabled: false,
        projectedNewRequests: 10.5, projectedWaitlistAdditions: 0, projectedNewCents: 935, projectedEndOfMonthCents: 1580,
      },
      remainingBudget: { afterCommittedCents: 355, afterProjectedCents: -580 },
      percentOfBudget: { committed: 0.645, projected: 1.58 },
      netDonationsCents: 1853,
      netDonationsByKind: { payItForwardCents: 853, sponsorshipCents: 1000 },
      netFundingGap: { incurredCents: -1564, committedCents: -1208, projectedCents: -273 },
      thresholds: [
        { percent: 75, thresholdCents: 750, committedCrossed: false, projectedCrossed: true, alert: { state: 'published', basis: ['projected'], detectedAt: null, publishedAt: '2026-12-10T12:00:00.000Z' } },
        { percent: 100, thresholdCents: 1000, committedCrossed: false, projectedCrossed: true, alert: null },
      ],
      ...overrides,
    },
  };
}

const settings: SeedFulfillmentSettings = {
  version: 2, effectiveFrom: '2026-12-09T00:00:00.000Z', changedAt: '2026-12-09T00:00:00.000Z', changedByCognitoSub: 'sub',
  changedByEmail: 'admin@example.com', note: 'Budget for December', changedFields: ['monthlyBudgetCents'],
  postageCents: 82, packagingCents: 7, costPerPacketCents: 89, costBasis: 'estimate', monthlyBudgetCents: 1000,
  budgetTimeZone: 'America/Chicago', alertThresholdsPercent: [75, 90, 100], waitlistEnabled: false,
};

beforeEach(() => {
  vi.mocked(getSeedFulfillmentReport).mockReset().mockResolvedValue(report());
  vi.mocked(getSeedFulfillmentSettings).mockReset().mockResolvedValue({ settings, history: [settings, { ...settings, version: 0, changedFields: [] }] });
  vi.mocked(updateSeedFulfillmentSettings).mockReset().mockResolvedValue({ changed: true, settings: { ...settings, version: 3 } });
});

function renderReport() {
  return render(<SeedFulfillmentReport accessToken="token" from="2026-12-01" to="2027-01-01" granularity="day" />);
}

describe('SeedFulfillmentReport', () => {
  it('shows budget, committed and labelled projected expense, waitlisted cost apart, and which basis crossed', async () => {
    renderReport();
    expect(await screen.findByRole('heading', { name: 'Mailing budget for 2026-12 (America/Chicago)' })).toBeTruthy();
    expect(screen.getByText('Projected by month end (projection)')).toBeTruthy();
    expect(screen.getByText('$15.80 · 158.0%')).toBeTruthy();
    expect(screen.getByText('Waitlisted, not committed')).toBeTruthy();
    expect(screen.getByText(/75% \(\$7\.50\): crossed by projected expense; alert issued/)).toBeTruthy();
    expect(screen.getByText(/\$2\.58 estimated; 1 packets with actual cost/)).toBeTruthy();
    expect(vi.mocked(getSeedFulfillmentReport)).toHaveBeenCalledWith('token', { from: '2026-12-01', to: '2027-01-01', granularity: 'day' });
  });

  it('shows seed program revenue with the pay-it-forward and sponsorship split', async () => {
    renderReport();
    expect(await screen.findByText('Covered by seed program gifts')).toBeTruthy();
    expect(screen.getByText(/\$18\.53 net \(\$8\.53 pay it forward, \$10\.00 sponsorships\); gap/)).toBeTruthy();
    expect(screen.getByText('$18.53 ($8.53 pay it forward, $10.00 sponsorships)')).toBeTruthy();
  });

  it('says there are no alerts when no budget is set', async () => {
    vi.mocked(getSeedFulfillmentReport).mockResolvedValue(report({ budgetSet: false, monthlyBudgetCents: null, remainingBudget: null, percentOfBudget: null, thresholds: [] }));
    renderReport();
    expect(await screen.findByText(/No monthly budget is set, so there are no budget alerts/)).toBeTruthy();
    expect(screen.queryByText('Left after committed')).toBeNull();
  });

  it('offers a retry when the report fails', async () => {
    vi.mocked(getSeedFulfillmentReport).mockRejectedValueOnce(new Error('Service unavailable'));
    renderReport();
    expect(await screen.findByText('This report is unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: /Mailing budget for 2026-12/ })).toBeTruthy();
  });

  it('saves settings with the version it edited, in cents, and reloads the report', async () => {
    renderReport();
    const postage = await screen.findByLabelText('Postage per packet ($)');
    fireEvent.change(postage, { target: { value: '0.85' } });
    fireEvent.change(screen.getByLabelText('Monthly mailing budget ($)'), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Put new mailed requests on a waitlist'));
    expect(screen.getByText(/new mailed requests join the waitlist/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(updateSeedFulfillmentSettings).toHaveBeenCalled());
    expect(vi.mocked(updateSeedFulfillmentSettings).mock.calls[0][1]).toMatchObject({
      expected_version: 2,
      postage_cents: 85,
      packaging_cents: 7,
      monthly_budget_cents: null,
      alert_thresholds_percent: [75, 90, 100],
      waitlist_enabled: true,
    });
    expect(await screen.findByText('Saved as version 3.')).toBeTruthy();
    await waitFor(() => expect(vi.mocked(getSeedFulfillmentReport).mock.calls.length).toBeGreaterThan(1));
  });

  it('refuses negative or malformed amounts before sending', async () => {
    renderReport();
    fireEvent.change(await screen.findByLabelText('Envelope and packaging ($)'), { target: { value: '-0.07' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText(/must be amounts like 0.82/)).toBeTruthy();
    expect(updateSeedFulfillmentSettings).not.toHaveBeenCalled();
  });
});

describe('parseDollarsToCents', () => {
  it('reads dollars into whole cents without float error', () => {
    expect(parseDollarsToCents('0.82')).toBe(82);
    expect(parseDollarsToCents('$1.1')).toBe(110);
    expect(parseDollarsToCents('150')).toBe(15000);
    expect(parseDollarsToCents('0.825')).toBeNull();
    expect(parseDollarsToCents('-1')).toBeNull();
  });
});
