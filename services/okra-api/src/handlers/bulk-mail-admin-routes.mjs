import { TIERS } from '../services/seed-mailing.mjs';
import { uspsState } from '../services/mailing-list.mjs';
import { z } from 'zod';
import { errorResponse } from '../services/pagination.mjs';
import { parseMapLocation } from '../services/seed-shipment-pins.mjs';
import { SeedRequestTransitionError } from '../services/seed-request-admin.mjs';
import {
  mailOperations, saveMailSetting, importMailRows,
  BULK_MAIL_BATCH_STATUSES,
  MAX_BULK_MAIL_BATCH_SIZE,
  MAX_BULK_MAIL_COUNT,
  bulkMailBatchAddresses,
  cancelBulkMailBatch,
  closeBulkMailBatch,
  createBulkMailBatch,
  getBulkMailBatch,
  listBulkMailBatches,
  sendBulkMailBatch,
  updateBulkMailBatch,
} from '../services/bulk-mail-batches.mjs';

/**
 * Bulk mail batches (services/bulk-mail-batches.mjs): mail open seed requests
 * in partial batches. Track packets and envelopes, close to set aside the
 * oldest requests and export their addresses, then mark the batch sent.
 */

// Each call stops working after this long and reports `complete: false`;
// the function's timeout is 10s and one more request can be in flight.
const WORK_BUDGET_MS = 6000;
const MAX_SEND_IDS = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function logError(err, endpoint, extra = {}) {
  console.error(JSON.stringify({
    level: 'error',
    message: err instanceof Error ? err.message : String(err),
    errorName: err instanceof Error ? err.name : 'UnknownError',
    endpoint,
    ...extra,
  }));
}

function parseBody(ctx) {
  try {
    const body = JSON.parse(ctx.event.body || '{}');
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function optionalText(raw, field, max) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.length > max) {
    return { ok: false, message: `${field} must be a string of at most ${max} characters` };
  }
  return { ok: true, value: raw.trim() || null };
}

function optionalCount(raw, field, { min = 0, max = MAX_BULK_MAIL_COUNT } = {}) {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Number.isSafeInteger(raw) || raw < min || raw > max) {
    return { ok: false, message: `${field} must be a whole number from ${min} to ${max}` };
  }
  return { ok: true, value: raw };
}

/** Runs each parser in turn; the first failure is the 400. */
function parseFields(specs) {
  const out = {};
  for (const [key, result] of Object.entries(specs)) {
    if (!result.ok) return { error: errorResponse(400, 'INVALID_BULK_MAIL_INPUT', result.message) };
    out[key] = result.value;
  }
  return { values: out };
}

function adminSub(ctx) {
  return ctx.event.requestContext?.authorizer?.sub ?? null;
}

function pageOffset(ctx) {
  const value = ctx.event.queryStringParameters?.offset ?? '0';
  return /^\d{1,4}$/.test(value) && Number(value) <= MAX_BULK_MAIL_BATCH_SIZE ? Number(value) : null;
}

function batchIdParam(ctx) {
  const id = ctx.params.id;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

function transitionErrorResponse(err) {
  if (err.code === 'NOT_FOUND') return errorResponse(404, 'NOT_FOUND', err.message);
  if (err.code === 'INVALID_TIERS' || err.code === 'INVALID_COUNT' || err.code === 'NOTHING_TO_CLOSE' || err.code === 'TOO_MANY') {
    return errorResponse(400, err.code, err.message);
  }
  return errorResponse(409, 'INVALID_STATE', err.message);
}

async function run(endpoint, extra, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SeedRequestTransitionError) return transitionErrorResponse(err);
    logError(err, endpoint, extra);
    return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }
}

const text = z.string().trim().min(1).max(160);
const date = z.iso.date();
const amount = z.int().min(0).max(100000000);
const mailingSchema = z.strictObject({
  vendor: text, induction: date, postage_class: text, permit: text,
  rate_mills: amount, postage_cents: amount, service_cents: amount, nonprofit: z.boolean(),
});
const authorizationSchema = z.strictObject({
  application: z.string().regex(/^\d{1,20}$/).optional(), submitted: date.optional(),
  crid: z.string().regex(/^\d{1,15}$/), bmeu_zip: z.string().regex(/^\d{5}$/),
  number: text.optional(), approved: date.optional(), lastUsed: date.optional(),
}).refine((v) => Boolean(v.number) === Boolean(v.approved) && Boolean(v.application || v.number)
  && (!v.lastUsed || (v.approved && v.lastUsed >= v.approved)));
