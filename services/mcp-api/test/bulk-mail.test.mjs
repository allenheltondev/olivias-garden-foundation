import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { FakeBackends } from '../src/mcp/backends.mjs';
import { parseMailResults, GEOCODE_BUDGET_MS, registerBulkMailTools, WORK_BUDGET_MS } from '../src/mcp/tools/bulk-mail.mjs';

const OPERATOR = { sub: '11111111-2222-4333-8444-555555555555', username: 'op-user', email: 'op@example.org' };
const quiet = { info() {}, warn() {}, error() {} };
const uuidFor = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BATCH = 'aaaaaaaa-0000-4000-8000-000000000001';

function request(n, overrides = {}) {
  return {
    id: uuidFor(n),
    name: `Person ${n}`,
    fulfillmentMethod: 'mail',
    shippingAddress: { line1: `${n} Main St`, city: n % 2 ? 'Austin' : 'Waco', region: 'TX', postalCode: '78701', country: 'US' },
    createdAt: new Date(Date.UTC(2026, 0, n)).toISOString(),
    requestStatus: 'open',
    pinVisibility: 'anonymous',
    addressCheck: null,
    ...overrides
  };
}

/** Enough of the okra admin API's bulk mail routes to drive the tools. */
function fakeOkra(state) {
  return (_service, event) => {
    const body = JSON.parse(event.body ?? '{}');
    const ok = (data, statusCode = 200) => ({ statusCode, body: JSON.stringify(data) });
    const parts = event.path.split('/').filter(Boolean); // requests, bulk-mail, id?, action?
    const batch = state.batches.find((b) => b.id === parts[2]);
    state.calls.push(`${event.httpMethod} ${event.path}`);

    if (event.httpMethod === 'GET' && parts.length === 2) {
      const status = event.queryStringParameters?.status;
      return ok({ data: state.batches.filter((b) => !status || b.status === status) });
    }
    if (event.httpMethod === 'POST' && parts.length === 2) {
      const created = { id: body.batch_id, status: 'preparing', packetsPrepared: body.packets_prepared, envelopesPrepared: body.envelopes_prepared, requestCount: 0, label: body.label ?? null };
      state.batches.push(created);
      return ok({ created: true, batch: created }, 201);
    }
    if (parts[2] === 'operations') return ok({ readiness: { defaultBatchSize: 12 } });
    if (!batch) return ok({ error: { message: 'Bulk mail batch not found' } }, 404);
    if (event.httpMethod === 'PATCH') {
      state.patches.push(body);
      if (body.packets_prepared !== undefined) batch.packetsPrepared = body.packets_prepared;
      if (body.envelopes_prepared !== undefined) batch.envelopesPrepared = body.envelopes_prepared;
      if (body.add_envelopes) batch.envelopesPrepared += body.add_envelopes;
      return ok({ batch });
    }
    if (parts[3] === 'close') {
      state.tiers = body.tiers;
      // Takes two calls, like a close that hit its time budget.
      state.closeCalls += 1;
      if (state.closeCalls < 2) return ok({ complete: false, assigned: 1, target: 3, batch: { ...batch, status: 'closing' } });
      batch.status = 'ready';
      batch.requestIds = state.requests.slice(0, batch.envelopesPrepared).map((q) => q.id);
      batch.requestCount = batch.requestIds.length;
      return ok({ complete: true, alreadyClosed: false, passedOver: { outsideUs: 2 }, batch });
    }
    if (parts[3] === 'addresses') {
      const rows = batch.requestIds.map((rid) => state.requests.find((q) => q.id === rid)).map((q) => ({
        name: q.name, city: q.shippingAddress.city, state: 'TX', request_id: q.id, addressCheck: q.addressCheck?.status ?? null
      }));
      const issues = rows.filter((x) => x.addressCheck).map((x) => ({ recordId: x.request_id, issues: [`address check: ${x.addressCheck}`] }));
      return ok({ batch, total: rows.length, filename: 'bulk-mail-2026-12-16-3-pieces.csv', rows, issues, excluded: [], notes: ['under 200'], csv: `name\n${rows.map((x) => x.name).join('\n')}` });
    }
    if (event.httpMethod === 'GET' && parts.length === 3) {
      const all = batch.requestIds.map((rid) => state.requests.find((q) => q.id === rid)).filter(Boolean);
      const requests = event.queryStringParameters?.pending === 'true' ? all.filter((q) => q.requestStatus === 'open') : all;
      return ok({ batch, counts: { cancelled: all.filter((q) => q.requestStatus === 'cancelled').length, ...state.counts }, requests });
    }
    if (parts[3] === 'sends') {
      state.sends.push(body);
      const ids = body.finalize_only ? [] : (body.request_ids ?? batch.requestIds);
      const marked = [];
      for (const rid of ids) {
        const q = state.requests.find((x) => x.id === rid);
        if (q?.requestStatus === 'open') {
          // Like the API stopping at its time budget partway through a call.
          if (marked.length >= state.perCall) break;
          q.requestStatus = 'handled';
          q.pinnedWith = body.map_locations?.[rid] ?? null;
          marked.push({ id: rid });
        }
      }
      const remaining = batch.requestIds.filter((rid) => state.requests.find((x) => x.id === rid)?.requestStatus === 'open').length;
      if (remaining === 0) batch.status = 'sent';
      else batch.status = 'sending';
      return ok({ complete: remaining === 0, marked, skipped: [], remaining, batch });
    }
    if (parts[3] === 'cancel') {
      batch.status = 'cancelled';
      const step = Math.min(state.perCall, batch.requestCount - (batch.released ?? 0));
      batch.released = (batch.released ?? 0) + step;
      const remaining = batch.requestCount - batch.released;
      return ok({ complete: remaining === 0, batch, released: step, remaining });
    }
    return ok({}, 404);
  };
}

