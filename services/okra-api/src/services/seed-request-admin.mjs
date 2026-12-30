import { mailingFields, flagDuplicates } from './seed-mailing.mjs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, ScanCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { createDbClient } from '../../scripts/db-client.mjs';
import {
  buildSeedShipmentPin,
  getSeedShipmentPinsByRequestId,
  pinVisibility,
  hideSeedShipmentPin,
  upsertSeedShipmentPin,
} from './seed-shipment-pins.mjs';
import { normalizeAddress } from './normalize-text.mjs';
import { costPerPacketCents, getCurrentSettings } from './seed-fulfillment-settings.mjs';

/**
 * Admin-side seed request lifecycle:
 *
 *   open ──handled──▶ handled   (counts a packet sent, may add a map pin)
 *   open ──cancelled─▶ cancelled (no packet counted, no pin)
 *   handled ──open──▶ open      (undo: un-counts the packet, hides the pin)
 *   cancelled ──open─▶ open     (reopen)
 *
 * With the optional waitlist (#455) on, new mailed requests start in
 * `waitlisted` instead of `open`:
 *
 *   waitlisted ──release──▶ open       (admin releases the oldest first, FIFO)
 *   waitlisted ──cancelled─▶ cancelled
 *   cancelled ──open──▶ waitlisted     (reopening one cancelled from the
 *                                       waitlist puts it back in its place)
 *
 * A waitlisted request is not committed: it can't be marked done until it is
 * released. Turning the waitlist off only stops new requests joining it;
 * everyone already on it stays, in order, until released or cancelled.
 *
 * DynamoDB holds the transactional truth. The public map pin lives in
 * Postgres, so the two can't commit together. Instead every change to a
 * request bumps its `statusVersion` (optimistic concurrency: the write is
 * conditional on the version we read), and each pin write carries the
 * version it was derived from. Postgres only applies a pin write that is
 * newer than what it holds, so projection writes can land in any order and
 * the latest state still wins — a slow "handled" insert can't resurrect a
 * pin that a later undo hid.
 */

export const SEED_REQUEST_STATUSES = ['open', 'handled', 'cancelled', 'waitlisted'];
export const MAX_WAITLIST_RELEASE = 100;
export const SEED_PACKETS_SENT_COUNTER_KEY = 'stats#seed-packets-sent';

const PIN_WRITE_ATTEMPTS = 3;

const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export class SeedRequestTransitionError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function getSeedRequestsTableName() {
  const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) {
    throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  }
  return tableName;
}

function log(level, message, extra = {}, err) {
  const payload = { level, message, ...extra };
  if (err !== undefined) {
    payload.error = err instanceof Error ? err.message : String(err);
    payload.errorName = err instanceof Error ? err.name : 'UnknownError';
  }
  const line = JSON.stringify(payload);
  if (level === 'error') console.error(line);
  else console.warn(line);
}

export function statusOf(item) {
  return item?.requestStatus ?? 'open';
}

function versionOf(item) {
  const v = Number(item?.statusVersion ?? 0);
  return Number.isInteger(v) && v >= 0 ? v : 0;
}

function isRequestRecord(item) {
  const requestId = String(item.requestId ?? '');
  // Counters, rate limits, settings and alert records share the table under
  // `prefix#...` keys; requests are UUIDs.
  return Boolean(item.createdAt) && !requestId.includes('#');
}

function sortKeyFor(status, item) {
  if (status === 'handled') return String(item.handledAt ?? item.createdAt ?? '');
  if (status === 'cancelled') return String(item.cancelledAt ?? item.createdAt ?? '');
  return String(item.createdAt ?? '');
}

