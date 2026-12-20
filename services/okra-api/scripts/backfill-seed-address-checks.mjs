/**
 * Run the seed request address check (src/services/address-check.mjs) over
 * requests that were stored before it existed, or re-run it with --force.
 * New requests are checked by SeedRequestAddressCheckFunction as they arrive.
 *
 *   node scripts/backfill-seed-address-checks.mjs --table <SeedRequestsTableName> [--interval-ms 500] [--limit 25] [--status open] [--force] [--dry-run]
 *
 * The table name is the `SeedRequestsTableName` output of ogf-okra-<env>.
 * Runs with your AWS credentials (dynamodb Scan/GetItem/UpdateItem on the
 * table, geo-places:Geocode). Lookups run one at a time.
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { checkSeedRequestAddress, isCheckableRequest } from '../src/services/address-check.mjs';

const STATUSES = ['open', 'handled', 'cancelled', 'all'];

export function selectRequests(items, { status = 'open', force = false } = {}) {
  return items.filter((item) => {
    const id = String(item.requestId ?? '');
    if (!item.createdAt || id.startsWith('stats#') || id.startsWith('ratelimit#')) return false;
    if (item.bulkMailBatchId || !isCheckableRequest(item)) return false;
    if (!force && item.addressCheck) return false;
    if (status === 'all') return true;
    return (item.requestStatus ?? 'open') === status;
  });
}

async function scanAll(client, tableName) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const out = await client.send(new ScanCommand({ TableName: tableName, ExclusiveStartKey }));
    items.push(...(out.Items ?? []));
    ExclusiveStartKey = out.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function main() {
  const { values } = parseArgs({
    options: {
      table: { type: 'string' },
      status: { type: 'string', default: 'open' },
      'interval-ms': { type: 'string', default: '500' },
      limit: { type: 'string' },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false }
    }
  });
  if (!values.table) throw new Error('--table is required (the SeedRequestsTableName output of ogf-okra-<env>)');
  if (!STATUSES.includes(values.status)) throw new Error(`--status must be one of ${STATUSES.join(', ')}`);

  const interval = Number(values['interval-ms']);
  const limit = Number(values.limit ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(interval) || interval < 250 || interval > 2147483647) throw new Error('Use --interval-ms of at least 250');
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Use a positive integer --limit');
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const targets = selectRequests(await scanAll(client, values.table), { status: values.status, force: values.force }).slice(0, limit);
  console.log(`${targets.length} request(s) to check${values['dry-run'] ? ' (dry run)' : ''}`);
  if (values['dry-run']) return;

  const tally = {};
  for (const [index, item] of targets.entries()) {
    if (index) await sleep(interval);
    try {
      const verdict = await checkSeedRequestAddress(item.requestId, {
        tableName: values.table, onlyMissing: !values.force, status: values.status === 'all' ? undefined : values.status
      });
      const status = verdict?.status ?? 'skipped';
      tally[status] = (tally[status] ?? 0) + 1;
      console.log(`${item.requestId}  ${status}${verdict?.issues?.length ? `  (${verdict.issues.join(', ')})` : ''}`);
    } catch (error) {
      tally.failed = (tally.failed ?? 0) + 1;
      console.error(`${item.requestId}  failed: ${error?.name ?? error}`);
    }
  }
  console.log(JSON.stringify(tally));
  if (tally.failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
