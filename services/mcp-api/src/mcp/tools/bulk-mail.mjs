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
import { parse } from 'csv-parse/sync';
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
    results: batch.results,
    mailing: batch.mailing,
    authorization: batch.authorization,
    heldBack: batch.heldBack,
    includedTiers: batch.includedTiers,
    label: batch.label,
    status: batch.status,
    packetsPrepared: batch.packetsPrepared,
    envelopesPrepared: batch.envelopesPrepared,
    requestCount: batch.requestCount,
    targetCount: batch.targetCount,
    shortfall: batch.shortfall,
    sentCount: batch.sentCount,
    skippedCount: batch.skippedCount,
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
const pageOffset = z.int().min(0).max(5000).optional().describe('Use next_offset from the previous page.');

async function exportAddresses(backends, id, offset = 0, revision) {
  const out = await backends.request('okra', { path: `/requests/bulk-mail/${id}/addresses`, query: { offset, revision } });
  return {
    batch: summary(out.batch),
    pieces: out.total,
    revision: out.revision,
    pagePieces: out.rows?.length,
    next_offset: out.nextOffset ?? null,
    ...(out.nextOffset != null || offset > 0 ? {
      pageInstructions: 'Each CSV page has a header. Append data rows only. Pass revision and next_offset as offset to export_bulk_mail_addresses until next_offset is null. On revision conflict discard all pages and restart.',
    } : {}),
    filename: out.nextOffset != null || offset ? out.filename.replace(/\.csv$/, '-offset-' + offset + '.csv') : out.filename,
    csv: out.csv,
    issues: out.issues ?? [],
    excluded: out.excluded ?? [],
    notes: out.notes ?? [],
    howToUse:
      'Collect all pages and verify the combined piece count before sharing with the mail shop. Each row is one piece, oldest request first; Record ID matches ' +
      'it back to the request. ZIPs are text: if the file is opened and re-saved in a spreadsheet, keep the ZIP columns as text ' +
      'so leading zeros survive. The shop will still standardise (CASS), forward-update (NCOA) and presort the list. ' +
      'Rows in issues may need fixing first.'
  };
}

export function parseMailResults(csv) {
  let records;
  try {
    records = parse(csv, { bom: true, trim: true, skip_empty_lines: true, columns(headers) {
      if (new Set(headers).size !== headers.length) throw new Error();
      return headers;
    } });
  } catch {
    throw new ToolError('Invalid CSV structure. Check quoting and column names.');
  }
  const ids = new Set();
  const sequences = new Set();
  if (!records.length || records.length > 5000) throw new ToolError('Provide 1 to 5000 result rows.');
  return records.map((r, i) => {
    const id = r['Record ID'];
    const seq = Number(r.Seq);
    const status = r.Status?.toLowerCase() === 'undeliverable' ? 'dropped' : r.Status?.toLowerCase();
    const invalid = () => new ToolError('Invalid or duplicate result at data row ' + (i + 1));
    if (!z.uuid().safeParse(id).success || ids.has(id) || !Number.isSafeInteger(seq) || seq < 1 || sequences.has(seq)
      || !['mailed', 'corrected', 'dropped', 'returned'].includes(status)) throw invalid();
    ids.add(id);
    sequences.add(seq);
    const row = { id, seq, status };
    if (['dropped', 'returned'].includes(status)) {
      row.reason = r.Reason?.trim();
      if (!row.reason || row.reason.length > 160) throw invalid();
    }
    if (status === 'corrected') {
      row.address = {
        line1: r['Address 1'], line2: r['Address 2'] ?? '', city: r.City, region: r.State?.toUpperCase(),
        postalCode: r.ZIP + (r['ZIP+4'] ? '-' + r['ZIP+4'] : ''), country: 'US'
      };
      if (!row.address.line1 || !row.address.city || !/^[A-Z]{2}$/.test(row.address.region)
        || !/^\d{5}(-\d{4})?$/.test(row.address.postalCode)) throw invalid();
    }
    return row;
  });
}

