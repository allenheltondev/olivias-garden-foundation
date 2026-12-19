import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  SeedRequestTransitionError,
  isConditionFailure,
  listSeedRequests,
  markSeedRequestHandled,
  MAIL_STATUS_PAGE,
  mailStatusKey,
  scanAll,
  toQueueItem,
} from './seed-request-admin.mjs';
import { DEFAULT_TIERS, readiness } from './seed-mailing.mjs';
import { MARKETING_MAIL_MIN_PIECES, isDomesticMail, mailingListCsv, mailingRow } from './mailing-list.mjs';

/**
 * Bulk mail batches: sending open mailed seed requests in partial batches.
 *
 *   preparing ──close──▶ closing ──▶ ready ──send──▶ sending ──▶ sent
 *   preparing / closing / ready ──cancel──▶ cancelled
 *
 * While `preparing`, the operator records how many seed packets and stuffed
 * envelopes are done (set or add). Closing sets aside the oldest open mailed
 * requests, as many as there are envelopes (or packets, or a given count),
 * and freezes that list so its addresses can be exported for labels. Nothing
 * is marked done until the operator says the batch was sent: then each
 * request in it goes open → handled through markSeedRequestHandled, the same
 * path as marking one done, so packet counts, costs and map pins all apply.
 *
 * Storage: batches live in the seed requests table under `bulkmail#<id>`
 * keys, like the counters and settings. They have no `createdAt`, so every
 * scan for requests (which filters on it) passes them over.
 *
 * Membership is durable on the batch (`requestIds`) and mirrored on each
 * request (`bulkMailBatchId`). A request joins in one transaction that writes
 * both: the request must be open and in no batch, and the batch must still be
 * `closing` with room under its target. So the list and the tags always
 * agree, two batches (or two closers of one batch) can never take the same
 * request or overfill, and once a batch leaves `closing` (ready or
 * cancelled) nothing more can join it. Stale scans only cost a skipped
 * candidate. The tag stays on a request once it is sent, as a record;
 * reopening a request removes it (seed-request-admin.mjs, reopenSeedRequest),
 * and marking one sent checks it is still in the batch.
 *
 * Closing, sending and cancelling stop at a time budget (`deadline`),
 * returning `complete: false`. All are safe to call again: a retry continues
 * where the last call stopped.
 */

export const BULK_MAIL_BATCH_STATUSES = ['preparing', 'closing', 'ready', 'sending', 'sent', 'cancelled'];
export const MAX_BULK_MAIL_BATCH_SIZE = 5000;
export const MAIL_PAGE_SIZE = MAIL_STATUS_PAGE;
export const MAX_BULK_MAIL_COUNT = 100_000;
const KEY_PREFIX = 'bulkmail#';

const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

function tableName() {
  const name = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!name) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  return name;
}

function log(level, message, extra = {}) {
  const line = JSON.stringify({ level, message, ...extra });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
}

const keyOf = (batchId) => `${KEY_PREFIX}${batchId}`;

function fail(code, message) {
  return new SeedRequestTransitionError(code, message);
}

function toBatch(item) {
  const requestIds = Array.isArray(item.requestIds) ? item.requestIds : [];
  return {
    id: item.batchId,
    authorization: item.authorization ?? null,
    mailing: item.mailing ?? null,
    heldBack: item.heldBack ?? 0,
    results: {
      mailed: (item.sentCount ?? 0) - (item.dropped ?? 0),
      corrected: item.corrected ?? 0,
      dropped: item.dropped ?? 0,
      returned: item.returned ?? 0,
    },
    label: item.label ?? null,
    notes: item.notes ?? null,
    status: item.batchStatus,
    packetsPrepared: item.packetsPrepared ?? 0,
    envelopesPrepared: item.envelopesPrepared ?? 0,
    // Set when closing starts: how many requests to set aside.
    includedTiers: item.includedTiers ?? null,
    targetCount: item.targetCount ?? null,
    requestCount: requestIds.length,
    requestIds,
    // Fewer open mailed requests than targetCount when it closed.
    shortfall: item.shortfall ?? null,
    sentCount: item.sentCount ?? null,
    skippedCount: item.skippedCount ?? null,
    openedAt: item.openedAt ?? null,
    updatedAt: item.updatedAt ?? null,
    readyAt: item.readyAt ?? null,
    sentAt: item.sentAt ?? null,
    cancelledAt: item.cancelledAt ?? null,
    cancelReason: item.cancelReason ?? null,
    // Cancelled batches: how many of its requests are still to be released.
    releaseRemaining: item.batchStatus === 'cancelled' ? Math.max(0, requestIds.length - (item.releaseCursor ?? 0)) : null,
    version: item.batchVersion ?? 0,
  };
}

async function getBatchItem(batchId) {
  const out = await dynamo.send(new GetCommand({ TableName: tableName(), Key: { requestId: keyOf(batchId) }, ConsistentRead: true }));
  return out.Item?.entityType === 'bulk_mail_batch' ? out.Item : null;
}

async function requireBatchItem(batchId) {
  const item = await getBatchItem(batchId);
  if (!item) throw fail('NOT_FOUND', 'Bulk mail batch not found');
  return item;
}

/**
 * Update a batch only while it is in one of `from` (and, with
 * `expectVersion`, unchanged since that version). Returns the new item, or
 * null when it changed under us.
 */
async function updateBatch(batchId, from, { set = [], add = [], names = {}, values = {} }, now, { expectVersion } = {}) {
  const statusValues = Object.fromEntries(from.map((s, i) => [`:s${i}`, s]));
  const versioned = expectVersion !== undefined;
  try {
    const out = await dynamo.send(new UpdateCommand({
      TableName: tableName(),
      Key: { requestId: keyOf(batchId) },
      UpdateExpression: `SET ${[...set, '#updatedAt = :updatedAt'].join(', ')} ADD ${[...add, '#batchVersion :one'].join(', ')}`,
      ConditionExpression: `#batchStatus IN (${Object.keys(statusValues).join(', ')})${versioned ? ' AND #batchVersion = :expectVersion' : ''}`,
      ExpressionAttributeNames: { '#batchStatus': 'batchStatus', '#updatedAt': 'updatedAt', '#batchVersion': 'batchVersion', ...names },
      ExpressionAttributeValues: { ...statusValues, ':updatedAt': now, ':one': 1, ...(versioned ? { ':expectVersion': expectVersion } : {}), ...values },
      ReturnValues: 'ALL_NEW',
    }));
    return out.Attributes;
  } catch (err) {
    if (isConditionFailure(err)) return null;
    throw err;
  }
}

