import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BatchWriteCommand, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { indexIntake, refreshHouseholds } from '../../src/services/seed-households.mjs';
import { mailingFields } from '../../src/services/seed-mailing.mjs';

const address = { line1: '1 Main Street', city: 'Austin', region: 'Texas', postalCode: '78701', country: 'US' };
function request(id: string, line1 = address.line1) {
  return { id, createdAt: '2026-01-0' + id, fulfillmentMethod: 'mail', shippingAddress: { ...address, line1 } };
}

beforeEach(() => {
  vi.stubEnv('SEED_REQUESTS_TABLE_NAME', 'requests');
  vi.stubEnv('SEED_HOUSEHOLDS_TABLE_NAME', 'index');
});
afterEach(() => vi.unstubAllEnvs());

it('looks up both addresses without scanning and ignores closed and moved candidates across pages', async () => {
  const current = { ...request('5'), addressCheck: { status: 'mismatch', matchedAddress: '2 Main St, Austin, TX 78701' } };
  const records = new Map([
    ['1', { ...request('1'), requestStatus: 'handled' }], ['2', request('2', '9 Other St')],
    ['3', request('3', '2 Main Street')], ['4', request('4')], ['5', current],
  ]);
  const keys: string[] = [];
  const send = vi.fn(async (cmd) => {
    if (cmd instanceof GetCommand) return { Item: records.get(cmd.input.Key!.requestId) };
    if (cmd instanceof BatchWriteCommand) {
      for (const entry of cmd.input.RequestItems!.index) keys.push(entry.PutRequest!.Item!.household);
      return {};
    }
    if (cmd instanceof QueryCommand) {
      expect(cmd.input.ConsistentRead).toBe(true);
      const corrected = cmd.input.ExpressionAttributeValues![':key'] === keys[0];
      if (corrected && !cmd.input.ExclusiveStartKey) return {
        Items: [{ member: '2026-01-01#1' }, { member: '2026-01-02#2' }], LastEvaluatedKey: { cursor: true },
      };
      return { Items: [{ member: corrected ? '2026-01-03#3' : '2026-01-04#4' }] };
    }
    if (cmd instanceof UpdateCommand) return {};
    throw new Error('Unexpected DynamoDB operation');
  });
  expect(await indexIntake('5', { send })).toBe('3');
  expect(send.mock.calls.at(-1)?.[0].input).toMatchObject({
    Key: { requestId: '5' }, UpdateExpression: 'SET duplicateOf = :keeper',
    ExpressionAttributeValues: { ':keeper': '3' },
  });
  expect(new Set(keys).size).toBe(2);
  expect(keys.every((key) => /^[a-f0-9]{64}$/.test(key))).toBe(true);
});

it('rebuilds in bounded batches, retries only unprocessed items and deduplicates repeated rows', async () => {
  const rows = Array.from({ length: 26 }, (_, i) => ({ ...request(String(i)), ...mailingFields(request(String(i))) }));
  const send = vi.fn().mockImplementationOnce((cmd) => ({
    UnprocessedItems: { index: cmd.input.RequestItems.index.slice(0, 2) },
  })).mockResolvedValue({});
  await refreshHouseholds([...rows, rows[0]], { send });
  expect(send.mock.calls.map(([cmd]) => cmd.input.RequestItems.index.length)).toEqual([25, 2, 1]);
  expect(send.mock.calls[1][0].input.RequestItems.index).toEqual(send.mock.calls[0][0].input.RequestItems.index.slice(0, 2));
  expect(JSON.stringify(send.mock.calls)).not.toContain('Main Street');
});

it('does not index closed requests', async () => {
  const send = vi.fn().mockResolvedValue({ Item: { ...request('1'), requestStatus: 'cancelled' } });
  expect(await indexIntake('1', { send })).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
});

it('clears stale keeper flags on the sweep and skips unchanged memberships', async () => {
  const send = vi.fn().mockResolvedValue({});
  const rows = ['1', '2'].map((id) => ({ ...request(id), ...mailingFields(request(id)), storedDuplicateOf: '0' }));
  await refreshHouseholds([rows[0], { ...rows[1], duplicateOf: '0' }], { send });
  const updates = send.mock.calls.filter(([command]) => command instanceof UpdateCommand);
  expect(updates).toHaveLength(1);
  expect(updates[0][0].input).toMatchObject({ Key: { requestId: '1' }, UpdateExpression: 'REMOVE duplicateOf' });
});