export function toQueueItem(item) {
  return {
    id: item.requestId,
    name: item.name ?? null,
    email: item.email ?? null,
    fulfillmentMethod: item.fulfillmentMethod ?? null,
    ...mailingFields(item),
    ...(item.duplicateOf && statusOf(item) === 'open' ? { duplicateOf: item.duplicateOf } : {}),
    shippingAddress: item.shippingAddress ?? null,
    // Admin-set, private place for an in-person exchange's map pin.
    pinAddress: item.pinAddress ?? null,
    visitDetails: item.visitDetails ?? null,
    message: item.message ?? null,
    heardAboutUs: item.heardAboutUs ?? null,
    createdAt: item.createdAt ?? null,
    // Derived, for review: whether the mailing address exists
    // (address-check.mjs); null until checked, and for in-person requests.
    addressCheck: item.addressCheck ?? null,
    addressQuality: item.addressQuality ?? null,
    mailResult: item.mailResult ?? null,
    // Where the request came from (submission-context.mjs); null for
    // requests made before it was recorded.
    source: item.submissionContext ?? null,
    requestStatus: statusOf(item),
    handledAt: item.handledAt ?? null,
    cancelledAt: item.cancelledAt ?? null,
    reviewNotes: item.reviewNotes ?? null,
    showOnMap: item.showOnMap === true,
    pinVisibility: pinVisibility(item),
    statusVersion: versionOf(item),
    waitlistedAt: item.waitlistedAt ?? null,
    releasedFromWaitlistAt: item.releasedFromWaitlistAt ?? null,
    // Mailing cost snapshotted when the request was marked done (#455): the
    // estimate in effect then, and the actual cost if one was recorded.
    estimatedCostCents: item.estimatedCostCents ?? null,
    actualCostCents: item.actualCostCents ?? null,
    // The bulk mail batch this open request is set aside for
    // (bulk-mail-batches.mjs); it stays on the request once sent, as a record.
    bulkMailBatchId: item.bulkMailBatchId ?? null,
  };
}

export async function scanAll(params) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const result = await dynamo.send(new ScanCommand({ ...params, ExclusiveStartKey }));
    items.push(...(result.Items ?? []));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

/** All requests in `status`, newest first (by the time they entered it). */
export async function listSeedRequests(status, { mailSweep = false } = {}) {
  const isOpen = status === 'open';
  const items = await scanAll({
    TableName: getSeedRequestsTableName(),
    ...(mailSweep ? {
      ConsistentRead: true,
      ProjectionExpression: 'requestId, createdAt, fulfillmentMethod, shippingAddress, addressCheck, addressQuality, bulkMailBatchId, duplicateOf',
    } : {}),
    FilterExpression: isOpen
      ? 'attribute_exists(createdAt) AND (attribute_not_exists(#status) OR #status = :status)'
      : 'attribute_exists(createdAt) AND #status = :status',
    ExpressionAttributeNames: { '#status': 'requestStatus' },
    ExpressionAttributeValues: { ':status': status },
  });

  const rows = items
    .filter(isRequestRecord)
    .sort((a, b) => sortKeyFor(status, b).localeCompare(sortKeyFor(status, a)))
    .map(toQueueItem);
  // Keep the persisted value for conditional writes. Reconcile stale hints
  // against current open membership before exposing flags to the operator.
  if (mailSweep) for (const row of rows) row.storedDuplicateOf = row.duplicateOf;
  return isOpen ? flagDuplicates(rows) : rows;
}