function invalidState(item, action) {
  return fail('INVALID_STATE', `This batch is ${item.batchStatus}; it can't be ${action}`);
}

/** All batches, newest first; only those in `status` when given. */
export async function listBulkMailBatches(status) {
  const items = await scanAll({
    TableName: tableName(),
    ConsistentRead: true,
    FilterExpression: status
      ? 'begins_with(requestId, :prefix) AND #batchStatus = :status'
      : 'begins_with(requestId, :prefix)',
    ...(status ? { ExpressionAttributeNames: { '#batchStatus': 'batchStatus' } } : {}),
    ExpressionAttributeValues: { ':prefix': KEY_PREFIX, ...(status ? { ':status': status } : {}) },
  });
  return items
    .filter((item) => item.entityType === 'bulk_mail_batch')
    .map(toBatch)
    .sort((a, b) => String(b.openedAt).localeCompare(String(a.openedAt)));
}

/**
 * Start a batch. Pass `batchId` to make a retry safe: creating one that
 * exists returns it unchanged (`created: false`).
 */
export async function createBulkMailBatch({ batchId, label, notes, packetsPrepared, envelopesPrepared }, cognitoSub) {
  const id = batchId ?? randomUUID();
  const now = new Date().toISOString();
  try {
    const out = await dynamo.send(new UpdateCommand({
      TableName: tableName(),
      Key: { requestId: keyOf(id) },
      UpdateExpression: 'SET #entityType = :entityType, #batchId = :batchId, #batchStatus = :preparing, #label = :label, '
        + '#notes = :notes, #packets = :packets, #envelopes = :envelopes, #openedAt = :now, #openedBy = :sub, '
        + '#updatedAt = :now, #batchVersion = :one',
      ConditionExpression: 'attribute_not_exists(requestId)',
      ExpressionAttributeNames: {
        '#entityType': 'entityType', '#batchId': 'batchId', '#batchStatus': 'batchStatus', '#label': 'label',
        '#notes': 'notes', '#packets': 'packetsPrepared', '#envelopes': 'envelopesPrepared', '#openedAt': 'openedAt',
        '#openedBy': 'openedByCognitoSub', '#updatedAt': 'updatedAt', '#batchVersion': 'batchVersion',
      },
      ExpressionAttributeValues: {
        ':entityType': 'bulk_mail_batch', ':batchId': id, ':preparing': 'preparing', ':label': label ?? null,
        ':notes': notes ?? null, ':packets': packetsPrepared ?? 0, ':envelopes': envelopesPrepared ?? 0,
        ':now': now, ':sub': cognitoSub, ':one': 1,
      },
      ReturnValues: 'ALL_NEW',
    }));
    log('info', 'Bulk mail batch opened', { batchId: id, openedByCognitoSub: cognitoSub });
    return { created: true, batch: toBatch(out.Attributes) };
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    const existing = await getBatchItem(id);
    if (!existing) throw fail('INVALID_STATE', 'That batch id is taken by another record');
    return { created: false, batch: toBatch(existing) };
  }
}

/**
 * Record progress on a preparing batch: set a count (idempotent) or add to
 * it. Counts never go below zero.
 */
export async function updateBulkMailBatch(batchId, { packetsPrepared, envelopesPrepared, addPackets, addEnvelopes, label, notes }) {
  const current = await requireBatchItem(batchId);
  if (current.batchStatus !== 'preparing') throw invalidState(current, 'updated: only a preparing batch takes new counts');

  const packets = packetsPrepared ?? (current.packetsPrepared ?? 0) + (addPackets ?? 0);
  const envelopes = envelopesPrepared ?? (current.envelopesPrepared ?? 0) + (addEnvelopes ?? 0);
  if (packets < 0 || envelopes < 0) throw fail('INVALID_COUNT', 'Counts can not go below zero');
  if (packets > MAX_BULK_MAIL_COUNT || envelopes > MAX_BULK_MAIL_COUNT) {
    throw fail('INVALID_COUNT', `Counts can be at most ${MAX_BULK_MAIL_COUNT}`);
  }

  const set = [];
  const add = [];
  const names = {};
  const values = {};
  // DynamoDB rejects expression names or values the expressions don't use,
  // so each is registered only alongside the clause that uses it.
  const field = (token, attr, value, delta) => {
    if (value !== undefined) {
      names[token] = attr;
      set.push(`${token} = :${attr}`);
      values[`:${attr}`] = value;
    } else if (delta) {
      // ADD is atomic, so two "add 50"s both land.
      names[token] = attr;
      add.push(`${token} :${attr}`);
      values[`:${attr}`] = delta;
    }
  };
  field('#packets', 'packetsPrepared', packetsPrepared, addPackets);
  field('#envelopes', 'envelopesPrepared', envelopesPrepared, addEnvelopes);
  if (label !== undefined) { set.push('#label = :label'); names['#label'] = 'label'; values[':label'] = label; }
  if (notes !== undefined) { set.push('#notes = :notes'); names['#notes'] = 'notes'; values[':notes'] = notes; }

  // Adding must not take a count below zero, whatever landed meanwhile.
  const guards = [];
  if (packetsPrepared === undefined && addPackets < 0) guards.push(['#packets', -addPackets]);
  if (envelopesPrepared === undefined && addEnvelopes < 0) guards.push(['#envelopes', -addEnvelopes]);

  const now = new Date().toISOString();
  const statusValues = { ':s0': 'preparing' };
  const guardClause = guards.map(([token], i) => ` AND ${token} >= :min${i}`).join('');
  guards.forEach(([, min], i) => { values[`:min${i}`] = min; });
  try {
    const out = await dynamo.send(new UpdateCommand({
      TableName: tableName(),
      Key: { requestId: keyOf(batchId) },
      UpdateExpression: `SET ${[...set, '#updatedAt = :updatedAt'].join(', ')} ADD ${[...add, '#batchVersion :one'].join(', ')}`,
      ConditionExpression: `#batchStatus IN (:s0)${guardClause}`,
      ExpressionAttributeNames: { '#batchStatus': 'batchStatus', '#updatedAt': 'updatedAt', '#batchVersion': 'batchVersion', ...names },
      ExpressionAttributeValues: { ...statusValues, ':updatedAt': now, ':one': 1, ...values },
      ReturnValues: 'ALL_NEW',
    }));
    return { batch: toBatch(out.Attributes) };
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    const latest = await requireBatchItem(batchId);
    if (latest.batchStatus !== 'preparing') throw invalidState(latest, 'updated: only a preparing batch takes new counts');
    throw fail('INVALID_COUNT', 'Counts can not go below zero');
  }
}

