// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSeedFulfillmentSettings, updateSeedFulfillmentSettings, type SeedFulfillmentSettings } from '../api';
import { SeedFulfillmentSettingsPanel, parseDollarsToCents } from './SeedFulfillmentSettingsPanel';

vi.mock('../api', () => ({
  getSeedFulfillmentSettings: vi.fn(),
  updateSeedFulfillmentSettings: vi.fn(),
}));

afterEach(cleanup);

const settings: SeedFulfillmentSettings = {
  version: 2, effectiveFrom: '2026-12-09T00:00:00.000Z', changedAt: '2026-12-09T00:00:00.000Z', changedByCognitoSub: 'sub',
  changedByEmail: 'admin@example.com', note: 'Budget for December', changedFields: ['monthlyBudgetCents'],
  postageCents: 82, packagingCents: 7, costPerPacketCents: 89, costBasis: 'estimate', monthlyBudgetCents: 1000,
  budgetTimeZone: 'America/Chicago', alertThresholdsPercent: [75, 90, 100], waitlistEnabled: false,
};

beforeEach(() => {
  onSaved.mockReset();
  vi.mocked(getSeedFulfillmentSettings).mockReset().mockResolvedValue({ settings, history: [settings, { ...settings, version: 0, changedFields: [] }] });
  vi.mocked(updateSeedFulfillmentSettings).mockReset().mockResolvedValue({ changed: true, settings: { ...settings, version: 3 } });
});

const onSaved = vi.fn();
function renderPanel() {
  return render(<SeedFulfillmentSettingsPanel accessToken="token" onSaved={onSaved} />);
}

describe('SeedFulfillmentSettingsPanel', () => {
  it('saves settings with the version it edited, in cents, and reports the save', async () => {
    renderPanel();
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
    expect(onSaved).toHaveBeenCalled();
  });

  it('refuses negative or malformed amounts before sending', async () => {
    renderPanel();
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