function setup({ clock, onLocate } = {}) {
  const state = { batches: [], requests: Array.from({ length: 45 }, (_, i) => request(i + 1)), calls: [], patches: [], sends: [], closeCalls: 0, located: [], perCall: Infinity };
  const tools = {};
  const registry = { register: (name, _config, handler) => { tools[name] = handler; return true; } };
  registerBulkMailTools(registry, {
    backends: new FakeBackends(fakeOkra(state), { operator: OPERATOR }),
    logger: quiet,
    locateSeedPin: async (q) => {
      onLocate?.();
      state.located.push(q.id);
      return q.shippingAddress.city === 'Waco' ? null : { lat: 30.27, lng: -97.74, precision: 'city' };
    },
    now: clock
  });
  const call = async (name, args = {}) => {
    const out = await tools[name](args);
    if (out.isError) throw new Error(out.content[0].text);
    return out.structuredContent;
  };
  return { state, call };
}

describe('bulk mail tools', () => {
  let t;
  beforeEach(() => {
    t = setup();
  });

  it('starts a batch on the first progress report, then updates that batch', async () => {
    const first = await t.call('record_bulk_mail_progress', { packets: 500 });
    assert.equal(first.started, true);
    assert.equal(first.batch.packetsPrepared, 500);

    const second = await t.call('record_bulk_mail_progress', { envelopes: 300 });
    assert.equal(second.started, false);
    assert.equal(second.batch.id, first.batch.id);
    assert.deepEqual(t.state.patches, [{ envelopes_prepared: 300 }]);
    assert.equal(t.state.batches.length, 1);
  });

  it('asks which batch when more than one is being prepared', async () => {
    await t.call('record_bulk_mail_progress', { packets: 10 });
    await t.call('record_bulk_mail_progress', { packets: 20, new_batch: true });
    await assert.rejects(t.call('record_bulk_mail_progress', { packets: 30 }), /More than one batch could be updated; pass batch_id/);
  });

  it('refuses set and add for the same count, and taking away from nothing', async () => {
    await assert.rejects(t.call('record_bulk_mail_progress', { packets: 1, add_packets: 1 }), /not both/);
    await assert.rejects(t.call('record_bulk_mail_progress', { add_envelopes: -5 }), /nothing to take away/);
  });

  it('reports readiness and passes selected tiers through close continuations', async () => {
    assert.deepEqual(await t.call('get_seed_batch_readiness'), { defaultBatchSize: 12 });
    t.state.batches.push({ id: BATCH, status: 'preparing', packetsPrepared: 3 });
    await t.call('close_bulk_mail_batch', { tiers: ['ready', 'risky'] });
    assert.deepEqual(t.state.tiers, ['ready', 'risky']);
  });

  it('closes the batch, calling again until it finishes, and returns the addresses as CSV', async () => {
    t.state.requests[1].addressCheck = { status: 'not_found' };
    t.state.batches.push({ id: BATCH, status: 'preparing', packetsPrepared: 3, envelopesPrepared: 3, requestCount: 0 });

    const out = await t.call('close_bulk_mail_batch', {});
    assert.equal(out.complete, true);
    assert.equal(t.state.closeCalls, 2);
    assert.equal(out.pieces, 3);
    assert.equal(out.filename, 'bulk-mail-2026-12-16-3-pieces.csv');
    assert.equal(out.csv, 'name\nPerson 1\nPerson 2\nPerson 3');
    assert.deepEqual(out.issues.map((w) => w.recordId), [uuidFor(2)]);
    assert.deepEqual(out.passedOver, { outsideUs: 2 });
    assert.deepEqual(out.notes, ['under 200']);
    assert.match(out.howToUse, /mail shop/);
    // Closing marks nothing done.
    assert.equal(t.state.sends.length, 0);
    assert.ok(t.state.requests.every((q) => q.requestStatus === 'open'));
  });

  it('says there is nothing to close or send when no batch is at that stage', async () => {
    await assert.rejects(t.call('close_bulk_mail_batch', {}), /No batch is being prepared/);
    await assert.rejects(t.call('mark_bulk_mail_batch_sent', {}), /No batch is ready to mark sent/);
  });

  it('marks a sent batch done in chunks, with city pins where they can be found', async () => {
    t.state.batches.push({ id: BATCH, status: 'preparing', packetsPrepared: 45, envelopesPrepared: 45, requestCount: 0 });
    await t.call('close_bulk_mail_batch', {});

    const out = await t.call('mark_bulk_mail_batch_sent', {});
    assert.equal(out.complete, true);
    assert.equal(out.markedNow, 45);
    assert.equal(out.remaining, 0);
    assert.equal(out.batch.status, 'sent');
    assert.deepEqual(t.state.sends.map((s) => s.request_ids.length), [20, 20, 5]);
    // Austin (odd) requests get a location; Waco ones could not be found.
    assert.deepEqual(Object.keys(t.state.sends[0].map_locations), t.state.sends[0].request_ids.filter((_, i) => i % 2 === 0));
    assert.equal(out.pinsMissing.count, 22);
    assert.ok(t.state.requests.every((q) => q.requestStatus === 'handled'));

    const again = await t.call('mark_bulk_mail_batch_sent', { batch_id: BATCH });
    assert.equal(again.complete, true);
    assert.match(again.note, /already marked sent/);
  });

  it('stops at its time budget and says to call again', async () => {
    let clock = 0;
    t = setup({ clock: () => clock });
    t.state.batches.push({ id: BATCH, status: 'ready', packetsPrepared: 45, envelopesPrepared: 45, requestIds: t.state.requests.map((q) => q.id), requestCount: 45 });
    const realSends = t.state.sends;
    const push = realSends.push.bind(realSends);
    realSends.push = (...items) => {
      clock += WORK_BUDGET_MS; // the first chunk uses up the budget
      return push(...items);
    };

    const out = await t.call('mark_bulk_mail_batch_sent', {});
    assert.equal(out.complete, false);
    assert.equal(out.markedNow, 20);
    assert.equal(out.remaining, 25);
    assert.match(out.next, /Call mark_bulk_mail_batch_sent again/);
  });

  it('retries what the API did not reach in a call, with the same pin locations, then finishes with a call that marks nothing', async () => {
    t.state.perCall = 7;
    t.state.batches.push({ id: BATCH, status: 'ready', packetsPrepared: 45, envelopesPrepared: 45, requestIds: t.state.requests.map((q) => q.id), requestCount: 45 });

    const out = await t.call('mark_bulk_mail_batch_sent', {});
    assert.equal(out.complete, true);
    assert.equal(out.markedNow, 45);
    // Every Austin request was marked with its location, though most needed a second call.
    for (const q of t.state.requests) {
      assert.equal(Boolean(q.pinnedWith), q.shippingAddress.city === 'Austin', q.id);
    }
    // Each request was looked up once.
    assert.equal(t.state.located.length, 45);
    assert.equal(out.pinsMissing.count, 22);
    // Every call named its requests, except a closing finalize_only call.
    for (const body of t.state.sends) assert.ok(body.request_ids?.length > 0 || body.finalize_only === true);
  });

  it('finishes a batch whose requests were all handled elsewhere without marking anything', async () => {
    t.state.requests.slice(0, 3).forEach((q) => { q.requestStatus = 'handled'; });
    t.state.batches.push({ id: BATCH, status: 'sending', requestIds: t.state.requests.slice(0, 3).map((q) => q.id), requestCount: 3 });
    const out = await t.call('mark_bulk_mail_batch_sent', {});
    assert.deepEqual(t.state.sends, [{ finalize_only: true }]);
    assert.equal(out.complete, true);
  });

  it('keeps cancelling until every request is released', async () => {
    t.state.perCall = 25;
    t.state.batches.push({ id: BATCH, status: 'ready', requestCount: 60, requestIds: [] });
    const out = await t.call('cancel_bulk_mail_batch', { batch_id: BATCH });
    assert.equal(out.complete, true);
    assert.equal(out.released, 60);
    assert.equal(t.state.calls.filter((c) => c.endsWith('/cancel')).length, 3);
  });

  it('reports members cancelled or taken out since the batch closed', async () => {
    t.state.requests[1].requestStatus = 'cancelled';
    t.state.counts = { leftBatch: 1 };
    t.state.batches.push({ id: BATCH, status: 'ready', requestIds: [...t.state.requests.slice(0, 3).map((q) => q.id), uuidFor(999)], requestCount: 4 });

    const out = await t.call('mark_bulk_mail_batch_sent', {});
    assert.equal(out.complete, true);
    assert.equal(out.markedNow, 2);
    assert.deepEqual(out.skipped, []);
    assert.deepEqual(out.skippedCounts, { cancelled: 1, leftBatch: 1, waitlisted: 0 });
    assert.equal(out.leftBatch.count, 1);
  });

  it('stops looking up pins at its budget and sends only the requests it has prepared', async () => {
    let clock = 0;
    t = setup({ clock: () => clock, onLocate: () => { clock += 1000; } });
    t.state.requests.forEach((q) => { q.shippingAddress.city = 'Austin'; });
    t.state.batches.push({ id: BATCH, status: 'ready', requestIds: t.state.requests.map((q) => q.id), requestCount: 45 });

    const out = await t.call('mark_bulk_mail_batch_sent', {});
    assert.equal(out.complete, false);
    assert.equal(t.state.located.length, GEOCODE_BUDGET_MS / 1000);
    assert.equal(out.markedNow, GEOCODE_BUDGET_MS / 1000);
    // Everything sent had its location; nothing was sent without one.
    assert.ok(t.state.requests.filter((q) => q.requestStatus === 'handled').every((q) => q.pinnedWith));
    assert.ok(t.state.sends.every((b) => b.request_ids.length > 0));
    assert.match(out.next, /Call mark_bulk_mail_batch_sent again/);
  });

  it('cancels a batch, releasing its requests', async () => {
    t.state.batches.push({ id: BATCH, status: 'ready', requestCount: 3, requestIds: [] });
    const out = await t.call('cancel_bulk_mail_batch', { batch_id: BATCH, reason: 'wrong count' });
    assert.equal(out.batch.status, 'cancelled');
    assert.equal(out.released, 3);
  });
});

