/**
 * Bulk mail tools (area `queues`): mailing open seed requests in partial
 * batches (okra admin API, services/okra-api/src/services/bulk-mail-batches.mjs).
 *
 *   record_bulk_mail_progress  "I have 500 in seed packets", "300 are in envelopes"
 *   close_bulk_mail_batch      "I'm done with this batch": sets aside the oldest
 *                              open mailed requests and exports their addresses
 *   mark_bulk_mail_batch_sent  "It's sent": only now are those requests marked done
 *
 * Closing and sending are done by the okra API a few seconds at a time; these
 * tools call it again until it finishes or this request's own time runs out,
 * and then say to call them again (both are safe to repeat).
 *
 * The address export holds names and mailing addresses: the operator needs
 * them for the labels, and these tools are reached only with an operator's key.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DESTRUCTIVE, READ, WRITE, ToolError, guarded } from '../shared.mjs';
import { wantsMapPin } from '../seed-pins.mjs';

/** Stop starting new okra calls after this long; API Gateway gives the whole request 29s. */
export const WORK_BUDGET_MS = 15_000;
/**
 * Stop starting map lookups after this long. A lookup is bounded (seed-pins.mjs:
 * at most two steps of LOOKUP_TIMEOUT_MS), and an okra call takes at most 10s,
 * so the last lookup and the call after it still end inside 29s.
 */
export const GEOCODE_BUDGET_MS = 12_000;
const SEND_CHUNK = 20;
const ACTIVE = ['preparing', 'closing', 'ready', 'sending'];

const batchId = z.uuid().optional()
  .describe('The batch id. Omit to use the one batch in progress at that stage (an error lists them if there are several).');

const count = (what) => z.number().int().min(0).max(100_000).optional().describe(what);
const delta = (what) => z.number().int().min(-100_000).max(100_000).optional().describe(what);

function listBatches(backends, status) {
  return backends.request('okra', { path: '/requests/bulk-mail', query: { status } }).then((o) => o.data ?? []);
}

/** A short line per batch, for lists and "which one?" errors. */
function summary(batch) {
  return {
    id: batch.id,
    label: batch.label,
    status: batch.status,
    packetsPrepared: batch.packetsPrepared,
    envelopesPrepared: batch.envelopesPrepared,
    requestCount: batch.requestCount,
    targetCount: batch.targetCount,
    shortfall: batch.shortfall,
    sentCount: batch.sentCount,
    releaseRemaining: batch.releaseRemaining ?? null,
    openedAt: batch.openedAt,
    readyAt: batch.readyAt,
    sentAt: batch.sentAt
  };
}

/** The batch to act on: the given id, or the only active one in `statuses`. Null when there is none. */
async function resolveBatch(backends, id, statuses, action) {
  if (id) return id;
  const all = await listBatches(backends);
  const candidates = all.filter((b) => statuses.includes(b.status));
  if (candidates.length === 1) return candidates[0].id;
  if (candidates.length === 0) return null;
  throw new ToolError(
    `More than one batch could be ${action}; pass batch_id. ` +
    JSON.stringify(candidates.map((b) => ({ id: b.id, label: b.label, status: b.status, openedAt: b.openedAt })))
  );
}

/**
 * The batch's mailing list for a nonprofit mail shop: CSV (Seq, Record ID,
 * Full Name, First Name, Last Name, Address 1, Address 2, City, State, ZIP,
 * ZIP+4) with a file name to save it under, rows to fix, and notes for the shop.
 */
async function exportAddresses(backends, id) {
  const out = await backends.request('okra', { path: `/requests/bulk-mail/${id}/addresses` });
  return {
    batch: summary(out.batch),
    pieces: out.total,
    filename: out.filename,
    csv: out.csv,
    issues: out.issues ?? [],
    excluded: out.excluded ?? [],
    notes: out.notes ?? [],
    howToUse:
      'Save csv as filename and give it to the mail shop. Each row is one piece, oldest request first; Record ID matches ' +
      'it back to the request. ZIPs are text: if the file is opened and re-saved in a spreadsheet, keep the ZIP columns as text ' +
      'so leading zeros survive. The shop will still standardise (CASS), forward-update (NCOA) and presort the list. ' +
      'Rows in issues may need fixing first.'
  };
}