async function withPinStore(fn) {
  const client = await createDbClient();
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Adds `mapPin` ({ locality, country } or null) to each item, and reconciles
 * as it goes. A visible pin is hidden when:
 *   - the request isn't handled, or may not have a pin at all; or
 *   - it is older than the request. Every pin write carries the request
 *     version it came from, and every change that invalidates a pin (undo,
 *     removal, a new in-person address) bumps that version. So a pin whose
 *     version is behind the request's belongs to a state that no longer
 *     holds, e.g. its hide failed after the address changed.
 *
 * The stale-pin hide is written at the pin's own version, so it can't block a
 * newer pin write that is still in flight (a hide ties go to the hide).
 *
 * If the pin store is unreachable, items come back with `mapPin` undefined so
 * the UI can say "unknown" rather than wrongly claiming there is no pin.
 */
export async function attachMapPins(items) {
  if (items.length === 0) return items;
  try {
    return await withPinStore(async (client) => {
      const pins = await getSeedShipmentPinsByRequestId(client, items.map((item) => item.id));
      const out = [];
      for (const item of items) {
        const found = pins.get(item.id) ?? null;
        const shouldBeVisible = item.requestStatus === 'handled' && item.pinVisibility !== 'none';
        const outdated = found !== null
          && Number.isInteger(found.sourceVersion)
          && found.sourceVersion < item.statusVersion;
        if (found && (!shouldBeVisible || outdated)) {
          await hideSeedShipmentPin(client, item.id, shouldBeVisible ? found.sourceVersion : item.statusVersion);
          log('warn', 'Reconciled stale seed shipment pin', {
            endpoint: 'GET /admin/requests',
            requestId: item.id,
            requestStatus: item.requestStatus,
            statusVersion: item.statusVersion,
            pinVersion: found.sourceVersion,
          });
          out.push({ ...item, mapPin: null });
        } else {
          out.push({ ...item, mapPin: found && { locality: found.locality, country: found.country } });
        }
      }
      return out;
    });
  } catch (err) {
    log('error', 'Failed to load seed shipment pins for admin list', { endpoint: 'GET /admin/requests' }, err);
    return items;
  }
}

export async function getSeedRequest(requestId) {
  const result = await dynamo.send(new GetCommand({
    TableName: getSeedRequestsTableName(),
    Key: { requestId },
    ConsistentRead: true,
  }));
  const item = result.Item ?? null;
  return item && isRequestRecord(item) ? item : null;
}

async function requireSeedRequest(requestId) {
  const current = await getSeedRequest(requestId);
  if (!current) {
    throw new SeedRequestTransitionError('NOT_FOUND', 'Seed request not found');
  }
  return current;
}

/**
 * Run a pin projection write, retrying briefly. Returns the write's result,
 * or null if every attempt failed (logged). Writes are version-guarded, so a
 * retry can't overwrite newer state.
 */
export async function projectPin(write, context) {
  let lastError;
  for (let attempt = 1; attempt <= PIN_WRITE_ATTEMPTS; attempt++) {
    try {
      return await withPinStore(write);
    } catch (err) {
      lastError = err;
      if (attempt < PIN_WRITE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
      }
    }
  }
  log('error', 'Seed shipment pin projection failed', context, lastError);
  return null;
}

export function packetCounterUpdate(delta, updatedAt, counterKey = SEED_PACKETS_SENT_COUNTER_KEY) {
  return {
    Update: {
      TableName: getSeedRequestsTableName(),
      Key: { requestId: counterKey },
      UpdateExpression: 'ADD #count :delta SET #entityType = if_not_exists(#entityType, :entityType), #updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#count': 'count',
        '#entityType': 'entityType',
        '#updatedAt': 'updatedAt',
      },
      ExpressionAttributeValues: {
        ':delta': delta,
        ':entityType': 'seed_packet_stats',
        ':updatedAt': updatedAt,
      },
    },
  };
}

/**
 * A request update conditioned on both the status and the version we read.
 * Legacy items have no statusVersion and read as 0.
 */
function versionedRequestUpdate(requestId, current, { set, remove = [], names = {}, values = {}, conditions = [] }) {
  const expected = versionOf(current);
  const fromStatus = statusOf(current);
  const statusCondition = fromStatus === 'open'
    ? '(attribute_not_exists(#status) OR #status = :fromStatus)'
    : '#status = :fromStatus';
  const versionCondition = expected === 0
    ? '(attribute_not_exists(#version) OR #version = :expectedVersion)'
    : '#version = :expectedVersion';
  const removeClause = remove.length > 0 ? ` REMOVE ${remove.join(', ')}` : '';

  return {
    nextVersion: expected + 1,
    update: {
      Update: {
        TableName: getSeedRequestsTableName(),
        Key: { requestId },
        UpdateExpression: `SET ${[...set, '#version = :nextVersion'].join(', ')}${removeClause}`,
        ConditionExpression: [`attribute_exists(createdAt) AND ${statusCondition} AND ${versionCondition}`, ...conditions].join(' AND '),
        ExpressionAttributeNames: { '#status': 'requestStatus', '#version': 'statusVersion', ...names },
        ExpressionAttributeValues: {
          ':fromStatus': fromStatus,
          ':expectedVersion': expected,
          ':nextVersion': expected + 1,
          ...values,
        },
      },
    },
  };
}

export function isConditionFailure(err) {
  return err?.name === 'ConditionalCheckFailedException' || err?.name === 'TransactionCanceledException';
}

// Each status page covers 100 immutable membership slots. Missing slots
// are open. Write the slot in the same transaction as the request so a
// retry can never double-count a send, cancellation or departure.
export const MAIL_STATUS_PAGE = 100;
export const mailStatusKey = (batchId, slot) => 'mail-status#' + batchId + '#' + Math.floor(slot / MAIL_STATUS_PAGE);

