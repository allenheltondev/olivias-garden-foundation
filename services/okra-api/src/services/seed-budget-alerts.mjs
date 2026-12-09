/**
 * Seed mailing budget alerts (#455).
 *
 * When committed or projected expense for the budget month crosses one of
 * the configured thresholds (default 75%, 90%, 100% of the budget), admins
 * are told once per budget month and threshold, through the existing
 * notification path: an `okra.seed-requests` / `seed-budget.threshold-crossed`
 * event on the default bus, which services/notifications records in the admin
 * Activity feed and posts to Slack.
 *
 * Published once per month and threshold, even with retries and concurrent
 * runs:
 * 1. A claim item `budget-alert#<month>#<threshold>` in the seed requests
 *    table is taken with a conditional update. Only one run can hold it; a
 *    run that dies holding it leaves a lease that expires, and the next run
 *    takes over. An item that says `published` is never claimed again.
 * 2. `published` means EventBridge accepted the event, not that Slack got it.
 *    The event carries a deterministic alert id; the notifications consumer
 *    keys the Activity row and a durable Slack delivery record on it, retries
 *    a failed post a bounded number of times, and records a delivery that
 *    exhausted its retries as failed. An event published twice (a run that
 *    published, then failed to mark `published`) shares that record.
 *    Delivery is at least once within those attempts: a Slack webhook takes
 *    no idempotency key, so a post whose response was lost may appear twice.
 *
 * No budget, no alerts. Crossing a threshold only notifies: it never blocks
 * seed requests or turns the waitlist on.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { buildBudgetStatus, loadFulfillmentRequests } from './seed-fulfillment-report.mjs';
import { getCurrentSettings, getSettingsHistory } from './seed-fulfillment-settings.mjs';
import { monthPeriod } from './zoned-time.mjs';

export const ALERT_EVENT = { source: 'okra.seed-requests', detailType: 'seed-budget.threshold-crossed' };
const LEASE_MS = 60_000;
const ALERT_TTL_SECONDS = 60 * 60 * 24 * 365 * 2;

let dynamo;
function getDynamo() {
  if (!dynamo) {
    dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true }
    });
  }
  return dynamo;
}

let eventBridge;
function getEventBridge() {
  if (!eventBridge) eventBridge = new EventBridgeClient({});
  return eventBridge;
}

function getTableName() {
  const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  return tableName;
}

export function alertId(month, percent) {
  return `${month}#${String(percent).padStart(3, '0')}`;
}

function alertKey(month, percent) {
  return { requestId: `budget-alert#${alertId(month, percent)}` };
}

/** Thresholds crossed in `status`, with the basis (or bases) that crossed each. */
export function crossedThresholds(status) {
  if (!status.budgetSet) return [];
  return status.thresholds
    .map((threshold) => ({
      percent: threshold.percent,
      thresholdCents: threshold.thresholdCents,
      basis: [
        ...(threshold.committedCrossed ? ['committed'] : []),
        ...(threshold.projectedCrossed ? ['projected'] : [])
      ]
    }))
    .filter((threshold) => threshold.basis.length > 0);
}

/** Alerts recorded for `month`, as a Map by threshold percent. */
export async function loadAlerts(month, thresholds) {
  const alerts = new Map();
  const results = await Promise.all(thresholds.map((percent) =>
    getDynamo().send(new GetCommand({ TableName: getTableName(), Key: alertKey(month, percent) }))));
  results.forEach((result, index) => {
    const item = result.Item;
    if (!item) return;
    alerts.set(thresholds[index], {
      state: item.alertState === 'sent' ? 'published' : item.alertState,
      basis: item.basis ?? [],
      detectedAt: item.detectedAt ?? null,
      // Earlier builds of this change (staging) wrote `sent`.
      publishedAt: item.publishedAt ?? item.sentAt ?? null
    });
  });
  return alerts;
}

/**
 * Takes the claim for one month/threshold. Returns { leaseUntil, detectedAt },
 * or null if it is published or held. `detectedAt` is kept from the first claim, so
 * a republished alert has the same occurredAt (the Activity key) as before.
 */
