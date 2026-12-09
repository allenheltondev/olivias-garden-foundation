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
vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: vi.fn(() => ({ send: vi.fn() })),
  PutEventsCommand: vi.fn((input: any) => ({ input })),
}));
vi.mock('../../scripts/db-client.mjs', () => ({ createDbClient: vi.fn() }));

import { evaluateBudgetAlerts, loadAlerts } from '../../src/services/seed-budget-alerts.mjs';
import { updateSettings } from '../../src/services/seed-fulfillment-settings.mjs';
import { normalizeRequest } from '../../src/services/seed-fulfillment-report.mjs';

const NOW = new Date('2026-12-11T06:00:00.000Z'); // Dec 11, 00:00 in Chicago
const admin = { cognitoSub: 'admin-sub', email: '' };

function openMail(count: number, createdAt = '2026-11-20T15:00:00Z') {
  return Array.from({ length: count }, (_, i) =>
    normalizeRequest({ requestId: `r${i}`, createdAt, fulfillmentMethod: 'mail' }));
}

function events() {
  const send = vi.fn().mockResolvedValue({ FailedEntryCount: 0 });
  return { send, details: () => send.mock.calls.map(([c]) => JSON.parse(c.input.Entries[0].Detail)) };
}

async function setBudget(cents: number | null, extra: Record<string, unknown> = {}) {
  await updateSettings({ expectedVersion: 0, patch: { monthlyBudgetCents: cents, ...extra }, note: null }, admin, new Date('2026-12-01T12:00:00Z'));
}