async function mailStatusWrites(current, status) {
  const batchId = current.bulkMailBatchId;
  if (!batchId) return [];
  let slot = current.bulkMailSlot;
  if (slot == null) {
    // Older reservations predate bulkMailSlot.
    const out = await dynamo.send(new GetCommand({
      TableName: getSeedRequestsTableName(), Key: { requestId: 'bulkmail#' + batchId }, ConsistentRead: true,
    }));
    slot = out.Item?.requestIds?.indexOf(current.requestId) ?? -1;
    if (slot < 0) return [];
  }
  return [{ Update: {
    TableName: getSeedRequestsTableName(), Key: { requestId: mailStatusKey(batchId, slot) },
    UpdateExpression: 'SET #slot = :state',
    ExpressionAttributeNames: { '#slot': 's' + slot },
    ExpressionAttributeValues: { ':state': status },
  } }];
}

async function runTransition(transactItems) {
  try {
    await dynamo.send(new TransactWriteCommand({ TransactItems: transactItems }));
  } catch (err) {
    if (isConditionFailure(err)) {
      throw new SeedRequestTransitionError(
        'INVALID_STATE',
        'Seed request changed or is missing — refresh and try again'
      );
    }
    throw err;
  }
}

function requireStatus(current, allowed, message) {
  if (!allowed.includes(statusOf(current))) {
    throw new SeedRequestTransitionError('INVALID_STATE', message);
  }
}

/**
 * open → handled. A mailed request keeps the packet cost estimate in effect
 * now (and its settings version), so later cost changes don't rewrite it,
 * plus the actual cost if the admin recorded one.
 */
export async function markSeedRequestHandled(requestId, cognitoSub, reviewNotes, mapLocation, { actualCostCents, expectedBulkMailBatchId } = {}) {
  const current = await requireSeedRequest(requestId);
  // Bulk mail (bulk-mail-batches.mjs), checked here and again in the write:
  //  - marking a batch sent only handles requests still in it, so one
  //    reopened (and so taken out) meanwhile is left alone;
  //  - marking one request done on its own is refused while a batch holds it,
  //    so it can't be mailed twice (once alone, once in the batch's list).
  const inBatch = expectedBulkMailBatchId !== undefined;
  if (inBatch && current.bulkMailBatchId !== expectedBulkMailBatchId) {
    throw new SeedRequestTransitionError('INVALID_STATE', 'This request is no longer in that bulk mail batch');
  }
  if (!inBatch && statusOf(current) === 'open' && current.bulkMailBatchId) {
    throw new SeedRequestTransitionError(
      'INVALID_STATE',
      `This request is set aside for bulk mail batch ${current.bulkMailBatchId}. Mark that batch sent, or cancel the batch, ` +
        'or cancel and reopen this request to take it out, before marking it done on its own.'
    );
  }
  if (statusOf(current) === 'waitlisted') {
    throw new SeedRequestTransitionError('INVALID_STATE', 'Release this request from the waitlist before marking it done');
  }
  requireStatus(current, ['open'], 'Seed request is already handled or cancelled');

  const handledAt = new Date().toISOString();
  const mailed = current.fulfillmentMethod === 'mail';
  const settings = mailed ? await getCurrentSettings() : null;
  const costSet = mailed ? ['#estimatedCost = :estimatedCost', '#costVersion = :costVersion'] : [];
  const recordActual = mailed && actualCostCents !== undefined && actualCostCents !== null;
  const { nextVersion, update } = versionedRequestUpdate(requestId, current, {
    set: [
      '#status = :handled', '#handledAt = :handledAt', '#handledBy = :handledBy', '#notes = :notes',
      ...costSet,
      ...(recordActual ? ['#actualCost = :actualCost'] : []),
    ],
    remove: recordActual || !mailed ? [] : ['#actualCost'],
    conditions: [inBatch ? '#bulkBatch = :expectedBatch' : 'attribute_not_exists(#bulkBatch)'],
    names: {
      '#handledAt': 'handledAt', '#handledBy': 'handledByCognitoSub', '#notes': 'reviewNotes',
      '#bulkBatch': 'bulkMailBatchId',
      ...(mailed ? { '#estimatedCost': 'estimatedCostCents', '#costVersion': 'costSettingsVersion', '#actualCost': 'actualCostCents' } : {}),
    },
    values: {
      ':handled': 'handled', ':handledAt': handledAt, ':handledBy': cognitoSub, ':notes': reviewNotes ?? null,
      ...(inBatch ? { ':expectedBatch': expectedBulkMailBatchId } : {}),
      ...(mailed ? { ':estimatedCost': costPerPacketCents(settings), ':costVersion': settings.version } : {}),
      ...(recordActual ? { ':actualCost': actualCostCents } : {}),
    },
  });
  await runTransition([update, packetCounterUpdate(1, handledAt), ...await mailStatusWrites(current, 'handled')]);

  // Derive the pin from the state we just committed, at its version.
  const pin = buildSeedShipmentPin(
    { ...current, requestStatus: 'handled' },
    mapLocation,
    handledAt,
    nextVersion
  );
  let mapPin = null;
  if (pin) {
    const written = await projectPin(
      (client) => upsertSeedShipmentPin(client, pin),
      { endpoint: 'POST /admin/requests/:id/statuses', requestId, statusVersion: nextVersion, op: 'show' }
    );
    // `false` means a newer state already superseded this one — no pin.
    mapPin = written ? { locality: pin.locality, country: pin.country } : null;
  }

  return {
    id: requestId,
    requestStatus: 'handled',
    handledAt,
    handledByCognitoSub: cognitoSub,
    reviewNotes: reviewNotes ?? null,
    estimatedCostCents: mailed ? costPerPacketCents(settings) : null,
    actualCostCents: recordActual ? actualCostCents : null,
    mapPin,
  };
}

