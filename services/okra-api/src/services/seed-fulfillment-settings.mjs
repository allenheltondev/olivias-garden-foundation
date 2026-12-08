/**
 * Seed fulfillment settings (#455): the estimated cost of a mailed packet,
 * the optional monthly mailing budget, its alert thresholds and the optional
 * waitlist. Admins edit them in the admin app; nothing here needs a deploy.
 *
 * Storage: the seed requests table (DynamoDB), beside the requests it governs.
 *   config#seed-fulfillment             the current settings
 *   config#seed-fulfillment#v000001...  an immutable snapshot of every version
 * Neither item has `createdAt`, so request scans never read them as requests.
 *
 * Every change writes a new version with who made it, when and why, in the
 * same transaction that moves the current pointer (conditional on the version
 * the admin edited, so concurrent edits can't overwrite each other). Versions
 * are never rewritten: a packet's estimate is snapshotted onto the request
 * when it is marked done, and requests from before that snapshot use the
 * version that was in effect when they were done (settingsAt), so changing
 * the cost never rewrites past estimates.
 *
 * Money is integer cents (USD). The packet cost is an estimate, not an
 * accounting fact: actual postage depends on weight and machinability and is
 * recorded separately on the request when known.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { isValidTimeZone } from './zoned-time.mjs';

export const SETTINGS_KEY = 'config#seed-fulfillment';
const VERSION_PREFIX = 'config#seed-fulfillment#v';

/** Version 0: what applies until an admin saves settings. */
export const DEFAULT_SETTINGS = Object.freeze({
  version: 0,
  effectiveFrom: '1970-01-01T00:00:00.000Z',
  changedAt: null,
  changedByCognitoSub: null,
  changedByEmail: null,
  note: null,
  changedFields: [],
  // $0.89 a packet: $0.82 postage (a one-ounce letter) + $0.07 envelope,
  // both assumed. Check real postage and machinability separately.
  postageCents: 82,
  packagingCents: 7,
  monthlyBudgetCents: null,
  budgetTimeZone: 'America/Chicago',
  alertThresholdsPercent: Object.freeze([75, 90, 100]),
  waitlistEnabled: false
});

const EDITABLE_FIELDS = [
  'postageCents',
  'packagingCents',
  'monthlyBudgetCents',
  'budgetTimeZone',
  'alertThresholdsPercent',
  'waitlistEnabled'
];

const MAX_COMPONENT_CENTS = 10_000;
const MAX_BUDGET_CENTS = 100_000_000;
const MAX_THRESHOLDS = 10;
const MAX_THRESHOLD_PERCENT = 500;

export class SettingsConflictError extends Error {
  constructor(currentVersion) {
    super('The settings were changed by someone else — reload them and try again');
    this.currentVersion = currentVersion;
  }
}

let dynamo;
function getDynamo() {
  if (!dynamo) {
    dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true }
    });
  }
  return dynamo;
}

function getTableName() {
  const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  return tableName;
}

export function versionKey(version) {
  return `${VERSION_PREFIX}${String(version).padStart(6, '0')}`;
}

/** The estimated cost of one mailed packet under `settings`, in cents. */
export function costPerPacketCents(settings) {
  return settings.postageCents + settings.packagingCents;
}

/**
 * The shared cost calculation: what mailing `packets` packets is estimated to
 * cost under `settings`. Used by the fulfillment report, budget alerts, the
 * cost estimate endpoint (admin and MCP) and, later, sponsorship impact
 * estimates. Nothing else should multiply postage.
 */
export function estimateMailingCost(packets, settings) {
  const perPacket = costPerPacketCents(settings);
  return {
    basis: 'estimate',
    packets,
    costPerPacketCents: perPacket,
    postageCents: settings.postageCents,
    packagingCents: settings.packagingCents,
    totalCents: perPacket * packets,
    settingsVersion: settings.version,
    effectiveFrom: settings.effectiveFrom
  };
}

/** The version in effect at `instant`, from versions sorted in any order. */
export function settingsAt(versions, instant) {
  const at = new Date(instant).toISOString();
  let found = null;
  for (const version of versions) {
    if (version.effectiveFrom <= at && (!found || version.version > found.version)) found = version;
  }
  return found ?? DEFAULT_SETTINGS;
}

