import { isDeepStrictEqual } from 'node:util';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  SEED_PACKETS_SENT_COUNTER_KEY,
  SeedRequestTransitionError,
  attachMapPins,
  isConditionFailure,
  packetCounterUpdate,
  projectPin,
  scanAll,
} from './seed-request-admin.mjs';
import { buildSeedShipmentPin, hideSeedShipmentPin, upsertSeedShipmentPin } from './seed-shipment-pins.mjs';
import { getCurrentSettings } from './seed-fulfillment-settings.mjs';
import { localDate } from './zoned-time.mjs';

/**
 * Seed packets handed out in person with no request behind them: a market
 * table, an event, a neighbour.
 *
 * They count as packets distributed. They are not seed requests, so they never
 * appear in the queue, in requests received or fulfilled, or in mailing cost.
 *
 * Storage: records live in the seed requests table under `seed-handout#<id>`
 * keys, like bulk mail batches and settings. They have no `createdAt`, so
 * every scan for requests (which filters on it) passes them over. The record
 * and the packet counters change in one transaction, so a retry can't count
 * twice.
 *
 * A record is immutable once saved, and voided rather than deleted. A
 * correction voids the original and records a new id.
 *
 * With a city, a hand-out can have the same anonymous city-level pin an
 * in-person request gets. The pin row is keyed by the record's table key and
 * versioned like a request's: recording is version 1, voiding is version 2, so
 * a late pin write can't outlive a void.
 */

export const MAX_HANDOUT_PACKETS = 10_000;
export const SEED_PACKETS_HANDED_OUT_COUNTER_KEY = 'stats#seed-packets-handed-out';

const KEY_PREFIX = 'seed-handout#';
const ENTITY_TYPE = 'seed_handout';
const RECORDED_VERSION = 1;
const VOIDED_VERSION = 2;
const WRITE_ATTEMPTS = 3;

const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

function tableName() {
  const name = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!name) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  return name;
}

const keyOf = (id) => `${KEY_PREFIX}${id}`;

function logInfo(message, extra) {
  console.info(JSON.stringify({ level: 'info', message, ...extra }));
}

function toHandout(item) {
  return {
    id: item.handoutId,
    handedOutOn: item.handedOutOn,
    packets: item.packets,
    description: item.description,
    notes: item.notes ?? null,
    city: item.place?.city ?? null,
    region: item.place?.region ?? null,
    country: item.place?.country ?? null,
    recordedAt: item.recordedAt,
    voidedAt: item.voidedAt ?? null,
  };
}

async function getItem(key) {
  const out = await dynamo.send(new GetCommand({ TableName: tableName(), Key: { requestId: key }, ConsistentRead: true }));
  return out.Item ?? null;
}

const contentOf = (item) => [item.handedOutOn, item.packets, item.description, item.notes ?? null, item.place ?? null];

/** Adds `packets` (negative to take away) to the all-time total and to the hand-out part of it. */
function countPackets(packets, at) {
  return [SEED_PACKETS_SENT_COUNTER_KEY, SEED_PACKETS_HANDED_OUT_COUNTER_KEY]
    .map((key) => packetCounterUpdate(packets, at, key));
}

/**
 * Runs a transaction. True when it committed; false when `settled()` finds
 * that another call already made this change. A transaction can also be
 * cancelled only because another one held a counter, so then it is retried.
 */