/** open or waitlisted → cancelled. No packet is counted and no pin is created. */
export async function cancelSeedRequest(requestId, cognitoSub, reviewNotes) {
  const current = await requireSeedRequest(requestId);
  requireStatus(current, ['open', 'waitlisted'], 'Only open or waitlisted requests can be cancelled');

  const cancelledAt = new Date().toISOString();
  const { update } = versionedRequestUpdate(requestId, current, {
    set: [
      '#status = :cancelled', '#cancelledAt = :cancelledAt', '#cancelledBy = :cancelledBy', '#notes = :notes',
      '#cancelledFrom = :cancelledFrom',
    ],
    // A reservation can race this read without changing statusVersion.
    conditions: [current.bulkMailBatchId ? '#bulkBatch = :expectedBatch' : 'attribute_not_exists(#bulkBatch)'],
    names: {
      '#bulkBatch': 'bulkMailBatchId',
      '#cancelledAt': 'cancelledAt', '#cancelledBy': 'cancelledByCognitoSub', '#notes': 'reviewNotes',
      '#cancelledFrom': 'cancelledFromStatus',
    },
    values: {
      ':cancelled': 'cancelled', ':cancelledAt': cancelledAt, ':cancelledBy': cognitoSub, ':notes': reviewNotes ?? null,
      ':cancelledFrom': statusOf(current),
      ...(current.bulkMailBatchId ? { ':expectedBatch': current.bulkMailBatchId } : {}),
    },
  });
  await runTransition([update, ...await mailStatusWrites(current, 'cancelled')]);

  return {
    id: requestId,
    requestStatus: 'cancelled',
    cancelledAt,
    cancelledByCognitoSub: cognitoSub,
    reviewNotes: reviewNotes ?? null,
  };
}

/**
 * handled → open (undo): un-counts the packet, drops its cost snapshot (it
 * is incurred again when it is next marked done) and hides the map pin.
 * cancelled → open (reopen), or back to waitlisted if it was cancelled from
 * the waitlist: it keeps its original place, since the queue is ordered by
 * when the request was made. Either way it leaves its bulk mail batch.
 */