function fromItem(item) {
  if (!item) return { ...DEFAULT_SETTINGS, alertThresholdsPercent: [...DEFAULT_SETTINGS.alertThresholdsPercent] };
  return {
    version: Number(item.version),
    effectiveFrom: item.effectiveFrom,
    changedAt: item.changedAt ?? null,
    changedByCognitoSub: item.changedByCognitoSub ?? null,
    changedByEmail: item.changedByEmail ?? null,
    note: item.note ?? null,
    changedFields: Array.isArray(item.changedFields) ? item.changedFields : [],
    postageCents: Number(item.postageCents),
    packagingCents: Number(item.packagingCents),
    monthlyBudgetCents: item.monthlyBudgetCents === null || item.monthlyBudgetCents === undefined
      ? null
      : Number(item.monthlyBudgetCents),
    budgetTimeZone: item.budgetTimeZone,
    alertThresholdsPercent: (item.alertThresholdsPercent ?? []).map(Number),
    waitlistEnabled: item.waitlistEnabled === true
  };
}

function isIntegerIn(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

/**
 * Validates an admin's partial update (snake_case, as the admin API takes
 * it). Omitted fields keep their current value; `monthly_budget_cents: null`
 * unsets the budget. Returns { ok, value } or { ok: false, message }.
 */
export function parseSettingsPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' };
  }
  const known = new Set([
    'expected_version', 'note', 'postage_cents', 'packaging_cents', 'monthly_budget_cents',
    'budget_time_zone', 'alert_thresholds_percent', 'waitlist_enabled'
  ]);
  const unknown = Object.keys(body).filter((key) => !known.has(key));
  if (unknown.length > 0) return { ok: false, message: `Unknown field: ${unknown[0]}` };

  if (!Number.isSafeInteger(body.expected_version) || body.expected_version < 0) {
    return { ok: false, message: 'expected_version is required: the version you are editing (0 if never saved)' };
  }
  const patch = {};
  for (const [field, key] of [['postage_cents', 'postageCents'], ['packaging_cents', 'packagingCents']]) {
    if (body[field] === undefined) continue;
    if (!isIntegerIn(body[field], 0, MAX_COMPONENT_CENTS)) {
      return { ok: false, message: `${field} must be a whole number of cents from 0 to ${MAX_COMPONENT_CENTS}` };
    }
    patch[key] = body[field];
  }
  if (body.monthly_budget_cents !== undefined) {
    if (body.monthly_budget_cents !== null && !isIntegerIn(body.monthly_budget_cents, 0, MAX_BUDGET_CENTS)) {
      return { ok: false, message: `monthly_budget_cents must be null (no budget) or a whole number of cents from 0 to ${MAX_BUDGET_CENTS}` };
    }
    patch.monthlyBudgetCents = body.monthly_budget_cents;
  }
  if (body.budget_time_zone !== undefined) {
    if (!isValidTimeZone(body.budget_time_zone)) {
      return { ok: false, message: 'budget_time_zone must be an IANA time zone, like America/Chicago' };
    }
    patch.budgetTimeZone = body.budget_time_zone;
  }
  if (body.alert_thresholds_percent !== undefined) {
    const list = body.alert_thresholds_percent;
    if (!Array.isArray(list) || list.length > MAX_THRESHOLDS ||
        !list.every((value) => isIntegerIn(value, 1, MAX_THRESHOLD_PERCENT)) ||
        new Set(list).size !== list.length) {
      return { ok: false, message: `alert_thresholds_percent must be up to ${MAX_THRESHOLDS} different whole percentages from 1 to ${MAX_THRESHOLD_PERCENT}` };
    }
    patch.alertThresholdsPercent = [...list].sort((a, b) => a - b);
  }
  if (body.waitlist_enabled !== undefined) {
    if (typeof body.waitlist_enabled !== 'boolean') {
      return { ok: false, message: 'waitlist_enabled must be true or false' };
    }
    patch.waitlistEnabled = body.waitlist_enabled;
  }
  let note = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string' || body.note.length > 500) {
      return { ok: false, message: 'note must be a string of at most 500 characters' };
    }
    note = body.note.trim() || null;
  }
  return { ok: true, value: { expectedVersion: body.expected_version, patch, note } };
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The fields `patch` would change on `current`. */
export function changedFields(current, patch) {
  return EDITABLE_FIELDS.filter((field) => field in patch && !sameValue(current[field], patch[field]));
}