const address = z.strictObject({
  line1: text, line2: z.string().trim().max(160).default(''), city: text, region: z.string().regex(/^[A-Z]{2}$/).refine((region) => Boolean(uspsState(region))),
  postalCode: z.string().regex(/^\d{5}(-\d{4})?$/), country: z.literal('US'),
});
const result = z.strictObject({
  id: z.uuid(), seq: z.int().positive(), status: z.enum(['mailed', 'corrected', 'dropped', 'returned']),
  reason: text.optional(), address: address.optional(),
}).refine((r) => (r.status !== 'corrected' || r.address) && (!['dropped', 'returned'].includes(r.status) || r.reason));
const audit = z.strictObject({
  id: z.uuid(), quality: z.strictObject({ status: z.enum(['verified', 'suspect', 'bad']), source: text, date }),
});
const chunk = (schema) => z.strictObject({ rows: z.array(schema).min(1).max(50) })
  .refine(({ rows }) => new Set(rows.map((r) => r.id)).size === rows.length
    && (!rows[0]?.seq || new Set(rows.map((r) => r.seq)).size === rows.length));

export function registerBulkMailAdminRoutes(app) {
  app.get('/requests/bulk-mail/operations', (ctx) => {
    if (!adminSub(ctx)) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('GET mail operations', {}, mailOperations);
  });
  for (const [key, schema] of Object.entries({
    authorization: authorizationSchema,
    supplies: z.strictObject({ revision: z.int().positive(), envelopes: amount, sachets: amount, cards: amount }),
    audit: chunk(audit),
    ':id/results': chunk(result),
  })) {
    app.post('/requests/bulk-mail/' + key, (ctx) => {
      const sub = adminSub(ctx);
      if (!sub) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
      const batchId = key === ':id/results' ? batchIdParam(ctx) : null;
      const input = schema.safeParse(parseBody(ctx));
      if (!input.success || (key === ':id/results' && !batchId)) {
        return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Invalid mail fields or duplicate rows');
      }
      return run('POST mail ' + key, { batchId }, () => input.data.rows
        ? importMailRows(batchId, input.data.rows, sub)
        : saveMailSetting(key, input.data, sub));
    });
  }

  app.get('/requests/bulk-mail', async (ctx) => {
    const status = ctx.event?.queryStringParameters?.status;
    if (status !== undefined && status !== null && !BULK_MAIL_BATCH_STATUSES.includes(status)) {
      return errorResponse(400, 'INVALID_STATUS', `status must be one of: ${BULK_MAIL_BATCH_STATUSES.join(', ')}`);
    }
    return run('GET /admin/requests/bulk-mail', {}, async () => {
      const data = await listBulkMailBatches(status ?? undefined);
      return { data, total: data.length };
    });
  });

  app.post('/requests/bulk-mail', async (ctx) => {
    const body = parseBody(ctx);
    if (!body) return errorResponse(400, 'INVALID_BODY', 'Request body must be a JSON object');
    if (body.batch_id !== undefined && (typeof body.batch_id !== 'string' || !UUID.test(body.batch_id))) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'batch_id must be a UUID');
    }
    const parsed = parseFields({
      label: optionalText(body.label, 'label', 120),
      notes: optionalText(body.notes, 'notes', 1000),
      packetsPrepared: optionalCount(body.packets_prepared, 'packets_prepared'),
      envelopesPrepared: optionalCount(body.envelopes_prepared, 'envelopes_prepared'),
    });
    if (parsed.error) return parsed.error;
    const sub = adminSub(ctx);
    if (!sub) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('POST /admin/requests/bulk-mail', {}, async () => {
      const result = await createBulkMailBatch({ batchId: body.batch_id?.toLowerCase(), ...parsed.values }, sub);
      return new Response(JSON.stringify(result), {
        status: result.created ? 201 : 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });

  app.get('/requests/bulk-mail/:id', async (ctx) => {
    const batchId = batchIdParam(ctx);
    if (!batchId) return errorResponse(404, 'NOT_FOUND', 'Bulk mail batch not found');
    return run('GET /admin/requests/bulk-mail/:id', { batchId }, async () => {
      const offset = pageOffset(ctx);
      if (offset === null) return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Invalid offset');
      const { slots, ...detail } = await getBulkMailBatch(batchId, {
        offset, pending: ctx.event.queryStringParameters?.pending === 'true',
      });
      // Keep large batch reads within Lambda's synchronous response limit.
      if (ctx.event.queryStringParameters?.compact === 'true') {
        detail.requests = detail.requests.map((q) => ({
          id: q.id, name: q.name, requestStatus: q.requestStatus, createdAt: q.createdAt,
          fulfillmentMethod: q.fulfillmentMethod, shippingAddress: q.shippingAddress, pinVisibility: q.pinVisibility,
          addressCheck: { status: q.addressCheck?.status }, addressQuality: q.addressQuality, mailResult: q.mailResult,
        }));
      }
      // Bound even legacy records with large free-text or submission metadata.
      let bytes = 0;
      const limit = detail.requests.findIndex((q) => {
        bytes += Buffer.byteLength(JSON.stringify(JSON.stringify(q)));
        return bytes > 2 * 1024 * 1024;
      });
      if (limit > 0) {
        detail.nextOffset = offset + slots.indexOf(detail.requests[limit].id);
        detail.requests.length = limit;
      }
      return detail;
    });
  });

  // Record progress while preparing. Set a count (packets_prepared,
  // envelopes_prepared; safe to retry) or add to it (add_packets,
  // add_envelopes; negative to correct).
  app.patch('/requests/bulk-mail/:id', async (ctx) => {
    const batchId = batchIdParam(ctx);
    if (!batchId) return errorResponse(404, 'NOT_FOUND', 'Bulk mail batch not found');
    const body = parseBody(ctx);
    if (!body) return errorResponse(400, 'INVALID_BODY', 'Request body must be a JSON object');
    const parsed = parseFields({
      label: optionalText(body.label, 'label', 120),
      notes: optionalText(body.notes, 'notes', 1000),
      packetsPrepared: optionalCount(body.packets_prepared, 'packets_prepared'),
      envelopesPrepared: optionalCount(body.envelopes_prepared, 'envelopes_prepared'),
      addPackets: optionalCount(body.add_packets, 'add_packets', { min: -MAX_BULK_MAIL_COUNT }),
      addEnvelopes: optionalCount(body.add_envelopes, 'add_envelopes', { min: -MAX_BULK_MAIL_COUNT }),
    });
    if (parsed.error) return parsed.error;
    const v = parsed.values;
    if (v.packetsPrepared !== undefined && v.addPackets !== undefined) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Give packets_prepared or add_packets, not both');
    }
    if (v.envelopesPrepared !== undefined && v.addEnvelopes !== undefined) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Give envelopes_prepared or add_envelopes, not both');
    }
    if (Object.values(v).every((value) => value === undefined)) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Nothing to update');
    }
    return run('PATCH /admin/requests/bulk-mail/:id', { batchId }, () => updateBulkMailBatch(batchId, v));
  });

  // Set aside the oldest open mailed requests for this batch and freeze the
  // list. `count` defaults to the envelopes stuffed, else the packets.
  app.post('/requests/bulk-mail/:id/close', async (ctx) => {
    const batchId = batchIdParam(ctx);
    if (!batchId) return errorResponse(404, 'NOT_FOUND', 'Bulk mail batch not found');
    const body = parseBody(ctx);
    if (!body) return errorResponse(400, 'INVALID_BODY', 'Request body must be a JSON object');
    if (body.tiers !== undefined && (!Array.isArray(body.tiers) || !body.tiers.length ||
      body.tiers.some((tier) => !TIERS.includes(tier)) || new Set(body.tiers).size !== body.tiers.length)) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Choose distinct tiers from ' + TIERS.join(', '));
    }
    if (body.hold_flagged !== undefined && typeof body.hold_flagged !== 'boolean') {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'hold_flagged must be boolean');
    }
    const count = optionalCount(body.count, 'count', { min: 1, max: MAX_BULK_MAIL_BATCH_SIZE });
    if (!count.ok) return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', count.message);
    if (!adminSub(ctx)) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('POST /admin/requests/bulk-mail/:id/close', { batchId }, () =>
      closeBulkMailBatch(batchId, { count: count.value, hold: body.hold_flagged, tiers: body.tiers }, { deadline: Date.now() + WORK_BUDGET_MS }));
  });

  app.get('/requests/bulk-mail/:id/addresses', async (ctx) => {
    const batchId = batchIdParam(ctx);
    if (!batchId) return errorResponse(404, 'NOT_FOUND', 'Bulk mail batch not found');
    const offset = pageOffset(ctx);
    if (offset === null) return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Invalid offset');
    return run('GET /admin/requests/bulk-mail/:id/addresses', { batchId }, () => bulkMailBatchAddresses(batchId, offset, ctx.event.queryStringParameters?.revision));
  });

  // The batch was mailed: mark its open requests done. Optional request_ids
  // limits this call to some of them; map_locations gives their map pins.
  // finalize_only marks nothing and only completes a batch with none left.
  app.post('/requests/bulk-mail/:id/sends', async (ctx) => {
    const batchId = batchIdParam(ctx);
    if (!batchId) return errorResponse(404, 'NOT_FOUND', 'Bulk mail batch not found');
    const body = parseBody(ctx);
    if (!body) return errorResponse(400, 'INVALID_BODY', 'Request body must be a JSON object');

    if (body.finalize_only !== undefined && typeof body.finalize_only !== 'boolean') {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'finalize_only must be true or false');
    }
    if (body.record_missing_terms !== undefined && (typeof body.record_missing_terms !== 'boolean'
      || (body.record_missing_terms && (!body.mailing || body.request_ids || body.map_locations || body.finalize_only)))) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Record missing terms separately with mailing only');
    }
    const terms = mailingSchema.optional().safeParse(body.mailing);
    if (!terms.success) return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'Invalid mailing terms');
    const finalizeOnly = body.finalize_only === true;
    if (finalizeOnly && (body.request_ids !== undefined || body.map_locations !== undefined)) {
      return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', 'finalize_only marks nothing: give it without request_ids or map_locations');
    }
    let requestIds;
    if (body.request_ids !== undefined) {
      if (!Array.isArray(body.request_ids) || body.request_ids.length === 0 || body.request_ids.length > MAX_SEND_IDS
        || !body.request_ids.every((id) => typeof id === 'string' && UUID.test(id))) {
        return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', `request_ids must be 1 to ${MAX_SEND_IDS} request ids`);
      }
      requestIds = body.request_ids;
    }
    const mapLocations = {};
    if (body.map_locations !== undefined && body.map_locations !== null) {
      if (typeof body.map_locations !== 'object' || Array.isArray(body.map_locations)) {
        return errorResponse(400, 'INVALID_MAP_LOCATION', 'map_locations must be an object of request id → { lat, lng }');
      }
      const entries = Object.entries(body.map_locations);
      if (entries.length > MAX_SEND_IDS) {
        return errorResponse(400, 'INVALID_MAP_LOCATION', `At most ${MAX_SEND_IDS} map_locations at once`);
      }
      for (const [id, raw] of entries) {
        const parsed = parseMapLocation(raw);
        if (!parsed.ok) return errorResponse(400, 'INVALID_MAP_LOCATION', `${id}: ${parsed.message}`);
        if (parsed.value) mapLocations[id] = parsed.value;
      }
    }
    const sub = adminSub(ctx);
    if (!sub) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('POST /admin/requests/bulk-mail/:id/sends', { batchId }, () =>
      sendBulkMailBatch(batchId, sub, { requestIds, mapLocations, finalizeOnly, mailing: terms.data, recordMissing: body.record_missing_terms }, { deadline: Date.now() + WORK_BUDGET_MS }));
  });

  app.post('/requests/bulk-mail/:id/cancel', async (ctx) => {
    const batchId = batchIdParam(ctx);
    if (!batchId) return errorResponse(404, 'NOT_FOUND', 'Bulk mail batch not found');
    const body = parseBody(ctx);
    if (!body) return errorResponse(400, 'INVALID_BODY', 'Request body must be a JSON object');
    const reason = optionalText(body.reason, 'reason', 1000);
    if (!reason.ok) return errorResponse(400, 'INVALID_BULK_MAIL_INPUT', reason.message);
    const sub = adminSub(ctx);
    if (!sub) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('POST /admin/requests/bulk-mail/:id/cancel', { batchId }, () => cancelBulkMailBatch(batchId, sub, reason.value, { deadline: Date.now() + WORK_BUDGET_MS }));
  });
}