export async function reopenSeedRequest(requestId, cognitoSub, reviewNotes) {
  const current = await requireSeedRequest(requestId);
  const fromStatus = statusOf(current);
  if (fromStatus === 'open') {
    throw new SeedRequestTransitionError('INVALID_STATE', 'Seed request is already open');
  }
  if (fromStatus === 'waitlisted') {
    throw new SeedRequestTransitionError('INVALID_STATE', 'Use the waitlist release to move waitlisted requests into the open queue');
  }

  const reopenedAt = new Date().toISOString();
  const fromHandled = fromStatus === 'handled';
  const toStatus = !fromHandled && current.cancelledFromStatus === 'waitlisted' ? 'waitlisted' : 'open';
  const { nextVersion, update } = versionedRequestUpdate(requestId, current, {
    set: [
      '#status = :open',
      '#reopenedAt = :reopenedAt',
      '#reopenedBy = :reopenedBy',
      ...(reviewNotes !== undefined ? ['#notes = :notes'] : []),
    ],
    // A reopened request leaves any bulk mail batch it was in, so it can be
    // set aside for the next one.
    remove: [
      ...(fromHandled
        ? ['#handledAt', '#handledBy', '#estimatedCost', '#costVersion', '#actualCost']
        : ['#cancelledAt', '#cancelledBy', '#cancelledFrom']),
      '#bulkBatch', '#bulkAssignedAt', '#mailResult', '#bulkSlot',
    ],
    names: {
      '#reopenedAt': 'reopenedAt',
      '#reopenedBy': 'reopenedByCognitoSub',
      '#bulkBatch': 'bulkMailBatchId',
      '#bulkAssignedAt': 'bulkMailAssignedAt', '#mailResult': 'mailResult', '#bulkSlot': 'bulkMailSlot',
      ...(reviewNotes !== undefined ? { '#notes': 'reviewNotes' } : {}),
      ...(fromHandled
        ? {
            '#handledAt': 'handledAt', '#handledBy': 'handledByCognitoSub',
            '#estimatedCost': 'estimatedCostCents', '#costVersion': 'costSettingsVersion', '#actualCost': 'actualCostCents',
          }
        : { '#cancelledAt': 'cancelledAt', '#cancelledBy': 'cancelledByCognitoSub', '#cancelledFrom': 'cancelledFromStatus' }),
    },
    values: {
      ':open': toStatus,
      ':reopenedAt': reopenedAt,
      ':reopenedBy': cognitoSub,
      ...(reviewNotes !== undefined ? { ':notes': reviewNotes ?? null } : {}),
    },
  });
  const transactItems = [update, ...await mailStatusWrites(current, 'leftBatch')];
  if (fromHandled) transactItems.push(packetCounterUpdate(-1, reopenedAt));
  await runTransition(transactItems);

  // Always hide at the new version, even if no pin exists yet: the tombstone
  // blocks a "handled" insert that's still in flight from landing later.
  const mapPinRemoved = await projectPin(
    (client) => hideSeedShipmentPin(client, requestId, nextVersion),
    { endpoint: 'POST /admin/requests/:id/statuses', requestId, statusVersion: nextVersion, op: 'hide' }
  );

  return {
    id: requestId,
    requestStatus: toStatus,
    previousStatus: fromStatus,
    reopenedAt,
    reopenedByCognitoSub: cognitoSub,
    mapPinRemoved,
  };
}

/**
 * Put a pin on the map for a request that's already done, e.g. one marked
 * done before pins existed, or whose pin was removed. Bumps the version so
 * this write outranks any earlier pin write for the request.
 * Returns { locality, country } when the pin is visible, null when the
 * request can't have one (in-person) or a newer state superseded it.
 */
export async function addSeedRequestMapPin(requestId, mapLocation) {
  const current = await requireSeedRequest(requestId);
  requireStatus(current, ['handled'], 'Only done requests can be added to the map');
  if (pinVisibility(current) === 'none') {
    throw new SeedRequestTransitionError(
      'INVALID_STATE',
      current.fulfillmentMethod === 'mail'
        ? 'This requester was told they would not get a map pin'
        : 'Set a map address for this in-person exchange before adding it to the map'
    );
  }

  const { nextVersion, update } = versionedRequestUpdate(requestId, current, {
    set: ['#pinAddedAt = :pinAddedAt'],
    names: { '#pinAddedAt': 'mapPinAddedAt' },
    values: { ':pinAddedAt': new Date().toISOString() },
  });
  await runTransition([update]);

  // Month shown on the map is when the seeds went out, not when the pin was added.
  const pin = buildSeedShipmentPin(current, mapLocation, current.handledAt ?? new Date().toISOString(), nextVersion);
  if (!pin) return null;
  const written = await projectPin(
    (client) => upsertSeedShipmentPin(client, pin),
    { endpoint: 'POST /admin/requests/:id/map-pin', requestId, statusVersion: nextVersion, op: 'show' }
  );
  if (written === null) {
    throw new Error('Could not write the map pin');
  }
  return written ? { locality: pin.locality, country: pin.country } : null;
}

const PIN_ADDRESS_FIELDS = ['line1', 'line2', 'city', 'region', 'postalCode', 'country'];

/**
 * Record (or, with null, clear) where an in-person exchange happened so it can
 * get an obscured "seeds sent" pin. The address is private: it stays on the
 * request and only ever reduces to city/region on the public map.
 *
 * Clearing the address hides any existing pin at the new version.
 * Returns { pinAddress, mapPinRemoved }: `mapPinRemoved` is true/false for
 * whether a visible pin was hidden, or null if the pin store failed.
 */
