import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  SeedRequestTransitionError,
  isConditionFailure,
  listSeedRequests,
  markSeedRequestHandled,
  scanAll,
  toQueueItem,
} from './seed-request-admin.mjs';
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
export const MAX_BULK_MAIL_BATCH_SIZE = 1000;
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
    label: item.label ?? null,
    notes: item.notes ?? null,
    status: item.batchStatus,
    packetsPrepared: item.packetsPrepared ?? 0,
    envelopesPrepared: item.envelopesPrepared ?? 0,
    // Set when closing starts: how many requests to set aside.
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

/** Every request tagged with this batch, in any status, oldest first. */
async function taggedRequests(batchId) {
  const items = await scanAll({
    TableName: tableName(),
    ConsistentRead: true,
    FilterExpression: 'attribute_exists(createdAt) AND #batch = :batchId',
    ExpressionAttributeNames: { '#batch': 'bulkMailBatchId' },
    ExpressionAttributeValues: { ':batchId': batchId },
  });
  return items.map(toQueueItem).sort(oldestFirst);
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
 * Add an open request to a closing batch: tag the request and append it to
 * the batch's list in one transaction. Returns 'reserved'; 'ineligible' when
 * its conditions failed (the request is no longer open or is in a batch, or
 * the batch is full or no longer closing: the caller re-reads the batch to
 * tell which); or 'busy' when it was cancelled for a transient reason, after
 * a few retries.
 */
async function reserveRequest(requestId, batchId, target, now) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await sendReservation(requestId, batchId, target, now);
      return 'reserved';
    } catch (err) {
      if (isConditionOnlyCancel(err)) return 'ineligible';
      const transient = ['TransactionCanceledException', 'TransactionConflictException', 'ThrottlingException',
        'ProvisionedThroughputExceededException', 'RequestLimitExceeded', 'InternalServerError'].includes(err?.name);
      if (!transient) throw err;
      if (attempt >= RESERVE_ATTEMPTS) {
        log('warn', 'Bulk mail reservation kept being cancelled', { batchId, requestId, error: err.name });
        return 'busy';
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

async function sendReservation(requestId, batchId, target, now) {
  await dynamo.send(new TransactWriteCommand({
    TransactItems: [
      {
        Update: {
          TableName: tableName(),
          Key: { requestId },
          UpdateExpression: 'SET #batch = :batchId, #assignedAt = :now',
          ConditionExpression: 'attribute_exists(createdAt) AND (attribute_not_exists(#status) OR #status = :openStatus) '
            + 'AND attribute_not_exists(#batch)',
          ExpressionAttributeNames: { '#batch': 'bulkMailBatchId', '#assignedAt': 'bulkMailAssignedAt', '#status': 'requestStatus' },
          ExpressionAttributeValues: { ':batchId': batchId, ':now': now, ':openStatus': 'open' },
        },
      },
      {
        Update: {
          TableName: tableName(),
          Key: { requestId: keyOf(batchId) },
          UpdateExpression: 'SET #requestIds = list_append(#requestIds, :ids), #updatedAt = :now ADD #batchVersion :one',
          // Never twice: a member that left (cancelled and reopened) stays out of this batch.
          ConditionExpression: '#batchStatus = :closingStatus AND size(#requestIds) < :target AND NOT contains(#requestIds, :requestId)',
          ExpressionAttributeNames: {
            '#requestIds': 'requestIds', '#updatedAt': 'updatedAt', '#batchVersion': 'batchVersion', '#batchStatus': 'batchStatus',
          },
          ExpressionAttributeValues: {
            ':ids': [requestId], ':requestId': requestId, ':now': now, ':one': 1, ':closingStatus': 'closing', ':target': target,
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
      UpdateExpression: 'REMOVE #batch, #assignedAt',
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
 * Close a batch: set aside the oldest open mailed US requests, `count` of them
 * (default: envelopes, else packets), and freeze the list. Stops at
 * `deadline` with `complete: false`; call again to carry on. Closing a batch
 * that is already ready (or later) returns it as it is.
 *
 * Only US addresses are taken: nonprofit bulk mail is domestic only. Other
 * mailed requests (Canada) stay open, to be sent one by one, and are counted
 * in `passedOver.outsideUs`.
 */
export async function closeBulkMailBatch(batchId, { count } = {}, { deadline = Date.now() + 6000 } = {}) {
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
      set: ['#batchStatus = :closing', '#targetCount = :target', '#closingAt = :now', '#requestIds = :empty'],
      names: { '#targetCount': 'targetCount', '#closingAt': 'closingStartedAt', '#requestIds': 'requestIds' },
      values: { ':closing': 'closing', ':target': target, ':now': now, ':empty': [] },
    }, now);
    item = updated ?? await requireBatchItem(batchId);
    if (item.batchStatus !== 'closing') return closeBulkMailBatch(batchId, { count }, { deadline });
  }

  const target = item.targetCount;
  // The scan may be stale; a candidate that has moved on just fails to join.
  const open = await listSeedRequests('open');
  const passedOver = {
    outsideUs: open.filter((r) => r.fulfillmentMethod === 'mail' && !r.bulkMailBatchId && !isDomesticMail(r)).length,
  };
  // A request already on the list that left the batch (cancelled and reopened) does not rejoin it.
  const listed = new Set(item.requestIds ?? []);
  const candidates = open.filter((r) => isDomesticMail(r) && !r.bulkMailBatchId && !listed.has(r.id)).sort(oldestFirst);

  let members = (item.requestIds ?? []).length;
  const now = new Date().toISOString();
  for (const candidate of candidates) {
    if (members >= target) break;
    if (Date.now() >= deadline) {
      log('info', 'Bulk mail batch close paused at its time budget', { batchId, assigned: members, target });
      return { complete: false, assigned: members, target, passedOver, batch: toBatch(item) };
    }
    const outcome = await reserveRequest(candidate.id, batchId, target, now);
    if (outcome === 'reserved') {
      members += 1;
      continue;
    }
    if (outcome === 'busy') {
      // Not a verdict on the candidate: stop without freezing, so the batch
      // isn't closed short. Calling again carries on.
      return { complete: false, assigned: members, target, passedOver, batch: toBatch(item), retryable: true };
    }
    // The request moved on, or the batch filled up or left `closing`: look.
    item = await requireBatchItem(batchId);
    if (item.batchStatus !== 'closing') break;
    members = (item.requestIds ?? []).length;
  }

  // Freeze the list, at the version we read so no join is missed in the shortfall.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    item = await requireBatchItem(batchId);
    if (item.batchStatus === 'cancelled') throw invalidState(item, 'closed');
    if (item.batchStatus !== 'closing') return { complete: true, alreadyClosed: true, batch: toBatch(item) };
    const ids = item.requestIds ?? [];
    const readyAt = new Date().toISOString();
    const shortfall = Math.max(0, target - ids.length);
    const updated = await updateBatch(batchId, ['closing'], {
      set: ['#batchStatus = :ready', '#readyAt = :readyAt', '#shortfall = :shortfall'],
      names: { '#readyAt': 'readyAt', '#shortfall': 'shortfall' },
      values: { ':ready': 'ready', ':readyAt': readyAt, ':shortfall': shortfall },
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
export async function getBulkMailBatch(batchId) {
  const item = await requireBatchItem(batchId);
  const batch = toBatch(item);
  const tagged = await taggedRequests(batchId);
  const byId = new Map(tagged.map((r) => [r.id, r]));
  // Once closed, the frozen list is the batch; while closing, whatever is tagged so far.
  const ids = [...new Set(batch.requestIds.length > 0 ? batch.requestIds : tagged.map((r) => r.id))];
  const requests = ids.map((id) => byId.get(id)).filter(Boolean).sort(oldestFirst);
  const counts = { open: 0, handled: 0, cancelled: 0, waitlisted: 0, leftBatch: ids.length - requests.length };
  for (const r of requests) counts[r.requestStatus] = (counts[r.requestStatus] ?? 0) + 1;
  return { batch, counts, requests };
}

/**
 * The mailing list for a closed batch, oldest request first, in the format a
 * nonprofit mail shop imports (mailing-list.mjs): rows, CSV, a file name and
 * notes for the shop. Requests cancelled or reopened since it closed, and any
 * address outside the US, are left out and listed in `excluded`; rows the
 * shop may need to fix are listed in `issues`.
 */
export async function bulkMailBatchAddresses(batchId) {
  const { batch, requests } = await getBulkMailBatch(batchId);
  if (!['ready', 'sending', 'sent'].includes(batch.status)) {
    throw fail('INVALID_STATE', `This batch is ${batch.status}; close it before exporting its addresses`);
  }
  const present = new Set(requests.map((r) => r.id));
  const excluded = batch.requestIds.filter((id) => !present.has(id)).map((id) => ({ id, reason: 'left the batch (reopened)' }));
  const rows = [];
  const issues = [];
  for (const r of requests) {
    if (!['open', 'handled'].includes(r.requestStatus)) {
      excluded.push({ id: r.id, name: r.name, reason: `request is ${r.requestStatus}` });
      continue;
    }
    if (!isDomesticMail(r)) {
      excluded.push({ id: r.id, name: r.name, reason: 'not a US address: nonprofit bulk mail is domestic only; mail it on its own' });
      continue;
    }
    const { row, issues: rowIssues } = mailingRow(r, rows.length + 1);
    rows.push(row);
    if (rowIssues.length > 0) issues.push({ recordId: r.id, name: row.fullName, sequence: row.sequence, issues: rowIssues });
  }
  const day = (batch.readyAt ?? new Date().toISOString()).slice(0, 10);
  const slug = String(batch.label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const notes = [];
  if (rows.length < MARKETING_MAIL_MIN_PIECES) {
    notes.push(
      `${rows.length} pieces is under the USPS Marketing Mail minimum of ${MARKETING_MAIL_MIN_PIECES} pieces (or 50 lb) per mailing; ` +
      'ask the shop whether to combine it with another batch or send it First-Class.'
    );
  }
  return {
    batch,
    total: rows.length,
    filename: `bulk-mail-${day}${slug ? `-${slug}` : ''}-${rows.length}-pieces.csv`,
    rows,
    issues,
    excluded,
    notes,
    csv: mailingListCsv(rows),
  };
}

/**
 * Record that a closed batch was mailed: every open request still in it is
 * marked done (open → handled), oldest first. `requestIds` limits this call
 * to some of them; `mapLocations` ({ [id]: { lat, lng, precision? } }) gives
 * their public pins. Stops at `deadline` with `complete: false`; calling
 * again carries on. When no open request is left the batch becomes `sent`.
 */
export async function sendBulkMailBatch(batchId, cognitoSub, { requestIds, mapLocations = {}, finalizeOnly = false } = {}, { deadline = Date.now() + 6000 } = {}) {
  let item = await requireBatchItem(batchId);
  if (item.batchStatus === 'sent') {
    return { complete: true, alreadySent: true, marked: [], skipped: [], remaining: 0, batch: toBatch(item) };
  }
  if (item.batchStatus === 'ready') {
    const now = new Date().toISOString();
    item = (await updateBatch(batchId, ['ready'], {
      set: ['#batchStatus = :sending', '#sendingAt = :now', '#sendingBy = :sub'],
      names: { '#sendingAt': 'sendingStartedAt', '#sendingBy': 'sentByCognitoSub' },
      values: { ':sending': 'sending', ':now': now, ':sub': cognitoSub },
    }, now)) ?? await requireBatchItem(batchId);
  }
  if (item.batchStatus === 'sent') return sendBulkMailBatch(batchId, cognitoSub, { requestIds, mapLocations, finalizeOnly }, { deadline });
  if (item.batchStatus !== 'sending') {
    throw item.batchStatus === 'preparing' || item.batchStatus === 'closing'
      ? fail('INVALID_STATE', `This batch is ${item.batchStatus}; close it before marking it sent`)
      : invalidState(item, 'sent');
  }

  const members = Array.isArray(item.requestIds) ? item.requestIds : [];
  const memberSet = new Set(members);
  const tagged = new Map((await taggedRequests(batchId)).map((r) => [r.id, r]));
  // finalizeOnly marks nothing: it only completes a batch with no open request left.
  const wanted = finalizeOnly ? [] : requestIds ? requestIds.filter((id) => memberSet.has(id)) : members;
  const notMembers = requestIds ? requestIds.filter((id) => !memberSet.has(id)) : [];

  const marked = [];
  const skipped = notMembers.map((id) => ({ id, reason: 'not in this batch' }));
  const done = new Set();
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
      done.add(id);
    } catch (err) {
      if (!(err instanceof SeedRequestTransitionError)) throw err;
      skipped.push({ id, name: request.name, reason: err.message });
    }
  }

  // What is still to send: open members we have not just marked.
  const remaining = members.filter((id) => tagged.get(id)?.requestStatus === 'open' && !done.has(id)).length;
  const sentCount = members.filter((id) => tagged.get(id)?.requestStatus === 'handled' || done.has(id)).length;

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