it('reads quoted addresses and text ZIPs without reflecting malformed PII', () => {
  const header = 'Seq,Record ID,Status,Address 1,Address 2,City,State,ZIP,ZIP+4\r\n';
  const row = '1,' + uuidFor(1) + ',corrected,"10 B, Unit 2",,Boston,MA,02111,0001\r\n';
  const [out] = parseMailResults(header + row);
  assert.equal(out.address.line1, '10 B, Unit 2');
  assert.equal(out.address.postalCode, '02111-0001');
  assert.throws(() => parseMailResults(header + row + row), /duplicate/);
  assert.throws(() => parseMailResults(header + '"private'), /^Error: Invalid CSV|Invalid CSV structure/);
});

it('resumes a large CSV at the first uncommitted row', async () => {
  const calls = [];
  const backends = { request: async (service, options) => {
    assert.equal(service, 'okra');
    assert.equal(options.path, '/requests/bulk-mail/' + BATCH + '/results');
    calls.push(options.body.rows);
    return { results: { mailed: 51 } };
  } };
  let action;
  let clock = 0;
  registerBulkMailTools({ register(name, _, handler) {
    if (name === 'import_bulk_mail_results') action = handler;
  } }, { backends, logger: quiet, now: () => clock += WORK_BUDGET_MS });
  const csv = 'Seq,Record ID,Status\n' + Array.from({ length: 51 }, (_, i) => [i + 1, uuidFor(i), 'mailed'].join(',')).join('\n');
  const first = await action({ csv, batch_id: BATCH });
  assert.equal(first.structuredContent.next_offset, 50);
  const last = await action({ csv, batch_id: BATCH, offset: 50 });
  assert.equal(last.structuredContent.complete, true);
  assert.deepEqual(calls.map((rows) => rows.length), [50, 1]);
  assert.equal(calls[1][0].seq, 51);
});