beforeEach(() => {
  process.env.SEED_REQUESTS_TABLE_NAME = 'seed-requests';
  table.current = createFakeSeedTable();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('evaluateBudgetAlerts', () => {
  it('sends nothing when no budget is set, however much is committed', async () => {
    const bus = events();
    const result = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(500), eventsClient: bus });
    expect(result).toEqual({ skipped: 'budget-unset', published: [] });
    expect(bus.send).not.toHaveBeenCalled();
  });

  it('alerts when committed expense crosses 75% (not yet 90%), saying which basis crossed', async () => {
    await setBudget(1000);
    const bus = events();
    // 10 open packets at 89¢ = 890¢ committed (89%); no demand this month, so projected = committed.
    const result = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(10), eventsClient: bus });
    expect(result.published).toEqual([
      { percent: 75, basis: ['committed', 'projected'] },
    ]);
    expect(bus.details()[0]).toMatchObject({
      alertId: '2026-12#075',
      budgetMonth: '2026-12',
      thresholdPercent: 75,
      basis: ['committed', 'projected'],
      monthlyBudgetCents: 1000,
      committedCents: 890,
      timeZone: 'America/Chicago',
    });
  });

  it('alerts on projected expense alone when current demand will cross a threshold', async () => {
    await setBudget(1000);
    const bus = events();
    // 2 made this month over 10 days: 0.2/day × 21 days ≈ 4.2 more packets.
    const requests = openMail(2, '2026-12-05T15:00:00Z');
    const result = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => requests, eventsClient: bus });
    // committed 178¢ (17.8%), projected 178 + round(4.2 × 89) = 552¢ (55%): nothing yet.
    expect(result.published).toEqual([]);
    const busier = openMail(4, '2026-12-05T15:00:00Z');
    // committed 356¢, projected 356 + round(8.4 × 89) = 1104¢: every threshold, on projection only.
    const second = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => busier, eventsClient: bus });
    expect(second.published).toEqual([
      { percent: 75, basis: ['projected'] },
      { percent: 90, basis: ['projected'] },
      { percent: 100, basis: ['projected'] },
    ]);
  });

  it('sends each threshold once per budget month, however often it runs', async () => {
    await setBudget(1000);
    const bus = events();
    await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(12), eventsClient: bus });
    await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(12), eventsClient: bus });
    await evaluateBudgetAlerts({ now: new Date('2026-12-20T00:00:00Z'), loadRequests: async () => openMail(14), eventsClient: bus });
    expect(bus.details().map((d: any) => d.alertId)).toEqual(['2026-12#075', '2026-12#090', '2026-12#100']);
    const recorded = await loadAlerts('2026-12', [75, 90, 100]);
    expect([...recorded.values()].map((a: any) => a.state)).toEqual(['published', 'published', 'published']);
  });

  it('alerts again in the next budget month', async () => {
    await setBudget(1000);
    const bus = events();
    await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(9), eventsClient: bus });
    await evaluateBudgetAlerts({ now: new Date('2027-01-02T12:00:00Z'), loadRequests: async () => openMail(9), eventsClient: bus });
    expect(bus.details().map((d: any) => d.alertId)).toEqual(['2026-12#075', '2027-01#075']);
  });

  it('lets only one of two concurrent runs send', async () => {
    await setBudget(1000);
    const bus = events();
    const run = () => evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(9), eventsClient: bus });
    await Promise.all([run(), run(), run()]);
    expect(bus.send).toHaveBeenCalledTimes(1);
  });

  it('retries a failed publish on the next run, then stops once published', async () => {
    await setBudget(1000);
    const bus = events();
    bus.send.mockRejectedValueOnce(new Error('EventBridge down'));
    await expect(evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(9), eventsClient: bus }))
      .rejects.toThrow(/75/);
    expect((await loadAlerts('2026-12', [75])).get(75).state).toBe('publishing');

    const later = new Date(NOW.getTime() + 1000);
    const retry = await evaluateBudgetAlerts({ now: later, loadRequests: async () => openMail(9), eventsClient: bus });
    expect(retry.published).toEqual([{ percent: 75, basis: ['committed', 'projected'] }]);
    // Same alert id and occurredAt as the first attempt, so the notifier dedupes a double publish.
    const [first, second] = bus.send.mock.calls.map(([c]) => JSON.parse(c.input.Entries[0].Detail));
    expect(second.alertId).toBe(first.alertId);
    expect(second.occurredAt).toBe(first.occurredAt);
    await evaluateBudgetAlerts({ now: later, loadRequests: async () => openMail(9), eventsClient: bus });
    expect(bus.send).toHaveBeenCalledTimes(2);
  });

  it('treats a rejected EventBridge entry as a failure to retry', async () => {
    await setBudget(1000);
    const bus = events();
    bus.send.mockResolvedValueOnce({ FailedEntryCount: 1 });
    await expect(evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(9), eventsClient: bus })).rejects.toThrow();
    const retry = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(9), eventsClient: bus });
    expect(retry.published).toHaveLength(1);
  });

  it('takes over a claim whose run died, once its lease expires', async () => {
    await setBudget(1000);
    table.current.store.set('budget-alert#2026-12#075', {
      requestId: 'budget-alert#2026-12#075', alertState: 'publishing', leaseUntil: NOW.getTime() + 30_000, detectedAt: '2026-12-10T00:00:00.000Z',
    });
    const bus = events();
    const held = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(9), eventsClient: bus });
    expect(held.published).toEqual([]);
    const expired = await evaluateBudgetAlerts({ now: new Date(NOW.getTime() + 61_000), loadRequests: async () => openMail(9), eventsClient: bus });
    expect(expired.published).toHaveLength(1);
    expect(bus.details()[0].occurredAt).toBe('2026-12-10T00:00:00.000Z');
  });

  it('never blocks requests or turns on the waitlist', async () => {
    await setBudget(100);
    const bus = events();
    const before = table.current.log.length;
    await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(50), eventsClient: bus });
    const writes = table.current.log.slice(before).filter((entry: any) => entry.type === 'UpdateCommand' || entry.type === 'TransactWriteCommand');
    expect(writes.every((entry: any) => String(entry.input.Key?.requestId ?? '').startsWith('budget-alert#'))).toBe(true);
    expect(table.current.store.get('config#seed-fulfillment').waitlistEnabled).toBe(false);
  });

  it('uses the configured thresholds', async () => {
    await setBudget(1000, { alertThresholdsPercent: [50] });
    const bus = events();
    const result = await evaluateBudgetAlerts({ now: NOW, loadRequests: async () => openMail(6), eventsClient: bus });
    expect(result.published).toEqual([{ percent: 50, basis: ['committed', 'projected'] }]);
  });
});