export async function getCurrentSettings() {
  const result = await getDynamo().send(new GetCommand({
    TableName: getTableName(),
    Key: { requestId: SETTINGS_KEY },
    ConsistentRead: true
  }));
  return fromItem(result.Item);
}

/** Every saved version, oldest first, with version 0 (the defaults) at the start. */
export async function getSettingsHistory(current) {
  const latest = current ?? await getCurrentSettings();
  const versions = [];
  const keys = [];
  for (let version = 1; version <= latest.version; version += 1) keys.push(versionKey(version));
  for (let i = 0; i < keys.length; i += 25) {
    const chunk = await Promise.all(keys.slice(i, i + 25).map((requestId) =>
      getDynamo().send(new GetCommand({ TableName: getTableName(), Key: { requestId } }))));
    for (const result of chunk) if (result.Item) versions.push(fromItem(result.Item));
  }
  return [fromItem(null), ...versions.sort((a, b) => a.version - b.version)];
}

/**
 * Saves a new version. Idempotent for retries: if nothing would change, it
 * returns the current settings without writing, so resending a save that
 * already landed is not a conflict. Otherwise the write is conditional on
 * `expectedVersion` still being current.
 *
 * @returns {{ changed: boolean, settings: object }}
 */
export async function updateSettings({ expectedVersion, patch, note }, { cognitoSub, email }, now = new Date()) {
  const current = await getCurrentSettings();
  const fields = changedFields(current, patch);
  if (fields.length === 0) return { changed: false, settings: current };
  if (current.version !== expectedVersion) throw new SettingsConflictError(current.version);

  const changedAt = now.toISOString();
  const next = {
    ...current,
    ...patch,
    version: current.version + 1,
    effectiveFrom: changedAt,
    changedAt,
    changedByCognitoSub: cognitoSub ?? null,
    changedByEmail: email || null,
    note,
    changedFields: fields
  };
  const item = {
    entityType: 'seed_fulfillment_settings',
    version: next.version,
    effectiveFrom: next.effectiveFrom,
    changedAt,
    changedByCognitoSub: next.changedByCognitoSub,
    changedByEmail: next.changedByEmail,
    note,
    changedFields: fields,
    postageCents: next.postageCents,
    packagingCents: next.packagingCents,
    monthlyBudgetCents: next.monthlyBudgetCents,
    budgetTimeZone: next.budgetTimeZone,
    alertThresholdsPercent: next.alertThresholdsPercent,
    waitlistEnabled: next.waitlistEnabled
  };

  try {
    await getDynamo().send(new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: getTableName(),
            Item: { requestId: SETTINGS_KEY, ...item },
            ConditionExpression: current.version === 0
              ? 'attribute_not_exists(requestId)'
              : '#version = :expected',
            ...(current.version === 0
              ? {}
              : { ExpressionAttributeNames: { '#version': 'version' }, ExpressionAttributeValues: { ':expected': current.version } })
          }
        },
        {
          Put: {
            TableName: getTableName(),
            Item: { requestId: versionKey(next.version), ...item },
            ConditionExpression: 'attribute_not_exists(requestId)'
          }
        }
      ]
    }));
  } catch (error) {
    if (error?.name === 'TransactionCanceledException' || error?.name === 'ConditionalCheckFailedException') {
      throw new SettingsConflictError(current.version);
    }
    throw error;
  }

  console.info(JSON.stringify({
    level: 'info',
    message: 'Seed fulfillment settings changed',
    audit: true,
    version: next.version,
    changedFields: fields,
    changedByCognitoSub: next.changedByCognitoSub,
    previous: Object.fromEntries(fields.map((field) => [field, current[field]])),
    next: Object.fromEntries(fields.map((field) => [field, next[field]]))
  }));

  return { changed: true, settings: fromItem(item) };
}

/** The settings as the admin API returns them, with the derived packet cost. */
export function presentSettings(settings) {
  return { ...settings, costPerPacketCents: costPerPacketCents(settings), costBasis: 'estimate' };
}