export async function setSeedRequestPinAddress(requestId, rawAddress) {
  const current = await requireSeedRequest(requestId);
  if (current.fulfillmentMethod !== 'in_person') {
    throw new SeedRequestTransitionError(
      'INVALID_STATE',
      'Only in-person requests take a map address; mailed requests use their shipping address'
    );
  }
  if (statusOf(current) === 'cancelled') {
    throw new SeedRequestTransitionError('INVALID_STATE', 'Cancelled requests can’t be put on the map');
  }

  const address = rawAddress ? normalizeAddress(rawAddress) : null;
  const clearing = address === null;
  const { nextVersion, update } = versionedRequestUpdate(requestId, current, clearing
    ? {
        set: ['#updatedAt = :updatedAt'],
        remove: ['#pinAddress'],
        names: { '#pinAddress': 'pinAddress', '#updatedAt': 'pinAddressUpdatedAt' },
        values: { ':updatedAt': new Date().toISOString() },
      }
    : {
        set: ['#pinAddress = :pinAddress', '#updatedAt = :updatedAt'],
        names: { '#pinAddress': 'pinAddress', '#updatedAt': 'pinAddressUpdatedAt' },
        values: {
          ':pinAddress': Object.fromEntries(
            PIN_ADDRESS_FIELDS.filter((field) => address[field]).map((field) => [field, address[field]])
          ),
          ':updatedAt': new Date().toISOString(),
        },
      });
  await runTransition([update]);

  // A pin derived from the old address must not outlive it. Changing the
  // address leaves the pin to be re-added with "Add to map". Open requests
  // have no visible pin, so there is nothing to hide (false). If the hide
  // fails (null) the request has already changed; the admin list hides the
  // now-outdated pin the next time it loads (see attachMapPins), and the
  // caller is told so it can say so.
  const mapPinRemoved = statusOf(current) === 'handled'
    ? await projectPin(
        (client) => hideSeedShipmentPin(client, requestId, nextVersion),
        { endpoint: 'PUT /admin/requests/:id/pin-address', requestId, statusVersion: nextVersion, op: 'hide' }
      )
    : false;

  return { pinAddress: clearing ? null : { ...address }, mapPinRemoved };
}

/**
 * Hide a request's pin without changing its status. Bumps the version so the
 * hide outranks any pin write derived from the earlier state.
 * Returns true/false for whether a visible pin was hidden, or null if the
 * pin store failed.
 */
export async function removeSeedRequestMapPin(requestId) {
  const current = await requireSeedRequest(requestId);
  const { nextVersion, update } = versionedRequestUpdate(requestId, current, {
    set: ['#pinRemovedAt = :pinRemovedAt'],
    names: { '#pinRemovedAt': 'mapPinRemovedAt' },
    values: { ':pinRemovedAt': new Date().toISOString() },
  });
  await runTransition([update]);

  return projectPin(
    (client) => hideSeedShipmentPin(client, requestId, nextVersion),
    { endpoint: 'DELETE /admin/requests/:id/map-pin', requestId, statusVersion: nextVersion, op: 'hide' }
  );
}

/** Waitlist order: first come, first served, by when the request was made. Nothing else (donations included) counts. */
function waitlistOrder(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt))
    || String(a.requestId).localeCompare(String(b.requestId));
}

async function scanWaitlisted() {
  const items = await scanAll({
    TableName: getSeedRequestsTableName(),
    // A consistent scan sees every write made before it, so a request that
    // just joined (or rejoined) the waitlist is not passed over.
    ConsistentRead: true,
    FilterExpression: 'attribute_exists(createdAt) AND #status = :waitlisted',
    ExpressionAttributeNames: { '#status': 'requestStatus' },
    ExpressionAttributeValues: { ':waitlisted': 'waitlisted' },
  });
  return items.filter(isRequestRecord).sort(waitlistOrder);
}

/** The waitlist in release order (oldest first), each with its 1-based position. */
export async function listWaitlist() {
  const items = await scanWaitlisted();
  return items.map((item, index) => ({ ...toQueueItem(item), waitlistPosition: index + 1 }));
}

const RELEASE_ATTEMPTS = 3;

/**
 * Moves one waitlisted request into the open queue. Returns 'released',
 * 'left' (someone else released or cancelled it: it is no longer waiting) or
 * 'conflict' (it is still waiting, but kept changing under us).
 */