// BatchGet is unordered and may return a partial page even on success.
// Never treat throttled keys as departures or advance past them.
async function readKeys(ids, projection = {}) {
  const table = tableName();
  const found = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    let keys = ids.slice(i, i + 100).map((requestId) => ({ requestId }));
    for (let attempt = 0; keys.length; attempt++) {
      if (attempt >= 5) throw fail('INVALID_STATE', 'Mail page temporarily unavailable. Retry this page.');
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
      const result = await dynamo.send(new BatchGetCommand({
        RequestItems: { [table]: { Keys: keys, ConsistentRead: true, ...projection } },
      }));
      for (const row of result.Responses?.[table] ?? []) found.set(row.requestId, row);
      keys = result.UnprocessedKeys?.[table]?.Keys ?? [];
    }
  }
  return found;
}

async function readMembers(batchId, ids) {
  const found = await readKeys(ids);
  return ids.map((id) => found.get(id)).filter((row) => row?.bulkMailBatchId === batchId).map(toQueueItem);
}

// Older closed batches have no slot records. Cache only a compact baseline
// of statuses, never addresses. Transactional slot changes always override it.
async function legacyBaseline(item) {
  const key = { requestId: 'mail-baseline#' + item.batchId };
  const saved = await dynamo.send(new GetCommand({ TableName: tableName(), Key: key, ConsistentRead: true }));
  if (saved.Item?.states?.length === item.requestIds.length) return saved.Item.states;
  const states = saved.Item?.states ?? [];
  const deadline = Date.now() + 3000;
  for (let i = states.length; i < item.requestIds.length; i += MAIL_PAGE_SIZE) {
    const ids = item.requestIds.slice(i, i + MAIL_PAGE_SIZE);
    const rows = await readKeys(ids, { ProjectionExpression: 'requestId, bulkMailBatchId, requestStatus' });
    for (const id of ids) {
      const row = rows.get(id);
      states.push(row?.bulkMailBatchId === item.batchId ? row.requestStatus ?? 'open' : 'leftBatch');
    }
    if (Date.now() >= deadline) break;
  }
  if (item.batchStatus !== 'closing') {
    await dynamo.send(new UpdateCommand({
      TableName: tableName(), Key: key, UpdateExpression: 'SET #states = :states',
      ExpressionAttributeNames: { '#states': 'states' }, ExpressionAttributeValues: { ':states': states },
    }));
  }
  if (states.length < item.requestIds.length) throw fail('INVALID_STATE', 'Indexing this older mailing. Retry to continue.');
  return states;
}

async function membership(item) {
  const ids = item.requestIds ?? [];
  const baseline = ids.length && !item.indexedMail ? await legacyBaseline(item) : [];
  const pageKeys = [];
  for (let i = 0; i < ids.length; i += MAIL_PAGE_SIZE) pageKeys.push(mailStatusKey(item.batchId, i));
  const pages = await readKeys(pageKeys);
  const counts = { open: 0, handled: 0, cancelled: 0, waitlisted: 0, leftBatch: 0 };
  const pending = [];
  const states = ids.map((id, slot) => {
    const status = item.batchStatus === 'cancelled' && slot < (item.releaseCursor ?? 0)
      ? 'leftBatch' : pages.get(mailStatusKey(item.batchId, slot))?.['s' + slot] ?? baseline[slot] ?? 'open';
    counts[status]++;
    if (status === 'open') pending.push(id);
    return status;
  });
  return { counts, pending, states };
}

function oldestFirst(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id));
}

const RESERVE_ATTEMPTS = 3;
const CONDITION_CODES = new Set(['ConditionalCheckFailed', 'None']);

/**
 * Whether a failed reservation was decided by its conditions (the request or
 * batch can't take it) rather than cancelled for a reason worth retrying:
 * a conflicting transaction on the same items, throttling, a service error.
 */
export function isConditionOnlyCancel(err) {
  if (err?.name === 'ConditionalCheckFailedException') return true;
  if (err?.name !== 'TransactionCanceledException') return false;
  const reasons = err.CancellationReasons ?? [];
  // Without reasons (older SDKs, test doubles) DynamoDB's message is all we have.
  if (reasons.length === 0) return !/TransactionConflict|Throttl|ProvisionedThroughput|InternalServer/i.test(err.message ?? '');
  return reasons.every((reason) => CONDITION_CODES.has(reason?.Code ?? 'None'));
}

/**
 * Reserve up to 90 open requests together: tag them and append their IDs to
 * the batch's list in one transaction. Returns 'reserved'; 'ineligible' when
 * its conditions failed (the request is no longer open or is in a batch, or
 * the batch is full or no longer closing: the caller re-reads the batch to
 * tell which); or 'busy' when it was cancelled for a transient reason, after
 * a few retries.
 */