async function claim(month, crossing, status, now) {
  const leaseUntil = now.getTime() + LEASE_MS;
  try {
    const result = await getDynamo().send(new UpdateCommand({
      TableName: getTableName(),
      Key: alertKey(month, crossing.percent),
      UpdateExpression: [
        'SET #state = :publishing, #lease = :lease, #entityType = :entityType, #month = :month,',
        '#percent = :percent, #basis = :basis, #detectedAt = if_not_exists(#detectedAt, :now),',
        '#snapshot = :snapshot, #expiresAt = :ttl ADD #attempts :one'
      ].join(' '),
      ConditionExpression: 'attribute_not_exists(#state) OR (#state = :publishing AND #lease <= :nowMs)',
      ExpressionAttributeNames: {
        '#state': 'alertState',
        '#lease': 'leaseUntil',
        '#entityType': 'entityType',
        '#month': 'budgetMonth',
        '#percent': 'thresholdPercent',
        '#basis': 'basis',
        '#detectedAt': 'detectedAt',
        '#snapshot': 'snapshot',
        '#expiresAt': 'expiresAt',
        '#attempts': 'attempts'
      },
      ExpressionAttributeValues: {
        ':publishing': 'publishing',
        ':lease': leaseUntil,
        ':entityType': 'seed_budget_alert',
        ':month': month,
        ':percent': crossing.percent,
        ':basis': crossing.basis,
        ':now': now.toISOString(),
        ':nowMs': now.getTime(),
        ':snapshot': {
          monthlyBudgetCents: status.monthlyBudgetCents,
          committedCents: status.committedCents,
          projectedEndOfMonthCents: status.projection.projectedEndOfMonthCents,
          settingsVersion: status.settingsVersion
        },
        ':ttl': Math.floor(now.getTime() / 1000) + ALERT_TTL_SECONDS,
        ':one': 1
      },
      ReturnValues: 'ALL_NEW'
    }));
    return { leaseUntil, detectedAt: result.Attributes?.detectedAt ?? now.toISOString() };
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') return null;
    throw error;
  }
}

async function finish(month, percent, leaseUntil, published, now) {
  await getDynamo().send(new UpdateCommand({
    TableName: getTableName(),
    Key: alertKey(month, percent),
    UpdateExpression: published ? 'SET #state = :published, #publishedAt = :now REMOVE #lease' : 'SET #lease = :zero',
    ConditionExpression: '#state = :publishing AND #lease = :lease',
    ExpressionAttributeNames: {
      '#state': 'alertState',
      '#lease': 'leaseUntil',
      ...(published ? { '#publishedAt': 'publishedAt' } : {})
    },
    ExpressionAttributeValues: {
      ':publishing': 'publishing',
      ':lease': leaseUntil,
      ...(published ? { ':published': 'published', ':now': now.toISOString() } : { ':zero': 0 })
    }
  }));
}

export function alertDetail(status, crossing, detectedAt) {
  return {
    alertId: alertId(status.period.month, crossing.percent),
    budgetMonth: status.period.month,
    timeZone: status.period.timeZone,
    thresholdPercent: crossing.percent,
    thresholdCents: crossing.thresholdCents,
    basis: crossing.basis,
    monthlyBudgetCents: status.monthlyBudgetCents,
    committedCents: status.committedCents,
    incurredCents: status.incurred.bestKnownCents,
    outstandingCommittedCents: status.outstandingCommitted.estimatedCents,
    projectedEndOfMonthCents: status.projection.projectedEndOfMonthCents,
    costPerPacketCents: status.costPerPacketCents,
    waitlistEnabled: status.projection.waitlistEnabled,
    occurredAt: detectedAt
  };
}

/**
 * Checks this budget month against its thresholds and publishes one alert per
 * newly crossed threshold. Safe to run any number of times, concurrently.
 * Throws after trying every threshold if any alert could not be
 * published, so a scheduled run is retried.
 */
export async function evaluateBudgetAlerts({
  now = new Date(),
  loadRequests = loadFulfillmentRequests,
  eventsClient = getEventBridge(),
  correlationId
} = {}) {
  const settings = await getCurrentSettings();
  if (settings.monthlyBudgetCents === null) return { skipped: 'budget-unset', published: [] };

  const month = monthPeriod(now, settings.budgetTimeZone).key;
  const [versions, requests] = await Promise.all([getSettingsHistory(settings), loadRequests()]);
  // Donations don't affect the gross expense budget.
  const status = buildBudgetStatus({ requests, settings, versions, donations: null, now });
  const published = [];
  const failures = [];

  for (const crossing of crossedThresholds(status)) {
    const claimed = await claim(month, crossing, status, now);
    if (claimed === null) continue;
    const lease = claimed.leaseUntil;
    try {
      const result = await eventsClient.send(new PutEventsCommand({
        Entries: [{
          Source: ALERT_EVENT.source,
          DetailType: ALERT_EVENT.detailType,
          Detail: JSON.stringify({ ...alertDetail(status, crossing, claimed.detectedAt), correlationId })
        }]
      }));
      if ((result?.FailedEntryCount ?? 0) > 0) throw new Error('EventBridge rejected the budget alert');
      await finish(month, crossing.percent, lease, true, now);
      published.push({ percent: crossing.percent, basis: crossing.basis });
      console.info(JSON.stringify({
        level: 'info', correlationId, message: 'Seed budget alert published', budgetMonth: month,
        thresholdPercent: crossing.percent, basis: crossing.basis
      }));
    } catch (error) {
      failures.push(crossing.percent);
      // Hand the claim back so the next run can retry right away.
      await finish(month, crossing.percent, lease, false, now).catch(() => {});
      console.error(JSON.stringify({
        level: 'error', correlationId, message: 'Seed budget alert could not be published; will retry',
        budgetMonth: month, thresholdPercent: crossing.percent,
        error: error instanceof Error ? error.message : String(error)
      }));
    }
  }

  if (failures.length > 0) throw new Error(`Budget alerts not published for thresholds: ${failures.join(', ')}`);
  return { month, published };
}
