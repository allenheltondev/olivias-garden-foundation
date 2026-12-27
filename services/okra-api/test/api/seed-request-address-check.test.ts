import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listSeedRequests, refreshHouseholds, indexIntake } = vi.hoisted(() => ({
  listSeedRequests: vi.fn(async () => [{ id: 'r1', duplicateOf: 'r0' }]),
  refreshHouseholds: vi.fn(), indexIntake: vi.fn(async () => 'r0')
}));
vi.mock('../../src/services/seed-households.mjs', () => ({ refreshHouseholds, indexIntake }));
vi.mock('../../src/services/seed-request-admin.mjs', () => ({
  listSeedRequests
}));

const { mockCheck } = vi.hoisted(() => ({ mockCheck: vi.fn() }));
vi.mock('../../src/services/address-check.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/address-check.mjs')>()),
  checkSeedRequestAddress: mockCheck
}));

import { handler } from '../../src/handlers/seed-request-address-check.mjs';
import { selectRequests } from '../../scripts/backfill-seed-address-checks.mjs';

beforeEach(() => {
  vi.clearAllMocks();
  mockCheck.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('seed request address check handler', () => {
  it('checks the request named in the event', async () => {
    mockCheck.mockResolvedValue({ status: 'verified', issues: [] });
    await handler({ id: 'evt', detail: { requestId: 'r1', correlationId: 'c1' } });
    expect(mockCheck).toHaveBeenCalledWith('r1', { onlyMissing: true });
    expect(listSeedRequests).not.toHaveBeenCalled();
    expect(indexIntake).toHaveBeenCalledWith('r1');
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"duplicateOf":"r0"'));
  });

  it('reports older keepers during a daily sweep without rechecking', async () => {
    expect(await handler({ sweep: true })).toEqual([{ id: 'r1', duplicateOf: 'r0' }]);
    expect(refreshHouseholds).toHaveBeenCalledWith([{ id: 'r1', duplicateOf: 'r0' }]);
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it('ignores an event without a requestId', async () => {
    await handler({ detail: {} });
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it('rethrows a failed check so Lambda retries it', async () => {
    mockCheck.mockRejectedValue(new Error('throttled'));
    await expect(handler({ detail: { requestId: 'r1' } })).rejects.toThrow('throttled');
  });
});

describe('backfill selectRequests', () => {
  const mail = { fulfillmentMethod: 'mail', shippingAddress: { line1: '1 A St', country: 'US' }, createdAt: 'x' };
  const items = [
    { requestId: 'open-unchecked', ...mail },
    { requestId: 'reserved', ...mail, bulkMailBatchId: 'batch' },
    { requestId: 'open-checked', ...mail, addressCheck: { status: 'verified' } },
    { requestId: 'done', ...mail, requestStatus: 'handled' },
    { requestId: 'in-person', fulfillmentMethod: 'in_person', createdAt: 'x' },
    { requestId: 'stats#seed-requests', count: 3 },
    { requestId: 'ratelimit#1.2.3.4', count: 1 }
  ];

  it('picks unchecked open mailed requests by default', () => {
    expect(selectRequests(items).map((i) => i.requestId)).toEqual(['open-unchecked']);
  });

  it('advances a USPS migration across consecutive limited runs', () => {
    const us = { ...mail, shippingAddress: { line1: '1 A St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' } };
    const queue = [
      { requestId: 'amazon-checked', ...us, addressCheck: { status: 'verified' } },
      { requestId: 'unchecked', ...us },
      { requestId: 'usps-checked', ...us, addressCheck: { status: 'verified', provider: 'usps' } },
      { requestId: 'later', ...us, addressCheck: { status: 'mismatch' } },
      { requestId: 'canada', ...us, shippingAddress: { ...us.shippingAddress, country: 'CA', region: 'ON' } },
      { requestId: 'no-state', ...us, shippingAddress: { ...us.shippingAddress, region: '' } },
    ];
    const first = selectRequests(queue, { usps: true }).slice(0, 2).map((i) => i.requestId);
    expect(first).toEqual(['amazon-checked', 'unchecked']);
    for (const item of queue) if (first.includes(item.requestId)) item.addressCheck = { status: 'verified', provider: 'usps' };
    expect(selectRequests(queue, { usps: true }).slice(0, 2).map((i) => i.requestId)).toEqual(['later']);
  });

  it('leaves out Amazon-verified requests with unsure', () => {
    const us = { ...mail, shippingAddress: { line1: '1 A St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' } };
    const queue = [
      { requestId: 'verified', ...us, addressCheck: { status: 'verified' } },
      { requestId: 'unchecked', ...us },
      ...['street_not_found', 'mismatch', 'uncertain', 'not_found'].map((status) => ({ requestId: status, ...us, addressCheck: { status } })),
      { requestId: 'usps-uncertain', ...us, addressCheck: { status: 'uncertain', provider: 'usps' } }
    ];
    expect(selectRequests(queue, { usps: true, unsure: true }).map((i) => i.requestId))
      .toEqual(['unchecked', 'street_not_found', 'mismatch', 'uncertain', 'not_found']);
  });

  it('re-checks with force and widens with status all', () => {
    expect(selectRequests(items, { force: true }).map((i) => i.requestId)).toEqual(['open-unchecked', 'open-checked']);
    expect(selectRequests(items, { status: 'all' }).map((i) => i.requestId)).toEqual(['open-unchecked', 'done']);
  });
});

describe('backfill command line', () => {
  const script = fileURLToPath(new URL('../../scripts/backfill-seed-address-checks.mjs', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

  // Both fail before any AWS call, and only if the script actually starts (it once exited 0 on Windows).
  it('runs when started directly', () => {
    const result = run();
    expect(result.stderr).toContain('--table is required');
    expect(result.status).toBe(1);
  }, 30_000);

  it('rejects --unsure without --usps', () => {
    const result = run('--table', 't', '--unsure');
    expect(result.stderr).toContain('--unsure only works with --usps');
    expect(result.status).toBe(1);
  }, 30_000);
});