async function releaseOne(listed, cognitoSub) {
  let item = listed;
  for (let attempt = 0; attempt < RELEASE_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      // The scan or our last read was stale: re-read before trying again.
      item = await getSeedRequest(listed.requestId);
      if (!item || statusOf(item) !== 'waitlisted') return { outcome: 'left' };
    }
    const releasedAt = new Date().toISOString();
    const { update } = versionedRequestUpdate(item.requestId, item, {
      set: ['#status = :open', '#releasedAt = :releasedAt', '#releasedBy = :releasedBy'],
      names: { '#releasedAt': 'releasedFromWaitlistAt', '#releasedBy': 'releasedFromWaitlistByCognitoSub' },
      values: { ':open': 'open', ':releasedAt': releasedAt, ':releasedBy': cognitoSub },
    });
    try {
      await runTransition([update]);
      return { outcome: 'released', releasedAt };
    } catch (err) {
      if (!(err instanceof SeedRequestTransitionError)) throw err;
    }
  }
  const latest = await getSeedRequest(listed.requestId);
  return { outcome: latest && statusOf(latest) === 'waitlisted' ? 'conflict' : 'left' };
}

/**
 * Releases waitlisted requests into the open queue, oldest first, up to and
 * including `throughId`. Naming the last request to release (rather than a
 * count) makes the call idempotent: a retry, or a second admin clicking at
 * the same time, releases nothing more once everything up to that request
 * has left the waitlist.
 *
 * Each release is its own versioned conditional write, in order, so the open
 * queue receives them in FIFO order. A request someone else released or
 * cancelled meanwhile is skipped, not overwritten. A request that is still
 * waiting but kept changing under us stops the batch there (`stoppedAt`):
 * nothing younger is released ahead of it, and `complete` is false. Retrying
 * with the same `throughId` carries on from it.
 *
 * If `throughId` has already left the waitlist (a retry after a partial
 * release, or another admin got there first), anything older that is still
 * waiting is released, so a retry finishes the batch instead of answering
 * that there is nothing to do.
 *
 * FIFO holds against everything the consistent scan saw. A request that
 * rejoins the waitlist (reopened from cancelled) while a batch is running
 * may be released after younger ones in that batch.
 *
 * @returns {{ released: Array<{id, releasedFromWaitlistAt}>, skipped: string[], throughWasWaitlisted: boolean,
 *   complete: boolean, stoppedAt: string|null, remaining: number }}
 */
export async function releaseWaitlist(throughId, cognitoSub) {
  const queue = await scanWaitlisted();
  let index = queue.findIndex((item) => item.requestId === throughId);
  const throughWasWaitlisted = index !== -1;
  if (!throughWasWaitlisted) {
    const through = await getSeedRequest(throughId);
    index = through?.waitlistedAt ? queue.findLastIndex((item) => waitlistOrder(item, through) < 0) : -1;
    if (index === -1) {
      // Nothing older than it is still waiting: the batch is done.
      return { released: [], skipped: [], throughWasWaitlisted, complete: true, stoppedAt: null, remaining: queue.length };
    }
  }
  if (index + 1 > MAX_WAITLIST_RELEASE) {
    throw new SeedRequestTransitionError(
      'TOO_MANY',
      `At most ${MAX_WAITLIST_RELEASE} requests can be released at once; ${throughId} is number ${index + 1} in line`
    );
  }

  const released = [];
  const skipped = [];
  let stoppedAt = null;
  for (const listed of queue.slice(0, index + 1)) {
    const result = await releaseOne(listed, cognitoSub);
    if (result.outcome === 'released') {
      released.push({ id: listed.requestId, releasedFromWaitlistAt: result.releasedAt });
    } else if (result.outcome === 'left') {
      skipped.push(listed.requestId);
    } else {
      stoppedAt = listed.requestId;
      break;
    }
  }

  log(stoppedAt ? 'warn' : 'info', stoppedAt
    ? 'Stopped releasing seed requests at one still waiting that kept changing'
    : 'Released seed requests from the waitlist', {
    endpoint: 'POST /admin/requests/waitlist/releases',
    throughId,
    released: released.length,
    skipped: skipped.length,
    stoppedAt,
    releasedByCognitoSub: cognitoSub,
  });

  return {
    released,
    skipped,
    throughWasWaitlisted,
    complete: stoppedAt === null,
    stoppedAt,
    remaining: queue.length - released.length - skipped.length,
  };
}
