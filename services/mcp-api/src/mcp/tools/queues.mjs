/**
 * Queue tools (area `queues`): the work that waits on the operator.
 *
 *  - Seed requests (okra admin API): mark done when the packet is sent, cancel,
 *    or reopen.
 *  - Okra photo submissions (okra admin API): approve or deny for the map.
 *  - API access requests (Good Roots Network API): approve or deny.
 *
 * These return what supporters wrote, including names and mailing addresses,
 * which is the point of the queue: the operator needs them to send seeds. The
 * tools are reached only with an operator's own key.
 */

import { z } from 'zod';
import { READ, WRITE, ToolError, guarded, uuid } from '../shared.mjs';
import { wantsMapPin } from '../seed-pins.mjs';
import { reviewSeedRequests } from '../seed-review.mjs';
import { ACTIVE_BULK_MAIL_STATUSES } from './bulk-mail.mjs';
import { pendingAcknowledgments } from './in-kind.mjs';
import { pendingDonationAcknowledgments } from './offline-donations.mjs';

const mapLocation = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  precision: z.enum(['city', 'nearby']).optional()
});

const notes = z.string().max(2000).optional().describe('Private note for the record.');

function setSeedRequestStatus(backends, id, body) {
  return backends.request('okra', { method: 'POST', path: `/requests/${id}/statuses`, body });
}

const OKRA_MAX_LIMIT = 100;

function fetchSeedRequestPage(backends, status, page, limit) {
  return backends.request('okra', { path: '/requests', query: { status, page, limit } });
}

/**
 * One page of seed requests in either order. The okra API sorts newest first
 * (seed-request-admin.mjs, listSeedRequests) and pages that list, so the oldest
 * requests are on its last pages. For `order: 'oldest'` this reads the total,
 * fetches the (at most two) newest-first pages that hold the wanted slice, and
 * reverses it. A request arriving between those reads can shift the slice by
 * one; the next call sees it.
 */
export async function seedRequestPage(backends, { status, page = 1, limit = 20, order = 'newest' }) {
  if (order === 'newest') {
    const out = await fetchSeedRequestPage(backends, status, page, limit);
    return { data: out.data ?? [], total: out.total ?? out.data?.length ?? 0, page, limit, order };
  }
  const head = await fetchSeedRequestPage(backends, status, 1, limit);
  const total = head.total ?? head.data?.length ?? 0;
  // Oldest-first page `page` is newest-first indices [start, end).
  const end = total - (page - 1) * limit;
  const start = Math.max(0, end - limit);
  if (end <= 0) return { data: [], total, page, limit, order };
  const firstPage = Math.floor(start / limit) + 1;
  const lastPage = Math.floor((end - 1) / limit) + 1;
  const pages = [];
  for (let p = firstPage; p <= lastPage; p += 1) {
    pages.push(p === 1 ? head : await fetchSeedRequestPage(backends, status, p, limit));
  }
  const rows = pages.flatMap((out) => out.data ?? []);
  const offset = start - (firstPage - 1) * limit;
  return { data: rows.slice(offset, offset + (end - start)).reverse(), total, page, limit, order };
}

/** A seed request by id, searched in the given statuses (newest first, a hundred at a time). */
async function findSeedRequest(backends, id, statuses) {
  for (const status of statuses) {
    for (let page = 1; ; page += 1) {
      const out = await fetchSeedRequestPage(backends, status, page, OKRA_MAX_LIMIT);
      const found = (out.data ?? []).find((r) => r.id === id);
      if (found) return found;
      if (page * OKRA_MAX_LIMIT >= (out.total ?? 0) || (out.data ?? []).length === 0) break;
    }
  }
  return null;
}

/** At most this many pages (of OKRA_MAX_LIMIT) are read for one review. */
export const REVIEW_MAX_PAGES = 50;