export function registerBulkMailTools(r, { backends, logger, locateSeedPin, now = () => Date.now() }) {
  const okra = { backends, services: ['okra'] };
  const root = '/requests/bulk-mail/';
  const operations = () => backends.request('okra', { path: root + 'operations' });
  const post = (path, body) => backends.request('okra', { method: 'POST', path: root + path, body });
  const register = (name, description, schema, action, annotations = WRITE) => r.register(name, {
    title: name.replaceAll('_', ' '), description, inputSchema: z.object(schema), annotations
  }, guarded(action, logger), okra);

  register('get_seed_batch_readiness', 'Open mail counts by tier, available counts excluding reserved and duplicate requests, default batch size and duplicate IDs with keeper IDs (reservations take precedence).', {},
    async () => (await operations()).readiness, READ);
  register('get_nonprofit_authorization', 'USPS application, approval, last use and next use deadline.', {},
    async () => ({ authorization: (await operations()).authorization }), READ);
  register('set_nonprofit_authorization', 'Replace the USPS record. Supply number and approved together only after approval.', {
    application: z.string().optional(), submitted: z.iso.date().optional(), crid: z.string(), bmeu_zip: z.string(),
    number: z.string().optional(), approved: z.iso.date().optional(), lastUsed: z.iso.date().optional()
  }, (body) => post('authorization', body));
  register('get_bulk_mail_supplies', 'Stock on hand and shortages against the default available batch.', {}, operations, READ);
  register('set_bulk_mail_supplies', 'Physical counts on hand now. Use revision 1 initially, then the next revision for each stocktake.', {
    revision: z.int().positive(), envelopes: z.int().nonnegative(), cards: z.int().nonnegative(), sachets: z.int().nonnegative()
  }, (body) => post('supplies', body));
  register('set_bulk_mail_address_quality', 'Audit up to 50 unassigned mailed requests before close.', {
    rows: z.array(z.object({ id: z.uuid(), quality: z.object({
      status: z.enum(['verified', 'suspect', 'bad']), source: z.string(), date: z.iso.date()
    }) })).min(1).max(50)
  }, (body) => post('audit', body));
  register('import_bulk_mail_results',
    'After send, CSV with Seq, Record ID, Status (mailed, corrected, dropped, returned). Reason required for drops/returns. ' +
    'Corrections use export address columns. If incomplete repeat identical CSV with next_offset as offset.', {
      batch_id: z.uuid(), csv: z.string().max(3000000), offset: z.int().nonnegative().default(0)
    }, async ({ batch_id, csv, offset = 0 }) => {
      const rows = parseMailResults(csv);
      if (offset >= rows.length) throw new ToolError('Offset beyond the results.');
      const start = now();
      let results;
      do {
        const chunk = rows.slice(offset, offset + 50);
        ({ results } = await post(batch_id + '/results', { rows: chunk }));
        offset += chunk.length;
      } while (offset < rows.length && now() - start < WORK_BUDGET_MS);
      return { results, complete: offset === rows.length, next_offset: offset < rows.length ? offset : null };
    });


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
      inputSchema: z.object({ batch_id: z.uuid().describe('The batch id.'), offset: pageOffset }),
      annotations: READ
    },
    guarded(async ({ batch_id, offset }) => {
      const out = await backends.request('okra', { path: `/requests/bulk-mail/${batch_id}`, query: { compact: 'true', offset } });
      return {
        next_offset: out.nextOffset ?? null,
        batch: summary(out.batch),
        counts: out.counts,
        requests: (out.requests ?? []).map((q) => ({
          id: q.id,
          name: q.name,
          city: q.shippingAddress?.city ?? null,
          state: q.shippingAddress?.region ?? null,
          requestStatus: q.requestStatus,
          mailResult: q.mailResult,
          addressQuality: q.addressQuality,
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
        'The operator is done preparing a batch: set aside the oldest eligible open mail requests for it, as many as ' +
        'the envelopes stuffed (else the packets, or pass count), and return the mailing list a nonprofit mail shop imports: ' +
        'a CSV file (filename + csv; one row per piece, oldest first: Seq, Record ID, Full Name, First Name, Last Name, ' +
        'Address 1, Address 2, City, State, ZIP, ZIP+4). Give the operator the file. Defaults to ready and corrected, holding duplicates. International adds Country (nonprofit ' +
        'bulk mail is domestic only); passedOver.tiers counts exclusions by tier. The requests stay open: ' +
        'they are marked done only by mark_bulk_mail_batch_sent. shortfall says if there were fewer open requests than ' +
        'envelopes; issues lists rows the shop may need fixed; notes has advice for the shop (e.g. under the 200-piece ' +
        'minimum). Safe to call again: a closed batch just exports its list again. If complete is false, call again to finish.',
      inputSchema: z.object({
        batch_id: batchId,
        tiers: z.array(z.enum(['ready', 'corrected', 'risky', 'unchecked', 'international'])).min(1).max(5).optional()
          .describe('Set on first close. International excludes USPS nonprofit service.'),
        hold_flagged: z.boolean().optional().describe('Leave suspect or bad addresses open for review. Set on the first close.'),
        count: z.number().int().min(1).max(5000).optional()
          .describe('How many requests to set aside. Default: the envelope count, else the packet count.')
      }),
      annotations: WRITE
    },
    guarded(async ({ batch_id, count: wanted, hold_flagged, tiers }) => {
      const id = await resolveBatch(backends, batch_id, ['preparing', 'closing'], 'closed');
      if (!id) throw new ToolError('No batch is being prepared. Record progress first, or pass batch_id to export a closed one.');
      const started = now();
      let out;
      do {
        out = await backends.request('okra', { method: 'POST', path: `/requests/bulk-mail/${id}/close`, body: { count: wanted, hold_flagged, tiers } });
      } while (!out.complete && now() - started < WORK_BUDGET_MS);
      if (!out.complete) {
        return {
          complete: false,
          batch: summary(out.batch),
          passedOver: out.passedOver,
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
      inputSchema: z.object({ batch_id: z.uuid().describe('The batch id.'), offset: pageOffset,
        revision: z.string().optional().describe('Required after the first page. Use the revision returned by close or export.') }),
      annotations: READ
    },
    guarded(async ({ batch_id, offset, revision }) => exportAddresses(backends, batch_id, offset, revision), logger),
    okra
  );

  r.register(
    'mark_bulk_mail_batch_sent',
    {
      title: 'Mark a bulk mail batch sent',
      description:
        'The operator says a closed batch went in the mail: mark every seed request in it done, as mark_seed_request_done ' +
        'would (counts the packets, records the cost, and puts "seeds sent" pins on the map at city level where the requester ' +
        'may have one). Cancelled and departed members are counted in skippedCounts. Safe to repeat: nothing is marked ' +
        'twice. A big batch may take more than one call: if complete is false, call again.',
      inputSchema: z.object({ batch_id: batchId,
        record_missing_terms: z.boolean().optional().describe('Record missing terms only on an already started batch. No requests will be sent.'),
        mailing: z.object({
        vendor: z.string(), induction: z.iso.date(), postage_class: z.string(), permit: z.string(),
        rate_mills: z.int().nonnegative().describe('Thousandths of a dollar per piece'),
        postage_cents: z.int().nonnegative(), service_cents: z.int().nonnegative(),
        nonprofit: z.boolean().describe('Uses the approved nonprofit authorization')
      }).optional().describe('Actual terms, frozen on the first send call.') }),
      annotations: WRITE
    },
    guarded(async ({ batch_id, mailing, record_missing_terms }) => {
      const id = await resolveBatch(backends, batch_id, ['ready', 'sending'], 'marked sent');
      if (!id) throw new ToolError('No batch is ready to mark sent. Close one first (close_bulk_mail_batch).');
      const started = now();
      if (record_missing_terms) {
        if (!mailing || !batch_id) throw new ToolError('Supply batch_id and mailing to record missing terms.');
        const out = await backends.request('okra', { method: 'POST', path: '/requests/bulk-mail/' + id + '/sends',
          body: { mailing, record_missing_terms } });
        return { termsRecorded: true, batch: summary(out.batch) };
      }
      const detail = await backends.request('okra', { path: `/requests/bulk-mail/${id}`, query: { compact: 'true', pending: 'true' } });
      const skippedCounts = (counts = {}) => ({
        cancelled: counts.cancelled ?? 0, leftBatch: counts.leftBatch ?? 0, waitlisted: counts.waitlisted ?? 0
      });
      if (detail.batch.status === 'sent') {
        if (mailing) await backends.request('okra', { method: 'POST', path: '/requests/bulk-mail/' + id + '/sends',
          body: { mailing, finalize_only: true } });
        return { complete: true, note: 'This batch was already marked sent.', skippedCounts: skippedCounts(detail.counts), batch: summary(detail.batch) };
      }
      let pending = (detail.requests ?? []).filter((q) => q.requestStatus === 'open');
      const marked = [];
      // Detailed errors from send calls are separate from batch-wide counts.
      const skipped = [];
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
          body: { mailing, request_ids: chunk.map((q) => q.id), map_locations: mapLocations }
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
      if (detail.nextOffset == null && pending.length === 0 && !last?.complete && now() - started < WORK_BUDGET_MS) {
        last = await backends.request('okra', { method: 'POST', path: `/requests/bulk-mail/${id}/sends`, body: { mailing, finalize_only: true } });
      }

      const complete = Boolean(last?.complete);
      return {
        complete,
        batch: summary(last?.batch ?? detail.batch),
        markedNow: marked.length,
        remaining: last?.remaining ?? detail.counts?.open ?? pending.length,
        skipped,
        skippedCounts: skippedCounts(last?.counts ?? detail.counts),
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
