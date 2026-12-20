import { readiness } from '../services/seed-mailing.mjs';
import { errorResponse } from '../services/pagination.mjs';
import { parseMapLocation } from '../services/seed-shipment-pins.mjs';
import { normalizeAddress } from '../services/normalize-text.mjs';
import {
  SEED_REQUEST_STATUSES,
  MAX_WAITLIST_RELEASE,
  addSeedRequestMapPin,
  SeedRequestTransitionError,
  attachMapPins,
  cancelSeedRequest,
  listSeedRequests,
  listWaitlist,
  markSeedRequestHandled,
  releaseWaitlist,
  removeSeedRequestMapPin,
  reopenSeedRequest,
  setSeedRequestPinAddress,
} from '../services/seed-request-admin.mjs';
import { getCurrentSettings } from '../services/seed-fulfillment-settings.mjs';

const TRANSITION_TARGETS = ['handled', 'cancelled', 'open'];

function logError(err, endpoint, extra = {}) {
  console.error(JSON.stringify({
    level: 'error',
    message: err instanceof Error ? err.message : String(err),
    errorName: err instanceof Error ? err.name : 'UnknownError',
    endpoint,
    ...extra,
  }));
}

function parseReviewNotes(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.length > 1000) {
    return { ok: false, message: 'review_notes must be a string of at most 1000 characters' };
  }
  const trimmed = raw.trim();
  return { ok: true, value: trimmed || null };
}

const MAX_ACTUAL_COST_CENTS = 10_000;

/** Optional actual mailing cost recorded when a request is marked done (#455). */
function parseActualCost(raw, status) {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (status !== 'handled') {
    return { ok: false, message: 'actual_cost_cents can only be recorded when marking a request done' };
  }
  if (!Number.isSafeInteger(raw) || raw < 0 || raw > MAX_ACTUAL_COST_CENTS) {
    return { ok: false, message: `actual_cost_cents must be a whole number of cents from 0 to ${MAX_ACTUAL_COST_CENTS}` };
  }
  return { ok: true, value: raw };
}

function transitionErrorResponse(err) {
  if (err.code === 'NOT_FOUND') return errorResponse(404, 'NOT_FOUND', err.message);
  if (err.code === 'TOO_MANY') return errorResponse(400, 'TOO_MANY_TO_RELEASE', err.message);
  return errorResponse(409, 'INVALID_STATE', err.message);
}

const PIN_ADDRESS_LIMITS = { line1: 200, line2: 200, city: 120, region: 120, postalCode: 20 };

/**
 * Validate an in-person map address: `null` clears it, otherwise city and a
 * two-letter country are required. Returns { ok, value } / { ok: false, message }.
 */
function parsePinAddress(raw) {
  if (raw === null) return { ok: true, value: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'address must be an object, or null to clear it' };
  }
  const address = {};
  for (const [field, max] of Object.entries(PIN_ADDRESS_LIMITS)) {
    const value = raw[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || value.length > max) {
      return { ok: false, message: `address.${field} must be a string of at most ${max} characters` };
    }
    if (value.trim()) address[field] = value.trim();
  }
  if (!address.city) return { ok: false, message: 'address.city is required' };
  const country = typeof raw.country === 'string' ? raw.country.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(country)) {
    return { ok: false, message: 'address.country must be a two-letter country code' };
  }
  address.country = country;
  return { ok: true, value: normalizeAddress(address) };
}