it('passes through export cursors and validates explicit terms on sent retries', async () => {
  const tools = new Map();
  const calls = [];
  const batch = { id: BATCH, status: 'sent' };
  const backends = { request: async (_, opts) => {
    calls.push(opts);
    if (opts.path.endsWith('/addresses')) {
      return { batch, rows: [{}], filename: 'list.csv', total: 201, nextOffset: 200 };
    }
    return { batch };
  } };
  registerBulkMailTools({ register(name, _, handler) { tools.set(name, handler); } }, { backends, logger: quiet });
  const page = await tools.get('export_bulk_mail_addresses')({ batch_id: BATCH, offset: 100, revision: 'revision-1' });
  assert.equal(calls[0].query.offset, 100);
  assert.equal(calls[0].query.revision, 'revision-1');
  assert.equal(page.structuredContent.next_offset, 200);
  assert.equal(page.structuredContent.filename, 'list-offset-100.csv');
  const send = tools.get('mark_bulk_mail_batch_sent');
  const mailing = { vendor: 'Shop' };
  await send({ batch_id: BATCH, mailing });
  assert.equal(calls[1].query.pending, 'true');
  assert.deepEqual(calls[2].body, { mailing, finalize_only: true });
  await send({ batch_id: BATCH, mailing, record_missing_terms: true });
  assert.deepEqual(calls[3].body, { mailing, record_missing_terms: true });
});
