import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { createDbClient } from '../../scripts/db-client.mjs';

const HOUR_MS = 60 * 60 * 1000;
const localHour = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', hour: '2-digit', hourCycle: 'h23'
});
const digestHours = new Set([9, 16]);
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const eventBridge = new EventBridgeClient({});

// The UTC rule covers both seasonal offsets. Use the scheduled event time,
// not the invocation time, so delayed delivery and retries keep the same window.
export function digestWindow(eventTime) {
  const time = Date.parse(eventTime);
  if (!Number.isFinite(time)) throw new Error('Missing or invalid digest schedule time');
  const end = Math.floor(time / HOUR_MS) * HOUR_MS;
  if (!digestHours.has(Number(localHour.format(end)))) return null;
  for (let start = end - HOUR_MS; start >= end - 25 * HOUR_MS; start -= HOUR_MS) {
    if (digestHours.has(Number(localHour.format(start)))) {
      return { windowStart: new Date(start).toISOString(), windowEnd: new Date(end).toISOString() };
    }
  }
  throw new Error('Could not find the previous seed digest boundary');
}

function referrerHost(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^www\./, '');
    // Keep only DNS-style hosts. Paths, queries and other client input never
    // appear in Slack. Treat missing or malformed attribution as unknown.
    if (!['http:', 'https:'].includes(url.protocol) || hostname.length > 253) return null;
    return /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

export async function collectDigest(tableName, window, client) {
  const counts = new Map();
  let newRequests = 0;
  let openBacklog = 0;
  let unknownReferrer = 0;
  let ExclusiveStartKey;
  do {
    const result = await client.send(new ScanCommand({
      TableName: tableName,
      FilterExpression: 'attribute_exists(createdAt) AND attribute_exists(fulfillmentMethod)',
      ProjectionExpression: 'createdAt, #status, #source.#referrer',
      ExpressionAttributeNames: {
        '#status': 'requestStatus', '#source': 'submissionContext', '#referrer': 'referrer'
      },
      Limit: 250,
      ExclusiveStartKey
    }));
    for (const item of result.Items ?? []) {
      if (!item.requestStatus || item.requestStatus === 'open') openBacklog += 1;
      if (item.createdAt < window.windowStart || item.createdAt >= window.windowEnd) continue;
      newRequests += 1;
      const host = referrerHost(item.submissionContext?.referrer);
      if (host) counts.set(host, (counts.get(host) ?? 0) + 1);
      else unknownReferrer += 1;
    }
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const topReferrers = [...counts]
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .slice(0, 5)
    .map(([host, count]) => ({ host, count }));
  return { ...window, newRequests, openBacklog, unknownReferrer, topReferrers };
}

// Read only aggregate payment amounts from the source of truth. No donor
// details leave the database, and different currencies never get added together.
export async function collectPaidDonations(window, makeDbClient = createDbClient) {
  const client = await makeDbClient({
    connectionTimeoutMillis: 4_000,
    statement_timeout: 4_000,
    query_timeout: 5_000
  });
  try {
    await client.connect();
    const { rows } = await client.query(
      `select lower(currency) as currency, count(*) as count, sum(amount_cents) as total_cents
         from donation_events
        where payment_status = 'paid'
          and paid_at >= $1 and paid_at < $2
        group by lower(currency)
        order by lower(currency)`,
      [window.windowStart, window.windowEnd]
    );
    return rows.map((row) => {
      const count = Number(row.count);
      const totalCents = Number(row.total_cents);
      if (!/^[a-z]{3}$/.test(row.currency) || !Number.isSafeInteger(count) || count <= 0 ||
          !Number.isSafeInteger(totalCents) || totalCents < 0) {
        throw new Error('Invalid aggregate from donation ledger');
      }
      return { currency: row.currency, count, totalCents };
    });
  } finally {
    await client.end();
  }
}

export async function runDigest(event, {
  tableName = process.env.SEED_REQUESTS_TABLE_NAME,
  documentClient = dynamo,
  eventsClient = eventBridge,
  loadDonations = collectPaidDonations
} = {}) {
  const window = digestWindow(event?.time);
  if (!window) return;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  const [detail, paidDonations] = await Promise.all([
    collectDigest(tableName, window, documentClient),
    loadDonations(window).catch(() => {
      // A Postgres outage must not drop the seed request digest or look like
      // zero donations. Keep the warning free of database connection details.
      console.warn('Paid donation totals unavailable for Slack digest', { windowEnd: window.windowEnd });
      return null;
    })
  ]);
  const result = await eventsClient.send(new PutEventsCommand({
    Entries: [{
      Source: 'okra.seed-requests',
      DetailType: 'seed-request.digest',
      Detail: JSON.stringify({ ...detail, paidDonations, occurredAt: window.windowEnd })
    }]
  }));
  if (result.FailedEntryCount) throw new Error('EventBridge rejected the seed request digest');
}

export const handler = (event) => runDigest(event);