/**
 * Seed requests in `status` created since `since` (ISO), newest created first,
 * at most `cap`. The okra admin API lists open requests by createdAt but done
 * and cancelled ones by handledAt / cancelledAt (seed-request-admin.mjs,
 * sortKeyFor), so only the open list can stop at the first older request; the
 * others are read through (up to REVIEW_MAX_PAGES) and filtered.
 */
export async function seedRequestsSince(backends, status, since, cap) {
  const sortedByCreation = status === 'open';
  const rows = [];
  let scanLimited = false;
  read: for (let page = 1; ; page += 1) {
    const out = await fetchSeedRequestPage(backends, status, page, OKRA_MAX_LIMIT);
    const data = out.data ?? [];
    for (const row of data) {
      if ((row.createdAt ?? '') >= since) rows.push(row);
      else if (sortedByCreation) break read;
      if (sortedByCreation && rows.length > cap) break read;
    }
    if (data.length === 0 || page * OKRA_MAX_LIMIT >= (out.total ?? 0)) break;
    if (page >= REVIEW_MAX_PAGES) {
      scanLimited = true;
      break;
    }
  }
  rows.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  return { rows: rows.slice(0, cap), truncated: rows.length > cap, scanLimited };
}

/** What happened to a request's public pin, in words an agent can pass on. */
function pinOutcome(request, mapPin, located) {
  if (mapPin) {
    return { placed: true, pin: mapPin };
  }
  if (request && !wantsMapPin(request)) {
    return {
      placed: false,
      reason: request.fulfillmentMethod === 'mail'
        ? 'No pin: this requester was told they would not get one.'
        : 'No pin: an in-person exchange needs a map address (set it in the admin app) before it can be pinned.'
    };
  }
  return {
    placed: false,
    warning: located === false
      ? "Seeds are recorded as sent, but the requester's city could not be found on the map, so no pin was placed. " +
        'Call add_seed_request_map_pin with a map_location (city-level lat/lng) to add one.'
      : 'Seeds are recorded as sent, but no pin was placed. Call add_seed_request_map_pin to add one.'
  };
}