export function registerSeedRequestAdminRoutes(app, { validateLimit, validatePage }) {
  app.get('/requests', async (ctx) => {
    const params = ctx.event?.queryStringParameters || {};
    const status = params.status;

    if (!status || !SEED_REQUEST_STATUSES.includes(status)) {
      return errorResponse(
        400,
        'INVALID_STATUS',
        `status query parameter is required. Must be one of: ${SEED_REQUEST_STATUSES.join(', ')}`
      );
    }

    const limitResult = validateLimit(params.limit);
    if (!limitResult.valid) return limitResult.response;
    const limit = limitResult.value;

    const pageResult = validatePage(params.page);
    if (!pageResult.valid) return pageResult.response;
    const page = pageResult.value;

    try {
      const all = await listSeedRequests(status);
      const total = all.length;
      const start = (page - 1) * limit;
      const data = await attachMapPins(all.slice(start, start + limit));
      return { data, total, page, limit, ...(status === 'open' ? { readiness: readiness(all) } : {}) };
    } catch (err) {
      logError(err, 'GET /admin/requests');
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  // The waitlist (#455) in release order, oldest first, with positions.
  app.get('/requests/waitlist', async () => {
    try {
      const [data, settings] = await Promise.all([listWaitlist(), getCurrentSettings()]);
      return { waitlistEnabled: settings.waitlistEnabled, total: data.length, data: await attachMapPins(data) };
    } catch (err) {
      logError(err, 'GET /admin/requests/waitlist');
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  // Release waitlisted requests into the open queue, oldest first, up to and
  // including `through_id`. Idempotent: a retry releases nothing more.
  app.post('/requests/waitlist/releases', async (ctx) => {
    let body;
    try {
      body = JSON.parse(ctx.event.body || '{}');
    } catch {
      return errorResponse(400, 'INVALID_BODY', 'Request body must be valid JSON');
    }
    const throughId = body?.through_id;
    if (typeof throughId !== 'string' || !throughId.trim() || throughId.length > 100) {
      return errorResponse(
        400,
        'INVALID_THROUGH_ID',
        `through_id is required: the id of the last waitlisted request to release (at most ${MAX_WAITLIST_RELEASE} at once)`
      );
    }
    const cognitoSub = ctx.event.requestContext?.authorizer?.sub;
    if (!cognitoSub) {
      return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    }
    try {
      return await releaseWaitlist(throughId.trim(), cognitoSub);
    } catch (err) {
      if (err instanceof SeedRequestTransitionError) return transitionErrorResponse(err);
      logError(err, 'POST /admin/requests/waitlist/releases', { throughId });
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  app.post('/requests/:id/statuses', async (ctx) => {
    const requestId = ctx.params.id;
    let body;
    try {
      body = JSON.parse(ctx.event.body || '{}');
    } catch {
      return errorResponse(400, 'INVALID_BODY', 'Request body must be valid JSON');
    }
    const { status, review_notes, map_location, actual_cost_cents } = body ?? {};

    if (!status || !TRANSITION_TARGETS.includes(status)) {
      return errorResponse(400, 'INVALID_ACTION', `status must be one of: ${TRANSITION_TARGETS.join(', ')}`);
    }

    const notesResult = parseReviewNotes(review_notes);
    if (!notesResult.ok) {
      return errorResponse(400, 'INVALID_REVIEW_NOTES', notesResult.message);
    }

    const mapLocationResult = parseMapLocation(map_location);
    if (!mapLocationResult.ok) {
      return errorResponse(400, 'INVALID_MAP_LOCATION', mapLocationResult.message);
    }

    const actualCostResult = parseActualCost(actual_cost_cents, status);
    if (!actualCostResult.ok) {
      return errorResponse(400, 'INVALID_ACTUAL_COST', actualCostResult.message);
    }

    const cognitoSub = ctx.event.requestContext?.authorizer?.sub;
    if (!cognitoSub) {
      return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    }

    try {
      if (status === 'handled') {
        return await markSeedRequestHandled(requestId, cognitoSub, notesResult.value, mapLocationResult.value, {
          actualCostCents: actualCostResult.value,
        });
      }
      if (status === 'cancelled') {
        return await cancelSeedRequest(requestId, cognitoSub, notesResult.value);
      }
      return await reopenSeedRequest(requestId, cognitoSub, notesResult.value);
    } catch (err) {
      if (err instanceof SeedRequestTransitionError) return transitionErrorResponse(err);
      logError(err, 'POST /admin/requests/:id/statuses', { requestId, targetStatus: status });
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  // Put a done request on the public map (e.g. one handled before pins
  // existed). Body: { map_location: { lat, lng } } at city level.
  app.post('/requests/:id/map-pin', async (ctx) => {
    const requestId = ctx.params.id;
    let body;
    try {
      body = JSON.parse(ctx.event.body || '{}');
    } catch {
      return errorResponse(400, 'INVALID_BODY', 'Request body must be valid JSON');
    }
    const mapLocationResult = parseMapLocation(body?.map_location);
    if (!mapLocationResult.ok) {
      return errorResponse(400, 'INVALID_MAP_LOCATION', mapLocationResult.message);
    }
    if (!mapLocationResult.value) {
      return errorResponse(400, 'INVALID_MAP_LOCATION', 'map_location is required');
    }

    try {
      const mapPin = await addSeedRequestMapPin(requestId, mapLocationResult.value);
      return { id: requestId, mapPin };
    } catch (err) {
      if (err instanceof SeedRequestTransitionError) return transitionErrorResponse(err);
      logError(err, 'POST /admin/requests/:id/map-pin', { requestId });
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  // Record where an in-person exchange happened so it can get an obscured
  // map pin. Body: { address: { city, region?, country, ... } } or { address: null }.
  app.put('/requests/:id/pin-address', async (ctx) => {
    const requestId = ctx.params.id;
    let body;
    try {
      body = JSON.parse(ctx.event.body || '{}');
    } catch {
      return errorResponse(400, 'INVALID_BODY', 'Request body must be valid JSON');
    }
    if (body?.address === undefined) {
      return errorResponse(400, 'INVALID_ADDRESS', 'address is required (use null to clear it)');
    }
    const addressResult = parsePinAddress(body.address);
    if (!addressResult.ok) {
      return errorResponse(400, 'INVALID_ADDRESS', addressResult.message);
    }

    try {
      const result = await setSeedRequestPinAddress(requestId, addressResult.value);
      return { id: requestId, ...result };
    } catch (err) {
      if (err instanceof SeedRequestTransitionError) return transitionErrorResponse(err);
      logError(err, 'PUT /admin/requests/:id/pin-address', { requestId });
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  // Take a request's "seeds sent" pin off the public map without changing the
  // request itself. Idempotent: removing a pin that isn't there is a 200.
  app.delete('/requests/:id/map-pin', async (ctx) => {
    const requestId = ctx.params.id;
    try {
      const removed = await removeSeedRequestMapPin(requestId);
      if (removed === null) {
        return errorResponse(500, 'INTERNAL_ERROR', 'Could not remove the map pin — try again');
      }
      return { id: requestId, mapPinRemoved: removed };
    } catch (err) {
      if (err instanceof SeedRequestTransitionError) return transitionErrorResponse(err);
      logError(err, 'DELETE /admin/requests/:id/map-pin', { requestId });
      return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });
}
