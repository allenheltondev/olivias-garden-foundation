/**
 * Run the seed request address check (src/services/address-check.mjs) over
 * requests that were stored before it existed, or re-run it with --force.
 * New requests are checked by SeedRequestAddressCheckFunction as they arrive.
 *
 *   node scripts/backfill-seed-address-checks.mjs --table <SeedRequestsTableName> [--interval-ms 500] [--limit 25] [--status open] [--force | --usps [--unsure]] [--dry-run]
 *
 * The table name is the `SeedRequestsTableName` output of ogf-okra-<env>.
 * Runs with your AWS credentials (dynamodb Scan/GetItem/UpdateItem on the
 * table, geo-places:Geocode). Lookups run one at a time.
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { buildUspsQuery, checkSeedRequestAddress, isCheckableRequest } from '../src/services/address-check.mjs';
import { getUspsLookup } from '../src/services/usps-address.mjs';

const STATUSES = ['open', 'handled', 'cancelled', 'all'];

/**
 * With `usps`, only US requests USPS can be asked about that don't have a
 * USPS verdict yet, whatever else they have: each run moves on to new rows,
 * so a `--limit` sized to the daily quota works through the queue. `unsure`
 * leaves out the ones Amazon Location already verified.
 */
export function selectRequests(items, { status = 'open', force = false, usps = false, unsure = false } = {}) {
  return items.filter((item) => {
    const id = String(item.requestId ?? '');
    if (!item.createdAt || id.startsWith('stats#') || id.startsWith('ratelimit#')) return false;
    if (item.bulkMailBatchId || !isCheckableRequest(item)) return false;
    if (usps) {
      if (item.addressCheck?.provider === 'usps') return false;
      if (unsure && item.addressCheck?.status === 'verified') return false;
      if (String(item.shippingAddress.country).trim().toUpperCase() !== 'US' || !buildUspsQuery(item.shippingAddress)) return false;
    } else if (!force && item.addressCheck) return false;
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
      usps: { type: 'boolean', default: false },
      unsure: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false }
    }
  });
  if (!values.table) throw new Error('--table is required (the SeedRequestsTableName output of ogf-okra-<env>)');
  if (!STATUSES.includes(values.status)) throw new Error(`--status must be one of ${STATUSES.join(', ')}`);

  if (values.unsure && !values.usps) throw new Error('--unsure only works with --usps');

  const interval = Number(values['interval-ms']);
  const limit = Number(values.limit ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(interval) || interval < 250 || interval > 2147483647) throw new Error('Use --interval-ms of at least 250');
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Use a positive integer --limit');
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  if (values.usps && !(await getUspsLookup())) {
    throw new Error('--usps needs GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME or GOOGLE_ADDRESS_VALIDATION_API_KEY');
  }
  const targets = selectRequests(await scanAll(client, values.table), { status: values.status, force: values.force, usps: values.usps, unsure: values.unsure }).slice(0, limit);
  console.log(`${targets.length} request(s) to check${values['dry-run'] ? ' (dry run)' : ''}`);
  if (values['dry-run']) return;

  const tally = {};
  for (const [index, item] of targets.entries()) {
    if (index) await sleep(interval);
    try {
      const verdict = await checkSeedRequestAddress(item.requestId, {
        tableName: values.table, onlyMissing: !values.force && !values.usps, uspsOnly: values.usps, unsure: values.unsure,
        status: values.status === 'all' ? undefined : values.status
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