export function registerQueueTools(r, { backends, logger, locateSeedPin, scopes = [] }) {
  const okra = { backends, services: ['okra'] };
  const grn = { backends, services: ['grn'] };
  const seesFinance = scopes.includes('expenses:read') || scopes.includes('expenses:write');

  const beeStatus = z.enum(['pending', 'cut']);
  r.register(
    'list_donor_bees',
    {
      title: 'List donor bee signs',
      description: 'Acrylic garden signs by laser cutting status, oldest first. Verify names and prior cuts before making historical signs.',
      inputSchema: z.object({
        status: beeStatus.default('pending'),
        page: z.number().int().positive().default(1),
        limit: z.number().int().min(1).max(100).default(20)
      }),
      annotations: READ
    },
    guarded(async (query) => backends.request('okra', { path: '/donor-bees', query }), logger),
    okra
  );

  r.register(
    'set_donor_bee_status',
    {
      title: 'Update donor bee sign',
      description: 'Use the id from list_donor_bees. Mark cut only when the operator confirms laser cutting, or pending to reopen.',
      inputSchema: z.object({ id: uuid('donor bee'), status: beeStatus }),
      annotations: { ...WRITE, idempotentHint: true }
    },
    guarded(async ({ id, status }) => backends.request('okra', {
      method: 'POST', path: `/donor-bees/${id}/statuses`, body: { status }
    }), logger),
    okra
  );

  r.register(
    'whats_pending',
    {
      title: "What's pending",
      description:
        'What needs the operator: pending donor bees, open seed requests, bulk mail batches in progress, okra photos awaiting review, API access requests awaiting a decision, ' +
        'and, for a key with expenses access, in-kind and cash or check donors of $250 or more still owed a written acknowledgment (mark with acknowledge_in_kind_contribution or acknowledge_offline_donation). ' +
        'Counts plus the oldest few of each (the ones waiting longest). A service that cannot answer is reported, not fatal.',
      inputSchema: z.object({ preview: z.number().int().min(0).max(20).default(5).describe('Items of each kind to include.') }),
      annotations: READ
    },
    guarded(async ({ preview }) => {
      const take = (items) => (items ?? []).slice(0, preview);
      const checks = {
        // The okra API lists seed requests newest first; okra submissions and
        // API access requests come oldest first already.
        donor_bees: backends.has('okra')
          ? backends.request('okra', { path: '/donor-bees', query: { limit: Math.max(1, preview) } })
            .then((o) => ({ pending: o.total, oldest: take(o.data) }))
          : null,
        seed_requests: backends.has('okra')
          ? seedRequestPage(backends, { status: 'open', page: 1, limit: Math.max(preview, 1), order: 'oldest' })
            .then((o) => ({ open: o.total, oldest: take(o.data) }))
          : null,
        mail_operations: backends.has('okra')
          ? backends.request('okra', { path: '/requests/bulk-mail/operations' })
          : null,
        bulk_mail_batches: backends.has('okra')
          ? backends.request('okra', { path: '/requests/bulk-mail' })
            .then((o) => {
              // Includes a cancelled batch still releasing its requests.
              const active = (o.data ?? []).filter((b) => ACTIVE_BULK_MAIL_STATUSES.includes(b.status) || b.releaseRemaining > 0);
              return {
                in_progress: active.length,
                batches: take(active).map((b) => ({
                  id: b.id, label: b.label, status: b.status, packetsPrepared: b.packetsPrepared,
                  envelopesPrepared: b.envelopesPrepared, requestCount: b.requestCount
                }))
              };
            })
          : null,
        okra_submissions: backends.has('okra')
          ? backends.request('okra', { path: '/submissions', query: { status: 'pending' } })
            .then((o) => ({ pending: o.total ?? o.data?.length ?? 0, oldest: take(o.data) }))
          : null,
        api_access_requests: backends.has('grn')
          ? backends.request('grn', { path: '/admin/api-access-requests', query: { status: 'pending' } })
            .then((o) => ({ pending: o.total ?? o.items?.length ?? 0, oldest: take(o.items) }))
          : null,
        // Donor names and emails are finance data: only for keys that may read the ledger.
        in_kind_acknowledgments: backends.has('admin') && seesFinance
          ? pendingAcknowledgments(backends, { preview })
          : null,
        offline_donation_acknowledgments: backends.has('admin') && seesFinance
          ? pendingDonationAcknowledgments(backends, { preview })
          : null
      };
      const entries = Object.entries(checks).filter(([, p]) => p);
      const settled = await Promise.allSettled(entries.map(([, p]) => p));
      return Object.fromEntries(entries.map(([name], i) => [
        name,
        settled[i].status === 'fulfilled' ? settled[i].value : { error: settled[i].reason?.message ?? 'unavailable' }
      ]));
    }, logger),
    { backends, services: [] }
  );

  r.register(
    'list_seed_requests',
    {
      title: 'List seed requests',
      description:
        'Okra seed requests by status (open = waiting to be sent; waitlisted = on the optional waitlist, not yet committed), with name, how they want them (mail or in person), ' +
        'address, notes and map pin. Newest first by default; order "oldest" lists the ones waiting longest first. ' +
        'Open mail includes mailingAddress, mailingAddressSource, batchTier and duplicateOf (keeper ID if flagged). ' +
        'Each row also has addressCheck (whether the mailing address was found: verified, uncertain, mismatch, street_not_found, ' +
        'not_found; null until checked), source (where it came from: referrer, landing page, UTM tags, a hash and network ' +
        'of the IP, user agent; null for older requests) and heardAboutUs. For a fake/duplicate check use review_seed_requests.',
      inputSchema: z.object({
        status: z.enum(['open', 'handled', 'cancelled', 'waitlisted']).default('open'),
        order: z.enum(['newest', 'oldest']).default('newest'),
        page: z.number().int().min(1).default(1),
        limit: z.number().int().min(1).max(OKRA_MAX_LIMIT).default(20)
      }),
      annotations: READ
    },
    guarded(async ({ status, order, page, limit }) => seedRequestPage(backends, { status, order, page, limit }), logger),
    okra
  );

  r.register(
    'review_seed_requests',
    {
      title: 'Review seed requests for fakes',
      description:
        'Check a batch of seed requests for signs they are not from real people, and see where they came from. ' +
        'Looks at the requests created in the last `days` days: whether each mailing address was found (address check), ' +
        'the same email, street address or IP on several requests, many requests from one network, disposable email domains, ' +
        'and bursts of requests minutes apart. Returns counts, duplicate groups, a breakdown by referrer, UTM source, landing page, ' +
        'IP country, "heard about us", state, day and hour (UTC), and the flagged requests with their reasons. ' +
        'A flag is a reason to look, not proof: a household may ask twice, and a real address can fail the lookup. ' +
        'Requests made before source tracking have no IP or referrer data.',
      inputSchema: z.object({
        status: z.enum(['open', 'handled', 'cancelled', 'waitlisted']).default('open'),
        days: z.number().int().min(1).max(90).default(7),
        max_requests: z.number().int().min(1).max(2000).default(500)
      }),
      annotations: READ
    },
    guarded(async ({ status, days, max_requests: cap }) => {
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const { rows, truncated, scanLimited } = await seedRequestsSince(backends, status, since, cap);
      return {
        status,
        since,
        ...(truncated ? { truncated: `Only the newest ${cap} requests were reviewed; raise max_requests or lower days.` } : {}),
        ...(scanLimited
          ? { scanLimited: `Only the ${REVIEW_MAX_PAGES * OKRA_MAX_LIMIT} most recently ${status} requests were read; older ones made in the window may be missing.` }
          : {}),
        ...reviewSeedRequests(rows)
      };
    }, logger),
    okra
  );

  r.register(
    'mark_seed_request_done',
    {
      title: 'Mark a seed request done',
      description:
        'Record that the seeds were sent (or handed over). Counts the packet in the impact totals and, as the admin app does, ' +
        'puts a "seeds sent" pin on the public map when the requester may have one: their city is looked up (never their street, ' +
        'name or email) unless you pass map_location. The result\'s map_pin says whether a pin was placed; if not, it says why, ' +
        'and add_seed_request_map_pin can add one later.',
      inputSchema: z.object({
        id: uuid('seed request'),
        review_notes: notes,
        map_location: mapLocation.optional().describe('Optional: where to pin it. Omit to look up the requester\'s city.'),
        actual_cost_cents: z.number().int().min(0).max(10_000).optional()
          .describe('Optional: what mailing it actually cost, in cents, if known. Reports use it instead of the estimate.')
      }),
      annotations: WRITE
    },
    guarded(async ({ id, review_notes, map_location, actual_cost_cents }) => {
      let location = map_location;
      let located;
      let request = null;
      if (!location) {
        request = await findSeedRequest(backends, id, ['open']);
        if (request && wantsMapPin(request)) {
          location = (await locateSeedPin(request)) ?? undefined;
          located = Boolean(location);
        }
      }
      const result = await setSeedRequestStatus(backends, id, {
        status: 'handled', review_notes, map_location: location, actual_cost_cents
      });
      return { ...result, map_pin: pinOutcome(request, result.mapPin, located) };
    }, logger),
    okra
  );

  r.register(
    'add_seed_request_map_pin',
    {
      title: 'Add a seed request\'s map pin',
      description:
        'Put a done request on the public "seeds sent" map when it has no pin yet: one marked done before pins existed, ' +
        'or one whose city could not be found. Looks up the requester\'s city unless you pass map_location.',
      inputSchema: z.object({
        id: uuid('seed request'),
        map_location: mapLocation.optional().describe('Optional: where to pin it. Omit to look up the requester\'s city.')
      }),
      annotations: WRITE
    },
    guarded(async ({ id, map_location }) => {
      let location = map_location;
      if (!location) {
        const request = await findSeedRequest(backends, id, ['handled']);
        if (!request) throw new ToolError(`No done seed request ${id}. Only a request marked done can be pinned.`);
        if (request.mapPin) return { id, map_pin: { placed: true, pin: request.mapPin, note: 'It already had a pin.' } };
        if (!wantsMapPin(request)) return { id, map_pin: pinOutcome(request, null) };
        location = await locateSeedPin(request);
        if (!location) {
          throw new ToolError(
            "Could not find the requester's city on the map. Pass map_location (city-level lat/lng) to place the pin."
          );
        }
      }
      const result = await backends.request('okra', { method: 'POST', path: `/requests/${id}/map-pin`, body: { map_location: location } });
      if (!result.mapPin) {
        throw new ToolError('The request changed before the pin was added (it may have been reopened). List it again and retry.');
      }
      return { id, map_pin: { placed: true, pin: result.mapPin } };
    }, logger),
    okra
  );

  r.register(
    'cancel_seed_request',
    {
      title: 'Cancel a seed request',
      description: 'Close an open or waitlisted request without sending seeds (spam, duplicate, cannot ship there). Say why in the reason.',
      inputSchema: z.object({ id: uuid('seed request'), reason: notes }),
      annotations: WRITE
    },
    guarded(async ({ id, reason }) =>
      setSeedRequestStatus(backends, id, { status: 'cancelled', review_notes: reason }), logger),
    okra
  );

  r.register(
    'reopen_seed_request',
    {
      title: 'Reopen a seed request',
      description: 'Move a done or cancelled request back to open. Undoing "done" un-counts the packet and removes its map pin. A request cancelled from the waitlist goes back to its place on the waitlist instead.',
      inputSchema: z.object({ id: uuid('seed request'), review_notes: notes }),
      annotations: WRITE
    },
    guarded(async ({ id, review_notes }) =>
      setSeedRequestStatus(backends, id, { status: 'open', review_notes }), logger),
    okra
  );

  r.register(
    'list_seed_waitlist',
    {
      title: 'List the seed request waitlist',
      description:
        'The optional seed request waitlist (#455), in release order: first come, first served by when the request was made ' +
        '(donations never change the order). Each row has its waitlistPosition. waitlistEnabled says whether new mailed ' +
        'requests are joining it right now; turning it off keeps everyone already on it until released.',
      inputSchema: z.object({}),
      annotations: READ
    },
    guarded(async () => backends.request('okra', { path: '/requests/waitlist' }), logger),
    okra
  );

  r.register(
    'set_seed_waitlist_enabled',
    {
      title: 'Set the seed request waitlist',
      description: 'Choose whether new mailed requests join the waitlist. Existing requests are unchanged. A null total means the count was unavailable after the settings were confirmed.',
      inputSchema: z.object({ enabled: z.boolean() }),
      annotations: WRITE
    },
    guarded(async ({ enabled }) => {
      const path = '/settings/seed-fulfillment';
      const { settings } = await backends.request('okra', { path });
      const result = await backends.request('okra', {
        path,
        method: 'PUT',
        body: { expected_version: settings.version, waitlist_enabled: enabled }
      });
      // The write is confirmed. A slow or failed count must not prompt a retry.
      let total = null;
      try {
        const queue = await backends.request('okra', {
          path: '/requests/waitlist',
          abortSignal: AbortSignal.timeout(3000)
        });
        if (Number.isSafeInteger(queue?.total) && queue.total >= 0) total = queue.total;
      } catch (error) {
        logger?.warn?.(JSON.stringify({ level: 'WARN', msg: 'Seed waitlist count unavailable after settings update', error: error?.name }));
      }
      return {
        previousWaitlistEnabled: settings.waitlistEnabled,
        waitlistEnabled: result.settings.waitlistEnabled,
        changed: result.changed,
        total
      };
    }, logger),
    okra
  );

  r.register(
    'release_seed_waitlist',
    {
      title: 'Release waitlisted seed requests',
      description:
        'Move the oldest waitlisted requests into the open queue, in order, so they are sent through the usual flow. ' +
        'Give through_id (the last request to release, from list_seed_waitlist): retrying with the same id releases nothing more. ' +
        'If complete is false, the batch stopped at stoppedAt, an older request that is still waiting but was being changed; ' +
        'nothing behind it was released, and retrying with the same through_id carries on. ' +
        'Or give count to release the next N; the result says which id that was. At most 100 at once.',
      inputSchema: z.object({
        through_id: uuid('last waitlisted seed request to release').optional(),
        count: z.number().int().min(1).max(100).optional()
      }),
      annotations: WRITE
    },
    guarded(async ({ through_id, count }) => {
      if (Boolean(through_id) === Boolean(count)) throw new ToolError('Give either through_id or count.');
      let throughId = through_id;
      if (!throughId) {
        const waitlist = await backends.request('okra', { path: '/requests/waitlist' });
        const rows = waitlist.data ?? [];
        if (rows.length === 0) return { released: [], skipped: [], complete: true, stoppedAt: null, remaining: 0, note: 'The waitlist is empty.' };
        throughId = rows[Math.min(count, rows.length) - 1].id;
      }
      const result = await backends.request('okra', {
        method: 'POST',
        path: '/requests/waitlist/releases',
        body: { through_id: throughId }
      });
      return { ...result, throughId };
    }, logger),
    okra
  );

  r.register(
    'list_okra_submissions',
    {
      title: 'List okra submissions',
      description: 'Okra photo submissions for the map. status "pending" (default) is the review queue: awaiting review with a processed photo.',
      inputSchema: z.object({
        status: z.enum(['pending', 'pending_review', 'approved', 'denied']).default('pending')
      }),
      annotations: READ
    },
    guarded(async ({ status }) => backends.request('okra', { path: '/submissions', query: { status } }), logger),
    okra
  );

  r.register(
    'review_okra_submission',
    {
      title: 'Approve or deny an okra submission',
      description:
        'Approve a submission onto the public map, or deny it with a reason. ' +
        'When it has a pending edit, pass target_edit_id to decide that edit.',
      inputSchema: z.object({
        id: uuid('submission'),
        decision: z.enum(['approved', 'denied']),
        reason: z.enum(['spam', 'invalid_location', 'inappropriate', 'other']).optional().describe('Required to deny.'),
        review_notes: notes,
        target_edit_id: z.uuid().optional()
      }),
      annotations: WRITE
    },
    guarded(async ({ id, decision, reason, review_notes, target_edit_id }) =>
      backends.request('okra', {
        method: 'POST',
        path: `/submissions/${id}/statuses`,
        body: { status: decision, reason, review_notes, target_edit_id }
      }), logger),
    okra
  );

  r.register(
    'list_api_access_requests',
    {
      title: 'List API access requests',
      description: 'Good Roots Network API access requests: who asked, for which integration, and why.',
      inputSchema: z.object({ status: z.enum(['pending', 'approved', 'denied']).default('pending') }),
      annotations: READ
    },
    guarded(async ({ status }) =>
      backends.request('grn', { path: '/admin/api-access-requests', query: { status } }), logger),
    grn
  );

  r.register(
    'decide_api_access_request',
    {
      title: 'Approve or deny an API access request',
      description: 'Approve (grants the grower API access) or deny an API access request, with an optional note the requester sees.',
      inputSchema: z.object({
        id: uuid('API access request'),
        decision: z.enum(['approve', 'deny']),
        note: z.string().max(1000).optional()
      }),
      annotations: WRITE
    },
    guarded(async ({ id, decision, note }) =>
      backends.request('grn', {
        method: 'POST',
        path: `/admin/api-access-requests/${id}/${decision}`,
        body: note?.trim() ? { note: note.trim() } : {}
      }), logger),
    grn
  );
}
