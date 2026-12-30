/**
 * Seed hand-out tools (area `queues`): packets given out in person with no
 * seed request behind them (okra admin API,
 * services/okra-api/src/services/seed-handouts.mjs). They count as packets
 * distributed, never as requests or mailing cost.
 */

import { z } from 'zod';
import { DESTRUCTIVE, READ, WRITE, ToolError, guarded } from '../shared.mjs';

const path = '/seed-handouts';
const day = (what) => z.iso.date().describe(`${what} (YYYY-MM-DD).`);
const words = (max) => z.string().trim().min(1).max(max);

/** What happened to the hand-out's public pin, in words an agent can pass on. */
function pinOutcome({ city, mapPin, voidedAt }, located) {
  if (voidedAt || !city) return { placed: false, reason: voidedAt ? 'No pin: this hand-out is voided.' : 'No pin: no city was given.' };
  if (mapPin) return { placed: true, pin: mapPin };
  return {
    placed: false,
    warning: 'The packets are counted, but ' +
      (located ? 'the map pin could not be confirmed. ' : 'the city could not be found on the map, so no pin was placed. ') +
      'Call record_seed_handout again with the same id and details' +
      (located ? ' to retry it.' : ' plus map_location (city-level lat/lng) to add it.')
  };
}

export function registerSeedHandoutTools(r, { backends, logger, locateSeedPin }) {
  const okra = { backends, services: ['okra'] };

  r.register('list_seed_handouts', {
    title: 'List seed hand-outs',
    description: 'Seed packets handed out in person with no seed request, in an inclusive date range, newest first. ' +
      'activePackets totals the packets, leaving out voided hand-outs.',
    inputSchema: z.strictObject({
      from: day('First day'),
      to: day('Last day'),
      status: z.enum(['active', 'voided', 'all']).default('active')
    }),
    annotations: READ
  }, guarded(async ({ from, to, status }) => {
    if (from > to) throw new ToolError('from must be on or before to.');
    const out = await backends.request('okra', { path, query: { from, to } });
    const handouts = out.data.filter((h) => status === 'all' || (status === 'voided') === Boolean(h.voidedAt));
    return { from, to, handouts, activeHandouts: out.activeHandouts, activePackets: out.activePackets };
  }, logger), okra);

  r.register('record_seed_handout', {
    title: 'Record a seed hand-out',
    description: 'Record seed packets the operator handed out in person with no seed request: a market table, an event, a neighbour. ' +
      'Counts them as packets distributed, not as requests or mailing cost. If the person filed a seed request, use ' +
      'mark_seed_request_done instead, or the packet is counted twice. Generate a fresh UUID for each hand-out and retry with the ' +
      'same UUID and identical details. Records are immutable: to correct one, void it and record a new UUID. With a city, an ' +
      'anonymous city-level pin goes on the public map; map_pin in the result says whether it did. ' +
      'Do not put recipients\' names or contact details in any field.',
    inputSchema: z.strictObject({
      id: z.guid().describe('Fresh UUID per hand-out. Reuse only for retries.'),
      handed_out_on: day('Day the packets were handed out, today or earlier'),
      packets: z.number().int().min(1).max(10_000).describe('How many packets were handed out.'),
      description: words(200).describe('Where, or to what kind of group, e.g. "Farmers market table, McKinney". No personal details.'),
      notes: words(1000).optional().describe('Private note for the record. No personal details.'),
      city: words(120).optional().describe('City, to place it on the public map.'),
      region: words(120).optional().describe('State or province. Only with city.'),
      country: z.string().regex(/^[A-Za-z]{2}$/).optional().describe('Two-letter code. Only with city; US when omitted.'),
      map_location: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional()
        .describe('Optional, only with city: where to pin it. Omit to look the city up.')
    }),
    annotations: { ...WRITE, idempotentHint: true }
  }, guarded(async ({ map_location, country, ...input }) => {
    if (!input.city && (input.region || country || map_location)) {
      throw new ToolError('Give city as well as region, country or map_location.');
    }
    const place = input.city ? { city: input.city, region: input.region, country: country ?? 'US' } : null;
    const location = map_location ?? (place
      ? await locateSeedPin({ fulfillmentMethod: 'in_person', pinAddress: place, pinVisibility: 'anonymous' })
      : null);
    const out = await backends.request('okra', {
      method: 'POST',
      path,
      body: { ...input, country: place?.country, map_location: location ?? undefined }
    });
    return {
      ...out,
      map_pin: pinOutcome(out.handout, Boolean(location)),
      ...(out.handout.voidedAt ? { note: 'This id was already recorded and then voided, so nothing is counted. Record it again with a new UUID.' } : {})
    };
  }, logger), okra);

  r.register('void_seed_handout', {
    title: 'Void a seed hand-out',
    description: 'Permanently void a confirmed hand-out by ID. It stays in history, but its packets leave the totals and its map pin comes down. ' +
      'Safe to repeat. Corrections need a separate record_seed_handout call with a new UUID.',
    inputSchema: z.strictObject({ id: z.guid().describe('Hand-out UUID from list_seed_handouts.') }),
    annotations: DESTRUCTIVE
  }, guarded(async ({ id }) => {
    const out = await backends.request('okra', { method: 'POST', path: `${path}/${id}/void`, body: {} });
    return {
      ...out,
      ...(out.handout.city && out.handout.mapPin !== null
        ? { warning: 'The packets are un-counted, but the map pin could not be confirmed removed. Call void_seed_handout again to retry it.' }
        : {})
    };
  }, logger), okra);
}
