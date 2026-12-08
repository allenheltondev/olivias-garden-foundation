import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSeedTable } from '../helpers/fake-seed-table';

const table = vi.hoisted(() => ({ current: null as any }));

vi.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: vi.fn(() => ({})) }));
vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: vi.fn(() => ({ send: (command: any) => table.current.send(command) })) },
  GetCommand: vi.fn((input: any) => ({ input, _type: 'GetCommand' })),
  ScanCommand: vi.fn((input: any) => ({ input, _type: 'ScanCommand' })),
  UpdateCommand: vi.fn((input: any) => ({ input, _type: 'UpdateCommand' })),
  TransactWriteCommand: vi.fn((input: any) => ({ input, _type: 'TransactWriteCommand' })),
}));

import {
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  SettingsConflictError,
  costPerPacketCents,
  estimateMailingCost,
  getCurrentSettings,
  getSettingsHistory,
  parseSettingsPatch,
  settingsAt,
  updateSettings,
  versionKey,
} from '../../src/services/seed-fulfillment-settings.mjs';

const admin = { cognitoSub: 'admin-sub', email: 'admin@example.com' };

beforeEach(() => {
  process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
  table.current = createFakeSeedTable();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('defaults', () => {
  it('estimates $0.89 a packet ($0.82 postage + $0.07 envelope), no budget, 75/90/100 thresholds, waitlist off', async () => {
    const settings = await getCurrentSettings();
    expect(settings).toMatchObject({
      version: 0,
      postageCents: 82,
      packagingCents: 7,
      monthlyBudgetCents: null,
      budgetTimeZone: 'America/Chicago',
      alertThresholdsPercent: [75, 90, 100],
      waitlistEnabled: false,
    });
    expect(costPerPacketCents(settings)).toBe(89);
  });
});

describe('estimateMailingCost (the shared calculation)', () => {
  it('multiplies whole cents and says it is an estimate, under which version', () => {
    expect(estimateMailingCost(3, { ...DEFAULT_SETTINGS, version: 2, effectiveFrom: '2026-12-01T00:00:00.000Z' })).toEqual({
      basis: 'estimate',
      packets: 3,
      costPerPacketCents: 89,
      postageCents: 82,
      packagingCents: 7,
      totalCents: 267,
      settingsVersion: 2,
      effectiveFrom: '2026-12-01T00:00:00.000Z',
    });
  });
});

describe('parseSettingsPatch', () => {
  it('requires the version being edited', () => {
    expect(parseSettingsPatch({ postage_cents: 90 })).toMatchObject({ ok: false, message: expect.stringMatching(/expected_version/) });
  });

  it.each([
    [{ postage_cents: -1 }, /postage_cents/],
    [{ postage_cents: 82.5 }, /postage_cents/],
    [{ packaging_cents: '7' }, /packaging_cents/],
    [{ monthly_budget_cents: -100 }, /monthly_budget_cents/],
    [{ monthly_budget_cents: 10.5 }, /monthly_budget_cents/],
    [{ budget_time_zone: 'Mars/Olympus' }, /budget_time_zone/],
    [{ alert_thresholds_percent: [75, 75] }, /alert_thresholds_percent/],
    [{ alert_thresholds_percent: [0] }, /alert_thresholds_percent/],
    [{ alert_thresholds_percent: [50.5] }, /alert_thresholds_percent/],
    [{ waitlist_enabled: 'yes' }, /waitlist_enabled/],
    [{ surprise: true }, /Unknown field/],
  ])('rejects %j', (body, message) => {
    expect(parseSettingsPatch({ expected_version: 0, ...body })).toMatchObject({ ok: false, message: expect.stringMatching(message) });
  });

  it('accepts zero amounts, null (unset) budget and sorts thresholds', () => {
    expect(parseSettingsPatch({
      expected_version: 3,
      postage_cents: 0,
      monthly_budget_cents: null,
      alert_thresholds_percent: [100, 50],
      note: '  new rate  ',
    })).toEqual({
      ok: true,
      value: { expectedVersion: 3, patch: { postageCents: 0, monthlyBudgetCents: null, alertThresholdsPercent: [50, 100] }, note: 'new rate' },
    });
  });
});

describe('updateSettings', () => {
  it('saves a new version, keeps an immutable snapshot and records who changed what', async () => {
    const result = await updateSettings(
      { expectedVersion: 0, patch: { postageCents: 90, monthlyBudgetCents: 5000 }, note: 'Postage went up' },
      admin,
      new Date('2026-12-10T15:00:00.000Z')
    );
    expect(result.changed).toBe(true);
    expect(result.settings).toMatchObject({
      version: 1,
      effectiveFrom: '2026-12-10T15:00:00.000Z',
      postageCents: 90,
      packagingCents: 7,
      monthlyBudgetCents: 5000,
      changedByCognitoSub: 'admin-sub',
      changedByEmail: 'admin@example.com',
      note: 'Postage went up',
      changedFields: ['postageCents', 'monthlyBudgetCents'],
    });
    expect(table.current.store.get(SETTINGS_KEY)).toMatchObject({ version: 1, postageCents: 90 });
    expect(table.current.store.get(versionKey(1))).toMatchObject({ version: 1, postageCents: 90, changedByCognitoSub: 'admin-sub' });
    // Neither item can be mistaken for a seed request.
    expect(table.current.store.get(SETTINGS_KEY)).not.toHaveProperty('createdAt');
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('"audit":true'));
  });

  it('rejects a save based on an older version, so concurrent edits never overwrite each other', async () => {
    await updateSettings({ expectedVersion: 0, patch: { postageCents: 90 }, note: null }, admin, new Date('2026-12-10T15:00:00Z'));
    await expect(updateSettings({ expectedVersion: 0, patch: { postageCents: 95 }, note: null }, admin))
      .rejects.toBeInstanceOf(SettingsConflictError);
    expect((await getCurrentSettings()).postageCents).toBe(90);
  });

  it('loses the race cleanly when another save lands between read and write', async () => {
    await updateSettings({ expectedVersion: 0, patch: { postageCents: 90 }, note: null }, admin, new Date('2026-12-10T15:00:00Z'));
    const realSend = table.current.send;
    let raced = false;
    table.current.send = async (command: any) => {
      if (command._type === 'TransactWriteCommand' && !raced) {
        raced = true;
        table.current.store.set(SETTINGS_KEY, { ...table.current.store.get(SETTINGS_KEY), version: 2 });
      }
      return realSend(command);
    };
    await expect(updateSettings({ expectedVersion: 1, patch: { postageCents: 99 }, note: null }, admin))
      .rejects.toBeInstanceOf(SettingsConflictError);
  });

  it('treats a retried save that already landed as a no-op, not a conflict', async () => {
    const patch = { expectedVersion: 0, patch: { monthlyBudgetCents: 5000 }, note: null };
    await updateSettings(patch, admin, new Date('2026-12-10T15:00:00Z'));
    const retry = await updateSettings(patch, admin);
    expect(retry.changed).toBe(false);
    expect(retry.settings.version).toBe(1);
  });

  it('keeps every version for reproducing past estimates', async () => {
    await updateSettings({ expectedVersion: 0, patch: { postageCents: 90 }, note: null }, admin, new Date('2026-12-10T15:00:00Z'));
    await updateSettings({ expectedVersion: 1, patch: { postageCents: 95 }, note: null }, admin, new Date('2027-01-05T15:00:00Z'));
    const history = await getSettingsHistory();
    expect(history.map((v: any) => [v.version, costPerPacketCents(v)])).toEqual([[0, 89], [1, 97], [2, 102]]);
    expect(costPerPacketCents(settingsAt(history, '2026-11-30T00:00:00Z'))).toBe(89);
    expect(costPerPacketCents(settingsAt(history, '2026-12-20T00:00:00Z'))).toBe(97);
    expect(costPerPacketCents(settingsAt(history, '2027-02-01T00:00:00Z'))).toBe(102);
  });
});
