import { z } from 'zod';
import { errorResponse } from '../services/pagination.mjs';
import { getCorrelationId } from '../services/http-handler.mjs';
import { normalizeAddress } from '../services/normalize-text.mjs';
import { parseMapLocation } from '../services/seed-shipment-pins.mjs';
import { SeedRequestTransitionError } from '../services/seed-request-admin.mjs';
import {
  MAX_HANDOUT_PACKETS,
  listSeedHandouts,
  recordSeedHandout,
  voidSeedHandout,
} from '../services/seed-handouts.mjs';

/**
 * Seed packets handed out in person with no request behind them
 * (services/seed-handouts.mjs). On the okra admin API, so the Admin-group
 * authorizer covers them; the operator MCP server reaches the same handlers.
 */

const idSchema = z.guid();
// Year 2000 on: catches a mistyped year such as 0206.
const day = z.iso.date().regex(/^2/);
const words = (max) => z.string().trim().min(1).max(max);
const optionalWords = (max) => z.string().trim().max(max).nullish().transform((value) => value || null);

const FIELD_MESSAGES = {
  id: 'id must be a UUID you generate, reused only to retry the same hand-out',
  handed_out_on: 'handed_out_on must be a date, like 2026-12-05',
  packets: `packets must be a whole number from 1 to ${MAX_HANDOUT_PACKETS}`,
  description: 'description is required: where the packets went, up to 200 characters',
  notes: 'notes must be a string of at most 1000 characters',
  city: 'city must be a string of at most 120 characters',
  region: 'region must be a string of at most 120 characters',
  country: 'country must be a two-letter country code',
};

// Strict: an unknown field (a recipient's name, say) is refused, not dropped.
const handoutSchema = z.strictObject({
  id: idSchema,
  handed_out_on: day,
  packets: z.int().min(1).max(MAX_HANDOUT_PACKETS),
  description: words(200),
  notes: optionalWords(1000),
  city: optionalWords(120),
  region: optionalWords(120),
  country: z.string().trim().regex(/^([A-Za-z]{2})?$/).nullish().transform((value) => value || null),
  map_location: z.unknown().optional(),
});

function invalid(message) {
  return errorResponse(400, 'INVALID_HANDOUT', message);
}

function parseHandout(raw) {
  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch {
    return { error: errorResponse(400, 'INVALID_BODY', 'Request body must be valid JSON') };
  }
  const parsed = handoutSchema.safeParse(body);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    if (issue.code === 'unrecognized_keys') return { error: invalid(`Unknown field: ${issue.keys.join(', ')}`) };
    return { error: invalid(FIELD_MESSAGES[issue.path[0]] ?? 'Request body must be a JSON object') };
  }
  const v = parsed.data;
  if (v.city ? !v.country : (v.region || v.country || v.map_location)) {
    return { error: invalid('A place needs both city and country; region and map_location are optional with them') };
  }
  const location = parseMapLocation(v.map_location);
  if (!location.ok) return { error: errorResponse(400, 'INVALID_MAP_LOCATION', location.message) };
  return {
    mapLocation: location.value,
    input: {
      id: v.id.toLowerCase(),
      handedOutOn: v.handed_out_on,
      packets: v.packets,
      description: v.description,
      notes: v.notes,
      place: v.city
        ? normalizeAddress({ city: v.city, ...(v.region ? { region: v.region } : {}), country: v.country })
        : null,
    },
  };
}

const ERROR_RESPONSES = {
  NOT_FOUND: [404, 'NOT_FOUND'],
  FUTURE_DATE: [400, 'INVALID_HANDOUT'],
  ID_REUSED: [409, 'HANDOUT_ID_REUSED'],
  BUSY: [409, 'CONFLICT'],
};

async function run(endpoint, ctx, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SeedRequestTransitionError && ERROR_RESPONSES[err.code]) {
      return errorResponse(...ERROR_RESPONSES[err.code], err.message);
    }
    console.error(JSON.stringify({
      level: 'error',
      message: err instanceof Error ? err.message : String(err),
      errorName: err instanceof Error ? err.name : 'UnknownError',
      endpoint,
      correlationId: getCorrelationId(ctx.event),
    }));
    return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }
}

function actorOf(ctx) {
  const cognitoSub = ctx.event.requestContext?.authorizer?.sub;
  return cognitoSub ? { cognitoSub, correlationId: getCorrelationId(ctx.event) } : null;
}

export function registerSeedHandoutAdminRoutes(app) {
  app.get('/seed-handouts', async (ctx) => {
    const { from, to } = ctx.event.queryStringParameters ?? {};
    if (!day.safeParse(from).success || !day.safeParse(to).success || from > to) {
      return errorResponse(400, 'INVALID_RANGE', 'from and to are required dates, like 2026-12-01, with from on or before to');
    }
    return run('GET /admin/seed-handouts', ctx, () => listSeedHandouts({ from, to }));
  });

  // 201 when recorded, 200 when the same hand-out was already recorded.
  app.post('/seed-handouts', async (ctx) => {
    const parsed = parseHandout(ctx.event.body);
    if (parsed.error) return parsed.error;
    const actor = actorOf(ctx);
    if (!actor) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('POST /admin/seed-handouts', ctx, async () => {
      const result = await recordSeedHandout(parsed.input, parsed.mapLocation, actor);
      return new Response(JSON.stringify(result), {
        status: result.created ? 201 : 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });

  app.post('/seed-handouts/:id/void', async (ctx) => {
    const id = idSchema.safeParse(ctx.params.id);
    if (!id.success) return errorResponse(404, 'NOT_FOUND', 'Seed hand-out not found');
    const actor = actorOf(ctx);
    if (!actor) return errorResponse(403, 'FORBIDDEN', 'Admin user not found');
    return run('POST /admin/seed-handouts/:id/void', ctx, () => voidSeedHandout(id.data.toLowerCase(), actor));
  });
}