export function registerBulkMailTools(r, { backends, logger, locateSeedPin, now = () => Date.now() }) {
  const okra = { backends, services: ['okra'] };

  r.register(
    'list_bulk_mail_batches',
    {
      title: 'List bulk mail batches',
      description:
        'Batches of seed requests being mailed together, newest first: how many seed packets and envelopes are ready, ' +
        'how many requests each holds and where it stands (preparing, closing, ready to mail, sending, sent, cancelled). ' +
        'Omit status for every batch.',
      inputSchema: z.object({
        status: z.enum(['preparing', 'closing', 'ready', 'sending', 'sent', 'cancelled']).optional()
      }),
      annotations: READ
    },
    guarded(async ({ status }) => {
      const data = await listBatches(backends, status);
      return { total: data.length, batches: data.map(summary) };
    }, logger),
    okra
  );

  r.register(
    'get_bulk_mail_batch',
    {
      title: 'Get a bulk mail batch',
      description:
        'One batch: its counts, and the requests set aside for it (oldest first) with where each stands ' +
        '(open = not yet marked sent; handled = sent; cancelled or leftBatch = dropped since it closed).',
      inputSchema: z.object({ batch_id: z.uuid().describe('The batch id.') }),
      annotations: READ
    },
    guarded(async ({ batch_id }) => {
      const out = await backends.request('okra', { path: `/requests/bulk-mail/${batch_id}` });
      return {
        batch: summary(out.batch),
        counts: out.counts,
        requests: (out.requests ?? []).map((q) => ({
          id: q.id,
          name: q.name,
          city: q.shippingAddress?.city ?? null,
          state: q.shippingAddress?.region ?? null,
          requestStatus: q.requestStatus,
          createdAt: q.createdAt,
          addressCheck: q.addressCheck?.status ?? null
        }))
      };
    }, logger),
    okra
  );

  r.register(
    'record_bulk_mail_progress',
    {
      title: 'Record bulk mail progress',
      description:
        'Track a batch of seed mailings being prepared. "I have 500 in seed packets" → packets: 500; ' +
        '"300 are stuffed in envelopes" → envelopes: 300; "50 more envelopes" → add_envelopes: 50. ' +
        'Setting a count is safe to repeat; adding is not, so prefer setting when the operator gives a total. ' +
        'Updates the batch being prepared, or starts one when none is (pass new_batch to start another alongside). ' +
        'Nothing is marked sent here, and no requests are set aside until the batch is closed.',
      inputSchema: z.object({
        batch_id: batchId,
        new_batch: z.boolean().default(false).describe('Start a new batch even if one is being prepared.'),
        packets: count('Seed packets prepared so far, in total.'),
        envelopes: count('Envelopes stuffed so far, in total.'),
        add_packets: delta('Seed packets to add to the count (negative to correct it).'),
        add_envelopes: delta('Envelopes to add to the count (negative to correct it).'),
        label: z.string().max(120).optional().describe('A name for the batch, e.g. "December mailing".'),
        notes: z.string().max(1000).optional()
      }),
      annotations: WRITE
    },
    guarded(async ({ batch_id, new_batch, packets, envelopes, add_packets, add_envelopes, label, notes }) => {
      if (packets !== undefined && add_packets !== undefined) throw new ToolError('Give packets or add_packets, not both.');
      if (envelopes !== undefined && add_envelopes !== undefined) throw new ToolError('Give envelopes or add_envelopes, not both.');
      const id = new_batch ? null : await resolveBatch(backends, batch_id, ['preparing'], 'updated');
      if (!id) {
        if ((add_packets ?? 0) < 0 || (add_envelopes ?? 0) < 0) {
          throw new ToolError('No batch is being prepared, so there is nothing to take away from.');
        }
        const created = await backends.request('okra', {
          method: 'POST',
          path: '/requests/bulk-mail',
          body: {
            batch_id: randomUUID(),
            label,
            notes,
            packets_prepared: packets ?? add_packets ?? 0,
            envelopes_prepared: envelopes ?? add_envelopes ?? 0
          }
        });
        return { started: true, batch: summary(created.batch) };
      }
      const updated = await backends.request('okra', {
        method: 'PATCH',
        path: `/requests/bulk-mail/${id}`,
        body: {
          packets_prepared: packets,
          envelopes_prepared: envelopes,
          add_packets: add_packets || undefined,
          add_envelopes: add_envelopes || undefined,
          label,
          notes
        }
      });
      return { started: false, batch: summary(updated.batch) };
    }, logger),
    okra
  );

  r.register(
    'close_bulk_mail_batch',
    {
      title: 'Close a bulk mail batch and export its addresses',
      description:
        'The operator is done preparing a batch: set aside the oldest open mailed US seed requests for it, as many as ' +
        'the envelopes stuffed (else the packets, or pass count), and return the mailing list a nonprofit mail shop imports: ' +
        'a CSV file (filename + csv; one row per piece, oldest first: Seq, Record ID, Full Name, First Name, Last Name, ' +
        'Address 1, Address 2, City, State, ZIP, ZIP+4). Give the operator the file. Only US addresses are taken (nonprofit ' +
        'bulk mail is domestic only); passedOver.outsideUs counts requests left open to mail one by one. The requests stay open: ' +
        'they are marked done only by mark_bulk_mail_batch_sent. shortfall says if there were fewer open requests than ' +
        'envelopes; issues lists rows the shop may need fixed; notes has advice for the shop (e.g. under the 200-piece ' +
        'minimum). Safe to call again: a closed batch just exports its list again. If complete is false, call again to finish.',
      inputSchema: z.object({
        batch_id: batchId,
        count: z.number().int().min(1).max(1000).optional()
          .describe('How many requests to set aside. Default: the envelope count, else the packet count.')
      }),
      annotations: WRITE
    },
    guarded(async ({ batch_id, count: wanted }) => {
      const id = await resolveBatch(backends, batch_id, ['preparing', 'closing'], 'closed');
      if (!id) throw new ToolError('No batch is being prepared. Record progress first, or pass batch_id to export a closed one.');
      const started = now();
      let out;
      do {
        out = await backends.request('okra', { method: 'POST', path: `/requests/bulk-mail/${id}/close`, body: { count: wanted } });
      } while (!out.complete && now() - started < WORK_BUDGET_MS);
      if (!out.complete) {
        return {
          complete: false,
          batch: summary(out.batch),
          assigned: out.assigned,
          target: out.target,
          next: `Still setting requests aside (${out.assigned} of ${out.target}). Call close_bulk_mail_batch again with batch_id ${id} to finish.`
        };
      }
      return {
        complete: true,
        ...(out.alreadyClosed ? { note: 'This batch was already closed; here is its list again.' } : {}),
        ...(out.passedOver ? { passedOver: out.passedOver } : {}),
        ...await exportAddresses(backends, id)
      };
    }, logger),
    okra
  );

  r.register(
    'export_bulk_mail_addresses',
    {
      title: 'Export a bulk mail batch\'s addresses',
      description:
        'The mail shop mailing list of a closed batch again (CSV file, oldest request first; see close_bulk_mail_batch). ' +
        'Requests cancelled or reopened since it closed are left out and listed in excluded.',
      inputSchema: z.object({ batch_id: z.uuid().describe('The batch id.') }),
      annotations: READ
    },
    guarded(async ({ batch_id }) => exportAddresses(backends, batch_id), logger),
    okra
  );

  r.register(
    'mark_bulk_mail_batch_sent',
    {
      title: 'Mark a bulk mail batch sent',
      description:
        'The operator says a closed batch went in the mail: mark every seed request in it done, as mark_seed_request_done ' +
        'would (counts the packets, records the cost, and puts "seeds sent" pins on the map at city level where the requester ' +
        'may have one). Requests cancelled since the batch closed are skipped and listed. Safe to repeat: nothing is marked ' +
        'twice. A big batch may take more than one call: if complete is false, call again.',
      inputSchema: z.object({ batch_id: batchId }),
      annotations: WRITE
    },
    guarded(async ({ batch_id }) => {
      const id = await resolveBatch(backends, batch_id, ['ready', 'sending'], 'marked sent');
      if (!id) throw new ToolError('No batch is ready to mark sent. Close one first (close_bulk_mail_batch).');
      const started = now();
      const detail = await backends.request('okra', { path: `/requests/bulk-mail/${id}` });
      if (detail.batch.status === 'sent') {
        return { complete: true, note: 'This batch was already marked sent.', batch: summary(detail.batch) };
      }
      let pending = (detail.requests ?? []).filter((q) => q.requestStatus === 'open');
      const marked = [];
      // Members that will not be marked: cancelled (or otherwise not open) since the batch closed.
      const skipped = (detail.requests ?? [])
        .filter((q) => !['open', 'handled'].includes(q.requestStatus))
        .map((q) => ({ id: q.id, name: q.name, reason: `request is ${q.requestStatus}` }));
      const leftBatch = detail.counts?.leftBatch ?? 0;
      const pinsMissing = [];
      // Looked up once per request, so a request the API didn't reach in one
      // call is retried with the same location.
      const locations = new Map();
      let last = null;

      while (pending.length > 0 && now() - started < WORK_BUDGET_MS) {
        // Send only the requests whose lookups finished inside the budget, in
        // order; the rest wait for the next call.
        const chunk = [];
        for (const request of pending.slice(0, SEND_CHUNK)) {
          if (!locations.has(request.id)) {
            if (wantsMapPin(request)) {
              if (now() - started >= GEOCODE_BUDGET_MS) break;
              const location = await locateSeedPin(request);
              locations.set(request.id, location);
              if (!location) pinsMissing.push(request.id);
            } else {
              locations.set(request.id, null);
            }
          }
          chunk.push(request);
        }
        if (chunk.length === 0 || now() - started >= WORK_BUDGET_MS) break;
        const mapLocations = Object.fromEntries(chunk.filter((q) => locations.get(q.id)).map((q) => [q.id, locations.get(q.id)]));
        last = await backends.request('okra', {
          method: 'POST',
          path: `/requests/bulk-mail/${id}/sends`,
          body: { request_ids: chunk.map((q) => q.id), map_locations: mapLocations }
        });
        marked.push(...(last.marked ?? []));
        for (const s of last.skipped ?? []) if (!skipped.some((x) => x.id === s.id)) skipped.push(s);
        // The API may stop partway through a chunk at its own time budget:
        // whatever it did not reach stays pending, first in line.
        const done = new Set([...(last.marked ?? []), ...(last.skipped ?? [])].map((x) => x.id));
        if (done.size === 0) break;
        pending = pending.filter((q) => !done.has(q.id));
      }
      // Nothing open is left to mark: complete the batch with a call that can mark nothing.
      if (pending.length === 0 && !last?.complete && now() - started < WORK_BUDGET_MS) {
        last = await backends.request('okra', { method: 'POST', path: `/requests/bulk-mail/${id}/sends`, body: { finalize_only: true } });
      }

      const complete = Boolean(last?.complete);
      return {
        complete,
        batch: summary(last?.batch ?? detail.batch),
        markedNow: marked.length,
        remaining: last?.remaining ?? pending.length,
        skipped,
        ...(leftBatch > 0 ? { leftBatch: { count: leftBatch, note: 'Reopened since the batch closed, so taken out of it; not marked.' } } : {}),
        ...(pinsMissing.length > 0
          ? { pinsMissing: { count: pinsMissing.length, ids: pinsMissing, note: 'Their city could not be found on the map; add_seed_request_map_pin can add them.' } }
          : {}),
        ...(complete ? {} : { next: `Call mark_bulk_mail_batch_sent again with batch_id ${id} to mark the rest.` })
      };
    }, logger),
    okra
  );

  r.register(
    'cancel_bulk_mail_batch',
    {
      title: 'Cancel a bulk mail batch',
      description:
        'Drop a batch that has not been marked sent. Its requests go back to the open queue, still in order, for the ' +
        'next batch. Nothing already marked done is undone. A big batch may take more than one call: if complete is false, call again.',
      inputSchema: z.object({ batch_id: z.uuid().describe('The batch id.'), reason: z.string().max(1000).optional() }),
      annotations: DESTRUCTIVE
    },
    guarded(async ({ batch_id, reason }) => {
      const started = now();
      let released = 0;
      let out;
      do {
        out = await backends.request('okra', { method: 'POST', path: `/requests/bulk-mail/${batch_id}/cancel`, body: { reason } });
        released += out.released ?? 0;
      } while (out.complete === false && now() - started < WORK_BUDGET_MS);
      return {
        complete: out.complete !== false,
        batch: summary(out.batch),
        released,
        remaining: out.remaining ?? 0,
        ...(out.complete === false
          ? { next: `Still releasing requests (${out.remaining} left). Call cancel_bulk_mail_batch again with batch_id ${batch_id} to finish.` }
          : {})
      };
    }, logger),
    okra
  );
}

export { ACTIVE as ACTIVE_BULK_MAIL_STATUSES };