async function commit(transactItems, settled) {
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    try {
      await dynamo.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return true;
    } catch (err) {
      if (!isConditionFailure(err)) throw err;
      if (await settled()) return false;
      if (attempt < WRITE_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
  throw new SeedRequestTransitionError('BUSY', 'The packet count was being changed at the same time. Nothing was saved; try again');
}

/** A hand-out in the shape the request pin code reads: an in-person exchange with a city-level address. */
function asPinSource(item) {
  return {
    requestId: item.requestId,
    fulfillmentMethod: 'in_person',
    pinAddress: item.place,
    requestStatus: item.voidedAt ? 'cancelled' : 'handled',
  };
}

/**
 * Adds `mapPin` to each hand-out: { locality, country }, or null for no pin.
 * It is left out when the pin store can't be read. A pin that outlived a void
 * (its removal failed) is hidden on the way, as for requests.
 */
async function withMapPins(items) {
  const placed = items.filter((item) => item.place);
  const checked = await attachMapPins(placed.map((item) => ({
    id: item.requestId,
    requestStatus: asPinSource(item).requestStatus,
    pinVisibility: 'anonymous',
    statusVersion: item.voidedAt ? VOIDED_VERSION : RECORDED_VERSION,
  })));
  const pins = new Map(checked.map((row) => [row.id, row.mapPin]));
  return items.map((item) => ({ ...toHandout(item), mapPin: item.place ? pins.get(item.requestId) : null }));
}

async function placePin(item, mapLocation, context) {
  // Noon UTC falls on the same calendar day in the Americas; only the month is public.
  const pin = buildSeedShipmentPin(asPinSource(item), mapLocation, `${item.handedOutOn}T12:00:00.000Z`, RECORDED_VERSION);
  if (pin) await projectPin((client) => upsertSeedShipmentPin(client, pin), { ...context, op: 'show' });
}

/**
 * Records a hand-out. Replaying an id with the same details returns the saved
 * record (`created: false`) and counts nothing more; different details are
 * refused. `mapLocation` is not part of the details: it only places the pin,
 * so a replay can add a pin that failed or wasn't located the first time.
 *
 * @param {{ id: string, handedOutOn: string, packets: number, description: string, notes: string|null,
 *   place: { city: string, region?: string, country: string }|null }} input validated input
 */
export async function recordSeedHandout(input, mapLocation, { cognitoSub, correlationId, now = new Date() }) {
  const { budgetTimeZone } = await getCurrentSettings();
  if (input.handedOutOn > localDate(now, budgetTimeZone)) {
    throw new SeedRequestTransitionError('FUTURE_DATE', 'handed_out_on cannot be in the future');
  }
  const recordedAt = now.toISOString();
  const item = {
    requestId: keyOf(input.id),
    entityType: ENTITY_TYPE,
    handoutId: input.id,
    handedOutOn: input.handedOutOn,
    packets: input.packets,
    description: input.description,
    notes: input.notes,
    place: input.place,
    recordedAt,
    recordedByCognitoSub: cognitoSub,
  };
  let saved = item;
  const created = await commit([
    { Put: { TableName: tableName(), Item: item, ConditionExpression: 'attribute_not_exists(requestId)' } },
    ...countPackets(input.packets, recordedAt),
  ], async () => {
    const existing = await getItem(item.requestId);
    if (existing) saved = existing;
    return existing !== null;
  });
  if (!created && !isDeepStrictEqual(contentOf(saved), contentOf(item))) {
    throw new SeedRequestTransitionError(
      'ID_REUSED',
      'That id is already used by a hand-out with different details. Use a new id for a new hand-out; to correct one, void it and record a new id'
    );
  }

  const context = { endpoint: 'POST /admin/seed-handouts', handoutId: input.id, correlationId };
  if (created) logInfo('Seed hand-out recorded', { ...context, packets: input.packets, recordedByCognitoSub: cognitoSub });
  if (mapLocation && !saved.voidedAt) await placePin(saved, mapLocation, context);
  const [handout] = await withMapPins([saved]);
  return { created, handout };
}

/** Voids a hand-out: un-counts its packets and removes its pin, keeping the record. Safe to repeat. */
export async function voidSeedHandout(id, { cognitoSub, correlationId, now = new Date() }) {
  const key = keyOf(id);
  let current = await getItem(key);
  if (!current) throw new SeedRequestTransitionError('NOT_FOUND', 'Seed hand-out not found');

  const context = { endpoint: 'POST /admin/seed-handouts/:id/void', handoutId: id, correlationId };
  if (!current.voidedAt) {
    const voidedAt = now.toISOString();
    const voided = await commit([
      {
        Update: {
          TableName: tableName(),
          Key: { requestId: key },
          UpdateExpression: 'SET #voidedAt = :voidedAt, #voidedBy = :voidedBy',
          ConditionExpression: 'attribute_exists(requestId) AND attribute_not_exists(#voidedAt)',
          ExpressionAttributeNames: { '#voidedAt': 'voidedAt', '#voidedBy': 'voidedByCognitoSub' },
          ExpressionAttributeValues: { ':voidedAt': voidedAt, ':voidedBy': cognitoSub },
        },
      },
      ...countPackets(-current.packets, voidedAt),
    ], async () => {
      const latest = await getItem(key);
      if (latest?.voidedAt) current = latest;
      return Boolean(latest?.voidedAt);
    });
    if (voided) {
      current = { ...current, voidedAt };
      logInfo('Seed hand-out voided', { ...context, packets: current.packets, voidedByCognitoSub: cognitoSub });
    }
  }

  // Also on a replay, so a removal that failed the first time is finished. The
  // tombstone it writes blocks a pin write that is still in flight.
  if (current.place) {
    await projectPin((client) => hideSeedShipmentPin(client, key, VOIDED_VERSION), { ...context, op: 'hide' });
  }
  const [handout] = await withMapPins([current]);
  return { handout };
}

async function scanHandouts() {
  const items = await scanAll({
    TableName: tableName(),
    ConsistentRead: true,
    FilterExpression: 'begins_with(requestId, :prefix)',
    ExpressionAttributeValues: { ':prefix': KEY_PREFIX },
  });
  return items.filter((item) => item.entityType === ENTITY_TYPE);
}

/** Hand-outs from `from` to `to` (inclusive dates), newest first, voided ones included. `activePackets` leaves those out. */
export async function listSeedHandouts({ from, to }) {
  const items = (await scanHandouts())
    .filter((item) => item.handedOutOn >= from && item.handedOutOn <= to)
    .sort((a, b) => b.handedOutOn.localeCompare(a.handedOutOn) || b.recordedAt.localeCompare(a.recordedAt));
  const active = items.filter((item) => !item.voidedAt);
  return {
    from,
    to,
    data: await withMapPins(items),
    total: items.length,
    activeHandouts: active.length,
    activePackets: active.reduce((sum, item) => sum + item.packets, 0),
  };
}

/** Active hand-outs for reports: the day and the packets, nothing else. */
export async function loadActiveHandouts() {
  return (await scanHandouts())
    .filter((item) => !item.voidedAt)
    .map(({ handedOutOn, packets }) => ({ handedOutOn, packets }));
}

/** All-time packets distributed (done requests plus hand-outs), and the hand-out part of it. */
export async function getSeedPacketCounts() {
  const [sent, handedOut] = await Promise.all([
    getItem(SEED_PACKETS_SENT_COUNTER_KEY),
    getItem(SEED_PACKETS_HANDED_OUT_COUNTER_KEY),
  ]);
  return { distributed: Number(sent?.count ?? 0), handedOut: Number(handedOut?.count ?? 0) };
}