async function reserveRequests(ids, batchId, target, now, hold, members, snapshots) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await sendReservation(ids, batchId, target, now, hold, members, snapshots);
      return 'reserved';
    } catch (err) {
      if (isConditionOnlyCancel(err)) return 'ineligible';
      const transient = ['TransactionCanceledException', 'TransactionConflictException', 'ThrottlingException',
        'ProvisionedThroughputExceededException', 'RequestLimitExceeded', 'InternalServerError'].includes(err?.name);
      if (!transient) throw err;
      if (attempt >= RESERVE_ATTEMPTS) {
        log('warn', 'Bulk mail reservation kept being cancelled', { batchId, candidateCount: ids.length, error: err.name });
        return 'busy';
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

async function sendReservation(ids, batchId, target, now, hold, members, snapshots) {
  await dynamo.send(new TransactWriteCommand({
    TransactItems: [
      ...ids.map((requestId, index) => ({
        Update: {
          TableName: tableName(),
          Key: { requestId },
          UpdateExpression: 'SET #batch = :batchId, #assignedAt = :now, bulkMailSlot = :slot',
          ConditionExpression: 'attribute_exists(createdAt) AND (attribute_not_exists(#status) OR #status = :openStatus) '
            + 'AND attribute_not_exists(#batch) AND shippingAddress = :address '
            + (snapshots.get(requestId).addressCheck ? 'AND addressCheck = :check' : 'AND (attribute_not_exists(addressCheck) OR addressCheck = :check)')
            + (hold ? ' AND (addressQuality.#code = :verified OR (attribute_not_exists(addressQuality) '
              + 'AND (attribute_not_exists(addressCheck.#code) OR addressCheck.#code = :verified)))' : ''),
          ExpressionAttributeNames: { '#batch': 'bulkMailBatchId', '#assignedAt': 'bulkMailAssignedAt', '#status': 'requestStatus',
            ...(hold ? { '#code': 'status' } : {}) },
          ExpressionAttributeValues: { ':batchId': batchId, ':now': now, ':openStatus': 'open', ':slot': members + index,
            ':address': snapshots.get(requestId).shippingAddress, ':check': snapshots.get(requestId).addressCheck ?? null,
            ...(hold ? { ':verified': 'verified' } : {}) },
        },
      })),
      {
        Update: {
          TableName: tableName(),
          Key: { requestId: keyOf(batchId) },
          UpdateExpression: 'SET #requestIds = list_append(#requestIds, :ids), #updatedAt = :now ADD #batchVersion :one',
          // Append-only while closing. A concurrent append invalidates our
          // filtered candidate list and capacity calculation together.
          ConditionExpression: '#batchStatus = :closingStatus AND size(#requestIds) = :members AND #target = :target',
          ExpressionAttributeNames: {
            '#requestIds': 'requestIds', '#updatedAt': 'updatedAt', '#batchVersion': 'batchVersion', '#batchStatus': 'batchStatus', '#target': 'targetCount',
          },
          ExpressionAttributeValues: {
            ':ids': ids, ':members': members, ':now': now, ':one': 1, ':closingStatus': 'closing', ':target': target,
          },
        },
      },
    ],
  }));
}

/** Release a request from the batch, if it is still in it and not already sent (that tag is a record). */
async function untagRequest(requestId, batchId) {
  try {
    await dynamo.send(new UpdateCommand({
      TableName: tableName(),
      Key: { requestId },
      UpdateExpression: 'REMOVE #batch, #assignedAt, bulkMailSlot',
      ConditionExpression: '#batch = :untagBatchId AND (attribute_not_exists(#status) OR #status <> :handledStatus)',
      ExpressionAttributeNames: { '#batch': 'bulkMailBatchId', '#assignedAt': 'bulkMailAssignedAt', '#status': 'requestStatus' },
      ExpressionAttributeValues: { ':untagBatchId': batchId, ':handledStatus': 'handled' },
    }));
    return true;
  } catch (err) {
    if (isConditionFailure(err)) return false;
    throw err;
  }
}

/** How many requests a close sets aside when no count is given: envelopes stuffed, else packets prepared. */
export function defaultCloseCount(item) {
  const envelopes = item.envelopesPrepared ?? 0;
  return envelopes > 0 ? envelopes : (item.packetsPrepared ?? 0);
}

/**
 * Close a batch: set aside the oldest eligible mail requests, `count` of them
 * (default: envelopes, else packets), and freeze the list. Stops at
 * `deadline` with `complete: false`; call again to carry on. Closing a batch
 * that is already ready (or later) returns it as it is.
 *
 * The first close sets the tiers. International selection prevents nonprofit induction.
 */
export async function closeBulkMailBatch(batchId, { count, tiers = DEFAULT_TIERS, hold = false } = {}, { deadline = Date.now() + 6000 } = {}) {
  let item = await requireBatchItem(batchId);
  if (['ready', 'sending', 'sent'].includes(item.batchStatus)) {
    return { complete: true, alreadyClosed: true, batch: toBatch(item) };
  }
  if (item.batchStatus === 'cancelled') throw invalidState(item, 'closed');

  if (item.batchStatus === 'preparing') {
    const target = count ?? defaultCloseCount(item);
    if (!target || target < 1) {
      throw fail('NOTHING_TO_CLOSE', 'Record how many packets or envelopes are ready, or give a count, before closing the batch');
    }
    if (target > MAX_BULK_MAIL_BATCH_SIZE) {
      throw fail('TOO_MANY', `A batch can hold at most ${MAX_BULK_MAIL_BATCH_SIZE} requests`);
    }
    const now = new Date().toISOString();
    const updated = await updateBatch(batchId, ['preparing'], {
      set: ['includedTiers = :tiers', 'indexedMail = :indexed', 'holdFlagged = :hold', '#batchStatus = :closing', '#targetCount = :target', '#closingAt = :now', '#requestIds = :empty'],
      names: { '#targetCount': 'targetCount', '#closingAt': 'closingStartedAt', '#requestIds': 'requestIds' },
      values: { ':tiers': tiers, ':indexed': true, ':hold': hold, ':closing': 'closing', ':target': target, ':now': now, ':empty': [] },
    }, now);
    item = updated ?? await requireBatchItem(batchId);
    if (item.batchStatus !== 'closing') return closeBulkMailBatch(batchId, { count, tiers, hold }, { deadline });
  }

  const target = item.targetCount;
  // Keep a bounded work list off the hot batch item across time budgets.
  // This is only a hint: every tag and the append are conditional. Refresh
  // from the queue if stale candidates exhaust the saved list.
  const large = target > 100;
  const key = 'mail-plan#' + batchId;
  const plan = large ? (await dynamo.send(new GetCommand({
    TableName: tableName(), Key: { requestId: key }, ConsistentRead: true,
  }))).Item : null;
  let passedOver = plan?.passedOver;
  let members = item.requestIds.length;
  const selected = item.includedTiers ?? DEFAULT_TIERS;
  let candidates = plan?.ids;
  let snapshots = new Map();
  let scanned = false;
  const now = new Date().toISOString();
  while (members < target && item.batchStatus === 'closing') {
    const listed = new Set(item.requestIds);
    if (!candidates) {
      const open = await listSeedRequests('open');
      scanned = true;
      const eligible = open.filter((r) => selected.includes(r.batchTier) && !r.duplicateOf && !r.bulkMailBatchId && !listed.has(r.id)).sort(oldestFirst);
      snapshots = new Map(eligible.map((row) => [row.id, row]));
      passedOver = {
        outsideUs: selected.includes('international') ? 0 : open.filter((r) => r.fulfillmentMethod === 'mail' && !r.bulkMailBatchId && !isDomesticMail(r)).length,
      };
      if (item.holdFlagged) passedOver.heldBack = eligible.filter(flagged).length;
      candidates = eligible.filter((r) => !item.holdFlagged || !flagged(r)).map((r) => r.id);
    }
    candidates = candidates.filter((id) => !listed.has(id));
    let width = large ? 90 : 1;
    while (candidates.length && members < target) {
      if (Date.now() >= deadline) {
        if (large && scanned) {
          await dynamo.send(new UpdateCommand({
            TableName: tableName(), Key: { requestId: key },
            UpdateExpression: 'SET #ids = :ids, passedOver = :passed, expiresAt = :expires',
            ExpressionAttributeNames: { '#ids': 'ids' },
            ExpressionAttributeValues: { ':ids': candidates.slice(0, MAX_BULK_MAIL_BATCH_SIZE),
              ':passed': passedOver, ':expires': Math.floor(Date.now() / 1000) + 86400 },
          }));
        }
        return { complete: false, assigned: members, target, passedOver, batch: toBatch(item) };
      }
      const ids = candidates.slice(0, Math.min(width, target - members));
      if (!scanned) {
        snapshots = await readKeys(ids);
        const stale = new Set(ids.filter((id) => !snapshots.has(id) || !selected.includes(toQueueItem(snapshots.get(id)).batchTier)));
        if (stale.size) {
          candidates = candidates.filter((id) => !stale.has(id));
          continue;
        }
      }
      const outcome = await reserveRequests(ids, batchId, target, now, item.holdFlagged, members, snapshots);
      if (outcome === 'reserved') {
        members += ids.length;
        candidates.splice(0, ids.length);
        width = large ? 90 : 1;
        continue;
      }
      if (outcome === 'busy') {
        return { complete: false, assigned: members, target, passedOver, batch: toBatch(item), retryable: true };
      }
      item = await requireBatchItem(batchId);
      if (item.batchStatus !== 'closing') break;
      if (members !== item.requestIds.length) {
        members = item.requestIds.length;
        const taken = new Set(item.requestIds);
        candidates = candidates.filter((id) => !taken.has(id));
      } else if (ids.length > 1) {
        // Isolate the moved request without discarding eligible neighbors.
        width = Math.floor(ids.length / 2);
      } else {
        candidates.shift();
        width = large ? 90 : 1;
      }
    }
    if (scanned) break;
    candidates = null;
  }
  passedOver ??= { outsideUs: 0 };

  // Freeze the list, at the version we read so no join is missed in the shortfall.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    item = await requireBatchItem(batchId);
    if (item.batchStatus === 'cancelled') throw invalidState(item, 'closed');
    if (item.batchStatus !== 'closing') return { complete: true, alreadyClosed: true, batch: toBatch(item) };
    const ids = item.requestIds ?? [];
    const readyAt = new Date().toISOString();
    const authorization = await setting('authorization');
    const shortfall = Math.max(0, target - ids.length);
    const updated = await updateBatch(batchId, ['closing'], {
      set: ['#authorization = :authorization', 'heldBack = :held', '#batchStatus = :ready', '#readyAt = :readyAt', '#shortfall = :shortfall'],
      names: { '#authorization': 'authorization', '#readyAt': 'readyAt', '#shortfall': 'shortfall' },
      values: { ':authorization': authorization, ':held': passedOver.heldBack ?? 0, ':ready': 'ready', ':readyAt': readyAt, ':shortfall': shortfall },
    }, readyAt, { expectVersion: item.batchVersion });
    if (updated) {
      log('info', 'Bulk mail batch ready', { batchId, requestCount: ids.length, target, shortfall, outsideUs: passedOver.outsideUs });
      return { complete: true, alreadyClosed: false, passedOver, batch: toBatch(updated) };
    }
  }
  // Another closer kept adding: report progress; calling again finishes it.
  return { complete: false, assigned: (item.requestIds ?? []).length, target, passedOver, batch: toBatch(item) };
}

/** A batch, with the requests set aside for it (oldest first) and how many are in each status. */
export async function getBulkMailBatch(batchId, { offset = 0, pending = false } = {}) {
  const item = await requireBatchItem(batchId);
  const batch = toBatch(item);
  const index = await membership(item);
  const ids = pending ? index.pending : batch.requestIds;
  const slots = ids.slice(offset, offset + MAIL_PAGE_SIZE);
  const requests = await readMembers(batchId, slots);
  const end = offset + slots.length;
  return { batch, counts: index.counts, requests, nextOffset: end < ids.length ? end : null, slots };
}

/**
 * The mailing list for a closed batch, oldest request first, in the format a
 * nonprofit mail shop imports (mailing-list.mjs): rows, CSV, a file name and
 * notes for the shop. Requests cancelled or reopened since it closed, and any
 * unselected international address, are left out and listed in `excluded`; rows the
 * shop may need to fix are listed in `issues`.
 */
export async function bulkMailBatchAddresses(batchId, offset = 0, expectedRevision) {
  const item = await requireBatchItem(batchId);
  const batch = toBatch(item);
  if (!['ready', 'sending', 'sent'].includes(batch.status)) {
    throw fail('INVALID_STATE', `This batch is ${batch.status}; close it before exporting its addresses`);
  }
  if (batch.status === 'ready') batch.authorization = await setting('authorization');
  const index = await membership(item);
  const revision = createHash('sha256').update(JSON.stringify([batch.id, batch.version, index.states])).digest('hex');
  if ((offset > 0 || expectedRevision) && expectedRevision !== revision) {
    throw fail('INVALID_STATE', 'Export changed or revision missing. Discard earlier pages and restart at offset zero.');
  }
  const slots = batch.requestIds.slice(offset, offset + MAIL_PAGE_SIZE);
  const requests = await readMembers(batchId, slots);
  const present = new Set(requests.map((r) => r.id));
  const excluded = slots.filter((id) => !present.has(id)).map((id) => ({ id, reason: 'left the batch (reopened)' }));
  const rows = [];
  const total = index.counts.open + index.counts.handled;
  const issues = [];
  for (const r of requests) {
    if (!['open', 'handled'].includes(r.requestStatus)) {
      excluded.push({ id: r.id, name: r.name, reason: `request is ${r.requestStatus}` });
      continue;
    }
    if (!isDomesticMail(r) && !item.includedTiers?.includes('international')) {
      excluded.push({ id: r.id, name: r.name, reason: 'not a US address: nonprofit bulk mail is domestic only; mail it on its own' });
      continue;
    }
    const { row, issues: rowIssues } = mailingRow(r, offset + slots.indexOf(r.id) + 1);
    if (flagged(r) && r.addressQuality) rowIssues.push('address audit: ' + r.addressQuality.status);
    if (!r.addressQuality && r.addressCheck?.status === 'uncertain') rowIssues.push('address check: uncertain');
    rows.push(row);
    if (rowIssues.length > 0) issues.push({ recordId: r.id, name: row.fullName, sequence: row.sequence, issues: rowIssues });
  }
  // Recheck the current page and batch after reading the addresses.
  // A change on an earlier page invalidates the continuation too.
  const latest = await requireBatchItem(batchId);
  if (latest.batchVersion !== item.batchVersion || JSON.stringify((await membership(latest)).states) !== JSON.stringify(index.states)) {
    throw fail('INVALID_STATE', 'Export changed. Discard earlier pages and restart at offset zero.');
  }
  const nextOffset = offset + slots.length < batch.requestCount ? offset + slots.length : null;
  const day = (batch.readyAt ?? new Date().toISOString()).slice(0, 10);
  const slug = String(batch.label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const notes = [];
  if (item.includedTiers?.includes('international')) notes.push('International selection. Do not use USPS nonprofit mail.');
  if (total < MARKETING_MAIL_MIN_PIECES) {
    notes.push(
      `${total} pieces is under the USPS Marketing Mail minimum of ${MARKETING_MAIL_MIN_PIECES} pieces (or 50 lb) per mailing; ` +
      'ask the shop whether to combine it with another batch or send it First-Class.'
    );
  }
  return {
    batch,
    total,
    filename: `bulk-mail-${day}${slug ? `-${slug}` : ''}-${total}-pieces.csv`,
    rows,
    issues,
    excluded,
    revision,
    notes,
    nextOffset,
    csv: mailingListCsv(rows, item.includedTiers?.includes('international')),
  };
}

/**
 * Record that a closed batch was mailed: every open request still in it is
 * marked done (open → handled), oldest first. `requestIds` limits this call
 * to some of them; `mapLocations` ({ [id]: { lat, lng, precision? } }) gives
 * their public pins. Stops at `deadline` with `complete: false`; calling
 * again carries on. When no open request is left the batch becomes `sent`.
 */
export async function sendBulkMailBatch(batchId, cognitoSub, { requestIds, mapLocations = {}, finalizeOnly = false, mailing, recordMissing = false } = {}, { deadline = Date.now() + 6000 } = {}) {
  let item = await requireBatchItem(batchId);
  // Recheck the winning write after a concurrent first send or backfill.
  if (recordMissing && (!mailing || !['sending', 'sent'].includes(item.batchStatus))) {
    throw fail('INVALID_STATE', 'Recording missing terms requires a started batch and full mailing terms');
  }
  const starting = item.batchStatus === 'ready';
  if (starting || (recordMissing && !item.mailing)) {
    const authorization = starting ? await setting('authorization') : item.authorization ?? await setting('authorization');
    if (mailing?.nonprofit && item.includedTiers?.includes('international')) {
      throw fail('INVALID_STATE', 'International batches cannot use USPS nonprofit mail');
    }
    if (mailing?.nonprofit && (!authorization?.number || authorization.approved > mailing.induction)) {
      throw fail('INVALID_STATE', 'Record the approved authorization before nonprofit induction');
    }
    const now = new Date().toISOString();
    item = (await updateBatch(batchId, [item.batchStatus], {
      set: ['#auth = :auth', '#terms = :terms', ...(starting ? ['#batchStatus = :sending', '#sendingAt = :now', '#sendingBy = :sub'] : [])],
      names: { '#auth': 'authorization', '#terms': 'mailing',
        ...(starting ? { '#sendingAt': 'sendingStartedAt', '#sendingBy': 'sentByCognitoSub' } : {}) },
      values: { ':auth': authorization, ':terms': mailing ?? null,
        ...(starting ? { ':sending': 'sending', ':now': now, ':sub': cognitoSub } : {}) },
    }, now, { expectVersion: item.batchVersion })) ?? await requireBatchItem(batchId);
  }
  if (mailing && ['sending', 'sent'].includes(item.batchStatus) && !isDeepStrictEqual(mailing, item.mailing)) {
    throw fail('INVALID_STATE', item.mailing ? 'Mailing terms conflict with the frozen terms'
      : 'No frozen terms. Set record_missing_terms to true to record them without sending requests');
  }
  if (item.batchStatus === 'sent' || recordMissing) {
    const sent = item.batchStatus === 'sent';
    return { complete: sent, alreadySent: sent, marked: [], skipped: [], remaining: sent ? 0 : null, batch: toBatch(item) };
  }
  if (item.batchStatus !== 'sending') {
    throw item.batchStatus === 'preparing' || item.batchStatus === 'closing'
      ? fail('INVALID_STATE', `This batch is ${item.batchStatus}; close it before marking it sent`)
      : invalidState(item, 'sent');
  }

  const members = Array.isArray(item.requestIds) ? item.requestIds : [];
  const memberSet = new Set(members);
  // finalizeOnly marks nothing: it only completes a batch with no open request left.
  const wanted = finalizeOnly ? [] : requestIds ? [...new Set(requestIds.filter((id) => memberSet.has(id)))]
    : members.length <= MAIL_PAGE_SIZE ? members : (await membership(item)).pending.slice(0, MAIL_PAGE_SIZE);
  const tagged = new Map((await readMembers(batchId, wanted)).map((r) => [r.id, r]));
  const notMembers = requestIds ? requestIds.filter((id) => !memberSet.has(id)) : [];

  const marked = [];
  const skipped = notMembers.map((id) => ({ id, reason: 'not in this batch' }));
  let paused = false;
  for (const id of wanted) {
    const request = tagged.get(id);
    if (!request) {
      skipped.push({ id, reason: 'left the batch (reopened)' });
      continue;
    }
    if (request.requestStatus === 'handled') continue;
    if (request.requestStatus !== 'open') {
      skipped.push({ id, name: request.name, reason: `request is ${request.requestStatus}` });
      continue;
    }
    if (Date.now() >= deadline) {
      paused = true;
      break;
    }
    try {
      const result = await markSeedRequestHandled(id, cognitoSub, request.reviewNotes ?? null, mapLocations[id] ?? null, {
        expectedBulkMailBatchId: batchId,
      });
      marked.push({ id, name: request.name, mapPin: result.mapPin });
    } catch (err) {
      if (!(err instanceof SeedRequestTransitionError)) throw err;
      skipped.push({ id, name: request.name, reason: err.message });
    }
  }

  const { counts } = await membership(item);
  const remaining = counts.open;
  const sentCount = counts.handled;

  if (remaining === 0 && !paused) {
    const sentAt = new Date().toISOString();
    const updated = await updateBatch(batchId, ['sending'], {
      set: ['#batchStatus = :sent', '#sentAt = :sentAt', '#sentCount = :sentCount', '#skippedCount = :skippedCount'],
      names: { '#sentAt': 'sentAt', '#sentCount': 'sentCount', '#skippedCount': 'skippedCount' },
      values: { ':sent': 'sent', ':sentAt': sentAt, ':sentCount': sentCount, ':skippedCount': members.length - sentCount },
    }, sentAt);
    item = updated ?? await requireBatchItem(batchId);
    log('info', 'Bulk mail batch sent', { batchId, sentCount, skippedCount: members.length - sentCount, sentByCognitoSub: cognitoSub });
  }

  return {
    complete: remaining === 0 && !paused,
    alreadySent: false,
    marked,
    skipped,
    remaining,
    counts,
    batch: toBatch(item),
  };
}

const RELEASE_CHUNK = 25;

/**
 * Cancel a batch that hasn't started sending, releasing its requests back to
 * the open queue for the next batch. Nothing can join a batch once it is
 * cancelled (reserveRequest checks it is closing), so its list is final and
 * releasing walks it with a saved cursor, a chunk at a time, until
 * `deadline`. `complete: false` means some are still held: calling cancel
 * again carries on.
 */
export async function cancelBulkMailBatch(batchId, cognitoSub, reason, { deadline = Date.now() + 6000 } = {}) {
  let item = await requireBatchItem(batchId);
  if (item.batchStatus !== 'cancelled') {
    if (!['preparing', 'closing', 'ready'].includes(item.batchStatus)) {
      throw fail('INVALID_STATE', `This batch is ${item.batchStatus}; requests already marked done stay done (reopen them one by one if needed)`);
    }
    const now = new Date().toISOString();
    const updated = await updateBatch(batchId, ['preparing', 'closing', 'ready'], {
      set: ['#batchStatus = :cancelled', '#cancelledAt = :now', '#cancelledBy = :sub', '#cancelReason = :reason', '#releaseCursor = :zero'],
      names: { '#cancelledAt': 'cancelledAt', '#cancelledBy': 'cancelledByCognitoSub', '#cancelReason': 'cancelReason', '#releaseCursor': 'releaseCursor' },
      values: { ':cancelled': 'cancelled', ':now': now, ':sub': cognitoSub, ':reason': reason ?? null, ':zero': 0 },
    }, now);
    if (!updated) return cancelBulkMailBatch(batchId, cognitoSub, reason, { deadline });
    item = updated;
  }

  const ids = item.requestIds ?? [];
  const start = item.releaseCursor ?? 0;
  let cursor = start;
  let released = 0;
  while (cursor < ids.length && Date.now() < deadline) {
    const chunk = ids.slice(cursor, cursor + RELEASE_CHUNK);
    const results = await Promise.all(chunk.map((id) => untagRequest(id, batchId)));
    released += results.filter(Boolean).length;
    cursor += chunk.length;
  }
  if (cursor > start) {
    const now = new Date().toISOString();
    item = (await updateBatch(batchId, ['cancelled'], {
      set: ['#releaseCursor = :cursor'],
      names: { '#releaseCursor': 'releaseCursor' },
      values: { ':cursor': cursor },
    }, now)) ?? item;
  }
  const complete = cursor >= ids.length;
  log('info', complete ? 'Bulk mail batch cancelled' : 'Bulk mail batch cancel paused at its time budget', {
    batchId, released, remaining: ids.length - cursor, cancelledByCognitoSub: cognitoSub,
  });
  return { complete, batch: toBatch(item), released, remaining: ids.length - cursor };
}

function flagged(r) {
  return ['suspect', 'bad', 'not_found', 'street_not_found', 'mismatch', 'uncertain']
    .includes(r.addressQuality?.status ?? r.addressCheck?.status);
}

async function setting(key) {
  const out = await dynamo.send(new GetCommand({
    TableName: tableName(), Key: { requestId: 'mail-settings#' + key }, ConsistentRead: true,
  }));
  return out.Item?.mailSetting ?? null;
}

const consumption = (batches, field) => batches.reduce((n, batch) => n + batch[field], 0);

export async function saveMailSetting(key, value, sub) {
  // Store a physical stocktake against cumulative preparation. Retrying a
  // stocktake with the same revision cannot silently replenish used stock.
  const previous = await setting(key);
  if (key === 'supplies') {
    if (previous?.revision === value.revision) {
      if (['cards', 'envelopes', 'sachets'].some((k) => previous[k] !== value[k])) {
        throw fail('INVALID_STATE', 'Use a new revision for a new stocktake');
      }
      return mailOperations();
    }
    if (value.revision !== (previous?.revision ?? 0) + 1) throw fail('INVALID_STATE', 'Refresh supplies and use the next revision');
    const batches = await listBulkMailBatches();
    value.packetBase = consumption(batches, 'packetsPrepared');
    value.envelopeBase = consumption(batches, 'envelopesPrepared');
  } else if (previous?.number && !value.number) {
    throw fail('INVALID_STATE', 'Cannot replace an approved authorization with a pending application');
  }
  try {
    await dynamo.send(new UpdateCommand({
      TableName: tableName(), Key: { requestId: 'mail-settings#' + key },
      UpdateExpression: 'SET mailSetting = :value, modifiedBy = :sub',
      ConditionExpression: previous ? 'mailSetting = :previous' : 'attribute_not_exists(requestId)',
      ExpressionAttributeValues: { ':value': value, ':sub': sub, ...(previous ? { ':previous': previous } : {}) },
    }));
  } catch (err) {
    if (isConditionFailure(err)) throw fail('INVALID_STATE', 'Settings changed, refresh and retry');
    throw err;
  }
  return mailOperations();
}

export async function mailOperations() {
  const [authorization, stock, batches, open] = await Promise.all([
    setting('authorization'), setting('supplies'), listBulkMailBatches(), listSeedRequests('open'),
  ]);
  if (authorization?.number) {
    const uses = batches.filter((b) => b.status === 'sent' && b.mailing?.nonprofit && b.results.mailed > 0
      && b.authorization?.number === authorization.number).map((b) => b.mailing.induction);
    authorization.lastUsed = [authorization.lastUsed, ...uses].filter(Boolean).sort().at(-1) ?? null;
    const due = new Date(authorization.lastUsed ?? authorization.approved);
    const month = due.getUTCMonth();
    due.setUTCFullYear(due.getUTCFullYear() + 2);
    if (due.getUTCMonth() !== month) due.setUTCDate(0);
    authorization.useBy = due.toISOString().slice(0, 10);
    authorization.daysRemaining = Math.ceil((due.getTime() - Date.now()) / 86400000);
  }
  const remaining = open.filter((r) => isDomesticMail(r) && !r.bulkMailBatchId).length;
  if (!stock) return { readiness: readiness(open), authorization, remaining, supplies: null };
  const preparing = batches.filter((b) => b.status === 'preparing');
  const packets = consumption(batches, 'packetsPrepared') - stock.packetBase;
  const stuffed = consumption(batches, 'envelopesPrepared') - stock.envelopeBase;
  const onHand = { sachets: stock.sachets - packets, envelopes: stock.envelopes - stuffed, cards: stock.cards - stuffed };
  const shortages = {};
  for (const [key, amount] of Object.entries(onHand)) {
    const prepared = consumption(preparing, key === 'sachets' ? 'packetsPrepared' : 'envelopesPrepared');
    const gap = Math.max(0, remaining - prepared) - amount;
    if (gap > 0) shortages[key] = gap;
  }
  return { readiness: readiness(open), authorization, remaining, supplies: { revision: stock.revision, onHand, shortages } };
}

// One atomic chunk. A concurrent import must re-read both the request
// outcomes and batch totals before computing the next delta.
export async function importMailRows(batchId, rows, sub) {
  const batch = batchId ? await requireBatchItem(batchId) : null;
  if (batch && batch.batchStatus !== 'sent') throw invalidState(batch, 'reconciled before sending');
  const members = new Set(batch?.requestIds);
  const delta = { dropped: 0, returned: 0, corrected: 0 };
  const writes = [];
  const items = await Promise.all(rows.map(async (row) => (await dynamo.send(new GetCommand({
    TableName: tableName(), Key: { requestId: row.id }, ConsistentRead: true,
  }))).Item));
  for (const [i, row] of rows.entries()) {
    const item = items[i];
    if (!item?.createdAt || item.fulfillmentMethod !== 'mail') throw fail('NOT_FOUND', 'Mail request missing');
    const fields = { mailUpdatedBy: sub };
    const values = {};
    let condition;
    if (!batch) {
      condition = 'attribute_exists(createdAt) AND attribute_not_exists(bulkMailBatchId)';
      if (item.bulkMailBatchId) throw fail('INVALID_STATE', 'Audit requests before closing their batch');
      condition += ' AND (attribute_not_exists(addressQuality) OR addressQuality.#auditDate <= :auditDate)';
      values[':auditDate'] = row.quality.date;
      fields.addressQuality = row.quality;
    } else {
      if (!members.has(row.id) || item.bulkMailBatchId !== batchId || item.requestStatus !== 'handled'
        || row.seq > members.size) throw fail('INVALID_STATE', 'Row is not a handled member of this batch');
      condition = 'bulkMailBatchId = :batch AND requestStatus = :handled';
      values[':batch'] = batchId;
      values[':handled'] = 'handled';
      const old = item.mailResult ?? {};
      const result = { ...old };
      if (row.status === 'corrected') {
        if (old.corrected) {
          if (Object.keys(row.address).some((k) => item.shippingAddress[k] !== row.address[k])) {
            throw fail('INVALID_STATE', 'Conflicting correction for this mailing');
          }
          continue;
        }
        fields.shippingAddress = row.address;
        fields.addressCheck = null;
        fields.addressQuality = { status: 'verified', source: 'NCOA', date: new Date().toISOString().slice(0, 10) };
        result.corrected = true;
        delta.corrected++;
      } else if (row.status === 'mailed') {
        if (old.status) continue;
        result.status = 'mailed';
      } else {
        if (old.status === row.status && old.reason === row.reason) continue;
        if (old.status && old.status !== 'mailed') throw fail('INVALID_STATE', 'Conflicting final delivery outcome');
        result.status = row.status;
        result.reason = row.reason;
        delta[row.status]++;
      }
      fields.mailResult = result;
    }
    const names = batch ? {} : { '#auditDate': 'date' };
    const assignments = Object.entries(fields).map(([key, value]) => {
      names['#' + key] = key;
      values[':' + key] = value;
      return '#' + key + ' = :' + key;
    });
    writes.push({ Update: {
      TableName: tableName(), Key: { requestId: row.id }, ConditionExpression: condition,
      UpdateExpression: 'SET ' + assignments.join(', '), ExpressionAttributeNames: names, ExpressionAttributeValues: values,
    } });
  }
  const changed = writes.length;
  if (changed && batch) writes.push({ Update: {
    TableName: tableName(), Key: { requestId: keyOf(batchId) },
    ConditionExpression: 'batchStatus = :s0 AND batchVersion = :expectVersion',
    UpdateExpression: 'SET updatedAt = :now ADD batchVersion :one, dropped :d, #returned :r, corrected :c',
    ExpressionAttributeNames: { '#returned': 'returned' },
    ExpressionAttributeValues: { ':s0': 'sent', ':expectVersion': batch.batchVersion, ':one': 1,
      ':now': new Date().toISOString(), ':d': delta.dropped, ':r': delta.returned, ':c': delta.corrected },
  } });
  try {
    if (changed) await dynamo.send(new TransactWriteCommand({ TransactItems: writes }));
  } catch (err) {
    if (isConditionFailure(err)) throw fail('INVALID_STATE', 'Mail records changed, retry the import');
    throw err;
  }
  return { changed, ...(batch ? { results: toBatch(await requireBatchItem(batchId)).results } : {}) };
}
