import fixture from '../../../test/fixtures/receipt.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { MemoryKeyStore, KeyError, bearerKey, listKeys, mintKey, revokeKey, verifyKey } from '../src/mcp/keys.mjs';
import { FakeBackends, buildProxyEvent, readProxyResult, LambdaBackends } from '../src/mcp/backends.mjs';
import { StaticOperatorDirectory } from '../src/mcp/operator.mjs';
import { mcpEndpoint } from '../src/mcp/handler.mjs';
import { toRequest, toResult } from '../src/handlers/mcp.mjs';
import { mergeProductUpdate } from '../src/mcp/tools/store.mjs';
import { mergeWorkshopUpdate } from '../src/mcp/tools/workshops.mjs';
import { runKeysCli } from '../scripts/keys.mjs';

const VERSION = '2026-07-28';
const OPERATOR = { sub: '11111111-2222-4333-8444-555555555555', username: 'op-user', email: 'op@example.org' };
const quiet = { info() {}, warn() {}, error() {} };

describe('keys', () => {
  let store;
  beforeEach(() => {
    store = new MemoryKeyStore();
  });

  it('mints a key shown once, stores only a hash, and verifies it as its operator', async () => {
    const { key, info } = await mintKey(store, { label: 'laptop', scopes: ['store:write'], operator: OPERATOR });
    assert.match(key, /^ogfmcp_[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
    assert.ok(!JSON.stringify(store.rows.get(info.id)).includes(key.split('.')[1]));
    assert.equal('secretHash' in info, false);
    const verified = await verifyKey(store, key);
    assert.deepEqual(verified.operator, OPERATOR);
    assert.deepEqual(verified.scopes, ['store:write']);
    assert.notEqual(store.rows.get(info.id).lastUsedAt, null);
  });

  it('refuses a wrong secret, a malformed key, an expired key and a revoked one alike', async () => {
    const now = new Date('2026-11-11T00:00:00Z');
    const { key, info } = await mintKey(store, { label: 'a', scopes: ['store:read'], operator: OPERATOR, days: 1, now });
    const [head, secret] = key.split('.');
    const flipped = `${head}.${secret[0] === 'A' ? 'B' : 'A'}${secret.slice(1)}`;
    assert.equal(await verifyKey(store, flipped, now), null);
    assert.equal(await verifyKey(store, 'ogfmcp_nope', now), null);
    assert.equal(await verifyKey(store, key, new Date('2026-11-12T00:00:01Z')), null);
    assert.notEqual(await verifyKey(store, key, now), null);
    await revokeKey(store, info.id);
    assert.equal(await verifyKey(store, key, now), null);
    await assert.rejects(() => revokeKey(store, info.id), KeyError);
  });

  it('refuses unknown scopes, no scopes, no operator, bad labels and silly lifetimes', async () => {
    await assert.rejects(() => mintKey(store, { label: 'a', scopes: ['store:admin'], operator: OPERATOR }), /Unknown scope/);
    await assert.rejects(() => mintKey(store, { label: 'a', scopes: [], operator: OPERATOR }), /at least one scope/);
    await assert.rejects(() => mintKey(store, { label: 'a', scopes: ['store:read'] }), /admin user/);
    await assert.rejects(() => mintKey(store, { label: 'a', scopes: ['store:read'], operator: { ...OPERATOR, sub: 'x' } }), /UUID/);
    await assert.rejects(() => mintKey(store, { label: 'Ann <ann@example.org>', scopes: ['store:read'], operator: OPERATOR }), /plain words/);
    await assert.rejects(() => mintKey(store, { label: 'a', scopes: ['store:read'], operator: OPERATOR, days: 0 }), /days/);
    await assert.rejects(() => mintKey(store, { label: 'a', scopes: ['store:read'], operator: OPERATOR, days: 400 }), /days/);
  });

  it('expands all:read and all:write, and lists keys without hashes', async () => {
    await mintKey(store, { label: 'reader', scopes: ['all:read'], operator: OPERATOR, now: new Date('2026-01-01T00:00:00Z') });
    await mintKey(store, { label: 'writer', scopes: ['all:write', 'store:write'], operator: OPERATOR, now: new Date('2026-02-01T00:00:00Z') });
    const keys = await listKeys(store);
    assert.deepEqual(keys.map((k) => k.label), ['reader', 'writer']);
    assert.deepEqual(keys[0].scopes, ['content:read', 'expenses:read', 'partners:read', 'queues:read', 'reports:read', 'store:read', 'workshops:read']);
    assert.equal(keys[1].scopes.length, 7);
    assert.ok(!JSON.stringify(keys).includes('secretHash'));
  });

  it('reads a bearer header', () => {
    assert.equal(bearerKey('Bearer ogfmcp_x.y'), 'ogfmcp_x.y');
    assert.equal(bearerKey('bearer  ogfmcp_x.y '), 'ogfmcp_x.y');
    assert.equal(bearerKey('Basic abc'), null);
    assert.equal(bearerKey(undefined), null);
  });
});

describe('backend events', () => {
  it('carries each service\'s own authorizer context for the operator', () => {
    const base = { method: 'GET', path: '/x', operator: OPERATOR, correlationId: 'cid-1' };
    assert.deepEqual(buildProxyEvent('admin', base).requestContext.authorizer, { principalId: OPERATOR.sub, userId: OPERATOR.sub, isAdmin: 'true' });
    const okra = buildProxyEvent('okra', base).requestContext.authorizer;
    assert.equal(okra.sub, OPERATOR.sub);
    assert.deepEqual(JSON.parse(okra.groups), ['admin']);
    assert.equal(buildProxyEvent('store', base).requestContext.authorizer.isAdmin, 'true');
    assert.equal(buildProxyEvent('grn', base).requestContext.authorizer.userId, OPERATOR.sub);
  });

  it('builds a REST v1 proxy event with correlation id, idempotency key, query and JSON body', () => {
    const event = buildProxyEvent('admin', {
      method: 'POST',
      path: '/admin/store/products',
      query: { status: 'open', page: 2, empty: undefined },
      body: { a: 1 },
      operator: OPERATOR,
      correlationId: 'cid-2',
      idempotencyKey: 'retry-123456'
    });
    assert.equal(event.httpMethod, 'POST');
    assert.equal(event.path, '/admin/store/products');
    assert.equal(event.headers['x-correlation-id'], 'cid-2');
    assert.equal(event.headers['idempotency-key'], 'retry-123456');
    assert.deepEqual(event.queryStringParameters, { status: 'open', page: '2' });
    assert.deepEqual(event.multiValueQueryStringParameters, { status: ['open'], page: ['2'] });
    assert.equal(event.body, '{"a":1}');
    assert.equal(buildProxyEvent('admin', { method: 'GET', path: '/x', operator: OPERATOR, correlationId: 'c' }).queryStringParameters, null);
  });

  it('turns service errors into messages the model can act on', () => {
    assert.deepEqual(readProxyResult('admin API', { statusCode: 200, body: '{"ok":true}' }), { ok: true });
    assert.deepEqual(readProxyResult('admin API', { statusCode: 204, body: '' }), {});
    assert.throws(() => readProxyResult('admin API', { statusCode: 400, body: '{"error":"slug must be lowercase kebab-case"}' }), /400: slug must be lowercase/);
    assert.throws(() => readProxyResult('okra', { statusCode: 409, body: '{"error":{"code":"INVALID_STATE","message":"already handled"}}' }), /409: already handled/);
    assert.throws(() => readProxyResult('admin API', { statusCode: 500, body: '{"error":"Database query error: secret detail"}' }), (e) => !e.message.includes('secret detail'));
  });

  it('invokes the function and reports a function error without its internals', async () => {
    const sent = [];
    const client = {
      async send(command) {
        sent.push(command.input);
        if (sent.length === 1) return { Payload: Buffer.from(JSON.stringify({ statusCode: 200, body: '{"items":[]}' })) };
        return { FunctionError: 'Unhandled', Payload: Buffer.from('{"errorMessage":"boom"}') };
      }
    };
    const backends = new LambdaBackends({ functions: { admin: 'arn:admin' }, operator: OPERATOR, correlationId: 'cid', client, logger: quiet });
    assert.deepEqual(await backends.request('admin', { path: '/admin/workshops' }), { items: [] });
    assert.equal(sent[0].FunctionName, 'arn:admin');
    assert.equal(JSON.parse(Buffer.from(sent[0].Payload).toString()).requestContext.authorizer.userId, OPERATOR.sub);
    await assert.rejects(() => backends.request('admin', { path: '/x' }), (e) => /failed/.test(e.message) && !/boom/.test(e.message));
    await assert.rejects(() => backends.request('okra', { path: '/x' }), /not connected/);
  });
});

describe('merge updates', () => {
  const product = {
    id: 'p1', slug: 'tee', name: 'Tee', short_description: null, description: 'd', status: 'active', kind: 'merchandise',
    fulfillment_type: 'shipping', is_public: true, is_featured: false, currency: 'usd', unit_amount_cents: 2000,
    statement_descriptor: null, nonprofit_program: null, impact_summary: null,
    image_url: 'https://cdn/derived.jpg', legacy_image_url: null, metadata: { a: 1 },
    variations: [{ name: 'Size', values: ['S', 'M'] }],
    images: [{ id: 'img-1', sort_order: 0, alt_text: 'front', variation_match: {}, url: 'https://cdn/1.jpg' }]
  };

  it('keeps images, options and the stored image url when only the price changes', () => {
    const payload = mergeProductUpdate(product, { unit_amount_cents: 2500, name: undefined });
    assert.equal(payload.unit_amount_cents, 2500);
    assert.equal(payload.name, 'Tee');
    assert.equal(payload.image_url, null);
    assert.deepEqual(payload.images, [{ id: 'img-1', sort_order: 0, alt_text: 'front', variation_match: {} }]);
    assert.deepEqual(payload.variations, product.variations);
    assert.equal('id' in payload, false);
  });

  it('replaces images in the order given', () => {
    const payload = mergeProductUpdate(product, { images: [{ id: 'img-2' }, { id: 'img-1', alt_text: 'x' }] });
    assert.deepEqual(payload.images.map((i) => [i.id, i.sort_order]), [['img-2', 0], ['img-1', 1]]);
  });

  it('merges workshop changes over the current workshop', () => {
    const payload = mergeWorkshopUpdate(
      { id: 'w', slug: 's', title: 'T', status: 'open', is_paid: true, price_cents: 2500, currency: 'usd', capacity: 10, signup_counts: {} },
      { status: 'closed' }
    );
    assert.equal(payload.status, 'closed');
    assert.equal(payload.price_cents, 2500);
    assert.equal(payload.capacity, 10);
    assert.equal('signup_counts' in payload, false);
  });
});

describe('the endpoint', () => {
  let keys;
  let operators;
  let fake;
  let endpoint;
  let responder;

  beforeEach(() => {
    keys = new MemoryKeyStore();
    operators = new StaticOperatorDirectory([OPERATOR.username]);
    responder = () => ({ statusCode: 200, body: '{}' });
    endpoint = mcpEndpoint({
      keys,
      operators,
      logger: quiet,
      backendsFor: (operator, correlationId) => {
        fake = new FakeBackends((service, event) => responder(service, event), { operator, correlationId });
        return fake;
      }
    });
  });

  async function rpc(key, method, params = {}, headers = {}) {
    const res = await endpoint(new Request('https://api.example.org/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': VERSION,
        'mcp-method': method,
        ...(method === 'tools/call' ? { 'mcp-name': String(params.name) } : {}),
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...headers
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } }
      })
    }));
    return { status: res.status, headers: res.headers, body: await res.json() };
  }

  const call = async (key, name, args = {}) => (await rpc(key, 'tools/call', { name, arguments: args })).body.result;
  const toolNames = async (key) => (await rpc(key, 'tools/list')).body.result.tools.map((t) => t.name).sort();
  const mint = async (scopes) => (await mintKey(keys, { label: 'agent', scopes, operator: OPERATOR })).key;

  it('refuses no key, a bad key, a revoked key, and a key whose operator lost admin', async () => {
    assert.equal((await rpc(null, 'tools/list')).status, 401);
    assert.equal((await rpc('ogfmcp_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'tools/list')).status, 401);
    const { key, info } = await mintKey(keys, { label: 'agent', scopes: ['store:read'], operator: OPERATOR });
    const ok = await rpc(key, 'tools/list');
    assert.equal(ok.status, 200);
    assert.ok(ok.headers.get('x-correlation-id'));
    operators.admins.delete(OPERATOR.username);
    assert.equal((await rpc(key, 'tools/list')).status, 403);
    operators.admins.add(OPERATOR.username);
    await revokeKey(keys, info.id);
    assert.equal((await rpc(key, 'tools/list')).status, 401);
  });

  it('refuses with 503 when the operator cannot be checked', async () => {
    const key = await mint(['store:read']);
    operators.isAdmin = async () => {
      throw new Error('cognito down');
    };
    assert.equal((await rpc(key, 'tools/list')).status, 503);
  });

  it('refuses browser origins', async () => {
    const key = await mint(['store:read']);
    assert.equal((await rpc(key, 'tools/list', {}, { origin: 'https://evil.example' })).status, 403);
  });

  it('advertises the 2026-07-28 revision', async () => {
    const { status, body } = await rpc(await mint(['reports:read']), 'server/discover');
    assert.equal(status, 200);
    assert.ok(body.result.supportedVersions.includes(VERSION));
  });

  it('registers only the tools a key\'s scopes reach', async () => {
    assert.deepEqual(await toolNames(await mint(['store:read'])), ['get_store_product', 'list_store_orders', 'list_store_products', 'whoami']);
    const write = await toolNames(await mint(['store:write', 'queues:write']));
    assert.ok(['import_bulk_mail_results', 'set_nonprofit_authorization', 'set_bulk_mail_supplies', 'set_bulk_mail_address_quality', 'record_bulk_mail_progress', 'close_bulk_mail_batch', 'mark_bulk_mail_batch_sent', 'cancel_bulk_mail_batch'].every((t) => write.includes(t)));
    assert.ok(write.includes('create_store_product') && write.includes('archive_store_product'));
    assert.deepEqual(await toolNames(await mint(['reports:read'])), ['estimate_seed_mailing_cost', 'get_dashboard_stats', 'get_pay_it_forward_report', 'get_revenue', 'get_seed_fulfillment_report', 'get_sponsorship_report', 'list_activity', 'whoami']);
    const queues = await toolNames(await mint(['queues:read']));
    assert.ok(queues.includes('whats_pending') && !queues.includes('mark_seed_request_done'));
    // Bulk mail: a read key can look, only a write key can record, close, send or cancel.
    assert.ok(['list_bulk_mail_batches', 'get_bulk_mail_batch', 'export_bulk_mail_addresses'].every((t) => queues.includes(t)));
    assert.ok(['import_bulk_mail_results', 'set_nonprofit_authorization', 'set_bulk_mail_supplies', 'set_bulk_mail_address_quality', 'record_bulk_mail_progress', 'close_bulk_mail_batch', 'mark_bulk_mail_batch_sent', 'cancel_bulk_mail_batch'].every((t) => !queues.includes(t)));

    const readKey = await mint(['queues:read']);
    const refused = await rpc(readKey, 'tools/call', { name: 'mark_seed_request_done', arguments: { id: OPERATOR.sub } });
    assert.ok(refused.body.error?.code ?? refused.body.result?.isError);
    assert.equal(fake.calls.length, 0);
  });

  it('every tool says whether it only reads', async () => {
    const { body } = await rpc(await mint(['all:write']), 'tools/list');
    assert.ok(body.result.tools.length >= 30);
    for (const tool of body.result.tools) {
      assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', tool.name);
      assert.ok(tool.description.length > 20, tool.name);
    }
  });

  it('whoami names the operator by email only', async () => {
    const result = await call(await mint(['store:read']), 'whoami');
    assert.deepEqual(result.structuredContent.operator, { email: OPERATOR.email });
    assert.ok(!JSON.stringify(result).includes(OPERATOR.sub));
  });

  it('marks a seed request done through the okra admin API, as the operator', async () => {
    responder = () => ({ statusCode: 200, body: JSON.stringify({ id: OPERATOR.sub, requestStatus: 'handled' }) });
    const result = await call(await mint(['queues:write']), 'mark_seed_request_done', {
      id: OPERATOR.sub,
      review_notes: 'Mailed Tuesday',
      map_location: { lat: 30.1, lng: -97.7, precision: 'city' }
    });
    assert.equal(result.structuredContent.requestStatus, 'handled');
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'okra');
    assert.equal(event.httpMethod, 'POST');
    assert.equal(event.path, `/requests/${OPERATOR.sub}/statuses`);
    assert.deepEqual(JSON.parse(event.body), { status: 'handled', review_notes: 'Mailed Tuesday', map_location: { lat: 30.1, lng: -97.7, precision: 'city' } });
    assert.equal(event.requestContext.authorizer.sub, OPERATOR.sub);
  });

  it('reads the pay-it-forward report from the okra admin API, passing the range through', async () => {
    responder = () => ({ statusCode: 200, body: JSON.stringify({ cohort: { totals: { eligibleRequests: 4, eligibleConversionRate: 0.5 } } }) });
    const result = await call(await mint(['reports:read']), 'get_pay_it_forward_report', {
      from: '2026-11-30',
      to: '2026-12-14',
      granularity: 'week'
    });
    assert.equal(result.structuredContent.cohort.totals.eligibleConversionRate, 0.5);
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'okra');
    assert.equal(event.httpMethod, 'GET');
    assert.equal(event.path, '/reports/pay-it-forward');
    assert.deepEqual(event.queryStringParameters, { from: '2026-11-30', to: '2026-12-14', granularity: 'week' });
  });

  it('reads the sponsorship report from the okra admin API, passing the range through (#456)', async () => {
    responder = () => ({ statusCode: 200, body: JSON.stringify({ sponsorships: { settledGifts: 2, estimatedFundedPackets: 272 } }) });
    const result = await call(await mint(['reports:read']), 'get_sponsorship_report', { from: '2026-12-01', granularity: 'month' });
    assert.equal(result.structuredContent.sponsorships.estimatedFundedPackets, 272);
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'okra');
    assert.equal(event.httpMethod, 'GET');
    assert.equal(event.path, '/reports/sponsorships');
    assert.deepEqual(event.queryStringParameters, { from: '2026-12-01', granularity: 'month' });
  });

  it('reads the seed fulfillment report and cost estimate from the okra admin API (#455)', async () => {
    responder = () => ({ statusCode: 200, body: JSON.stringify({ budget: { budgetSet: false, thresholds: [] } }) });
    const report = await call(await mint(['reports:read']), 'get_seed_fulfillment_report', { from: '2026-12-01', granularity: 'week' });
    assert.equal(report.structuredContent.budget.budgetSet, false);
    assert.equal(fake.calls[0].event.path, '/reports/seed-fulfillment');
    assert.deepEqual(fake.calls[0].event.queryStringParameters, { from: '2026-12-01', granularity: 'week' });

    responder = () => ({ statusCode: 200, body: JSON.stringify({ basis: 'estimate', packets: 10, totalCents: 890 }) });
    const estimate = await call(await mint(['reports:read']), 'estimate_seed_mailing_cost', { packets: 10 });
    assert.equal(estimate.structuredContent.totalCents, 890);
    assert.equal(fake.calls[0].event.path, '/reports/seed-fulfillment/estimate');
    assert.deepEqual(fake.calls[0].event.queryStringParameters, { packets: '10' });
  });

  it('restricts the waitlist switch and patches only that setting, including retries', async () => {
    const name = 'set_seed_waitlist_enabled';
    const denied = await rpc(await mint(['queues:read']), 'tools/call', { name, arguments: { enabled: true } });
    assert.ok(denied.body.error?.code ?? denied.body.result?.isError);
    assert.equal(fake.calls.length, 0);
    const settings = { version: 4, waitlistEnabled: false, postageCents: 78, monthlyBudgetCents: 3000, alertThresholdsPercent: [75] };
    responder = (_service, event) => {
      if (event.path === '/requests/waitlist') return { statusCode: 200, body: '{"total":3}' };
      assert.equal(event.path, '/settings/seed-fulfillment');
      let changed = false;
      if (event.httpMethod === 'PUT') {
        const patch = JSON.parse(event.body);
        assert.deepEqual(patch, { expected_version: settings.version, waitlist_enabled: patch.waitlist_enabled });
        changed = settings.waitlistEnabled !== patch.waitlist_enabled;
        if (changed) settings.version++;
        settings.waitlistEnabled = patch.waitlist_enabled;
      }
      return { statusCode: 200, body: JSON.stringify({ settings, changed }) };
    };
    for (const enabled of [true, true, false]) {
      const previousWaitlistEnabled = settings.waitlistEnabled;
      const result = await call(await mint(['queues:write']), name, { enabled });
      assert.deepEqual(result.structuredContent, {
        previousWaitlistEnabled, waitlistEnabled: enabled, changed: previousWaitlistEnabled !== enabled, total: 3
      });
    }
    assert.equal(settings.version, 6);
  });

  it('returns the confirmed waitlist change if the subsequent count lookup fails', async () => {
    responder = (_service, event) => {
      if (event.path === '/requests/waitlist') return { statusCode: 504, body: '{"message":"Timed out"}' };
      const updated = event.httpMethod === 'PUT';
      return { statusCode: 200, body: JSON.stringify({
        changed: updated, settings: { version: updated ? 5 : 4, waitlistEnabled: updated }
      }) };
    };
    const result = await call(await mint(['queues:write']), 'set_seed_waitlist_enabled', { enabled: true });
    assert.ok(!result.isError);
    assert.deepEqual(result.structuredContent, {
      previousWaitlistEnabled: false, waitlistEnabled: true, changed: true, total: null
    });
    assert.deepEqual(fake.calls.map(({ event }) => [event.httpMethod, event.path]), [
      ['GET', '/settings/seed-fulfillment'],
      ['PUT', '/settings/seed-fulfillment'],
      ['GET', '/requests/waitlist']
    ]);
  });

  it('releases the next N waitlisted seed requests by naming the last one, so a retry is a no-op', async () => {
    const ids = ['0a0b0c0d-0000-4000-8000-000000000001', '0a0b0c0d-0000-4000-8000-000000000002', '0a0b0c0d-0000-4000-8000-000000000003'];
    responder = (_service, event) => event.httpMethod === 'GET'
      ? { statusCode: 200, body: JSON.stringify({ waitlistEnabled: true, total: 3, data: ids.map((id, i) => ({ id, waitlistPosition: i + 1 })) }) }
      : { statusCode: 200, body: JSON.stringify({ released: [{ id: ids[0] }, { id: ids[1] }], skipped: [], remaining: 1 }) };
    const result = await call(await mint(['queues:write']), 'release_seed_waitlist', { count: 2 });
    assert.equal(result.structuredContent.throughId, ids[1]);
    const post = fake.calls.find((c) => c.event.httpMethod === 'POST');
    assert.equal(post.event.path, '/requests/waitlist/releases');
    assert.deepEqual(JSON.parse(post.event.body), { through_id: ids[1] });

    const refused = await call(await mint(['queues:write']), 'release_seed_waitlist', { count: 1, through_id: ids[0] });
    assert.equal(refused.isError, true);
  });

  it('updates a product by merging with the current one', async () => {
    const id = '0a0b0c0d-0000-4000-8000-000000000001';
    const current = {
      id, slug: 'tee', name: 'Tee', status: 'active', kind: 'merchandise', fulfillment_type: 'shipping',
      is_public: true, is_featured: false, currency: 'usd', unit_amount_cents: 2000, metadata: {}, variations: [],
      legacy_image_url: null, images: [{ id: '0a0b0c0d-0000-4000-8000-0000000000aa', sort_order: 0, alt_text: null, variation_match: {} }]
    };
    responder = (_service, event) => {
      if (event.httpMethod === 'GET') return { statusCode: 200, body: JSON.stringify({ items: [current] }) };
      return { statusCode: 200, body: JSON.stringify({ ...current, ...JSON.parse(event.body) }) };
    };
    const result = await call(await mint(['store:write']), 'update_store_product', { id, unit_amount_cents: 2400, idempotency_key: 'price-bump-1' });
    assert.equal(result.isError, undefined);
    const put = fake.calls.find((c) => c.event.httpMethod === 'PUT').event;
    assert.equal(put.path, `/admin/store/products/${id}`);
    assert.equal(put.headers['idempotency-key'], 'price-bump-1');
    const body = JSON.parse(put.body);
    assert.equal(body.unit_amount_cents, 2400);
    assert.equal(body.images.length, 1);
    assert.equal(body.name, 'Tee');
  });

  it('asks the store to filter orders, and reports its count of every match', async () => {
    const waiting = { id: 'old', status: 'paid', fulfillmentStatus: 'unfulfilled' };
    responder = () => ({ statusCode: 200, body: JSON.stringify({ items: [waiting], total: 1 }) });
    const result = await call(await mint(['store:read']), 'list_store_orders', { status: 'paid', fulfillment_status: 'unfulfilled' });
    assert.deepEqual(result.structuredContent, { total: 1, items: [waiting] });
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'store');
    assert.equal(event.path, '/admin/orders');
    assert.deepEqual(event.queryStringParameters, { status: 'paid', fulfillmentStatus: 'unfulfilled' });
  });

  it('sets an order\'s fulfillment status through the store API, safe to repeat', async () => {
    const id = '0a0b0c0d-0000-4000-8000-000000000003';
    responder = (_s, event) => ({ statusCode: 200, body: JSON.stringify({ id, ...JSON.parse(event.body) }) });
    const key = await mint(['store:write']);
    for (let i = 0; i < 2; i += 1) {
      const result = await call(key, 'set_store_order_fulfillment', { id, fulfillment_status: 'shipped' });
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.structuredContent.order, { id, fulfillmentStatus: 'shipped' });
    }
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'store');
    assert.equal(event.httpMethod, 'PUT');
    assert.equal(event.path, `/admin/orders/${id}/fulfillment`);
    assert.deepEqual(JSON.parse(event.body), { fulfillmentStatus: 'shipped' });
    assert.equal(event.requestContext.authorizer.isAdmin, 'true');
  });

  it('reports an unknown, unpaid or forbidden order change as a tool error', async () => {
    const id = '0a0b0c0d-0000-4000-8000-000000000003';
    const key = await mint(['store:write']);
    for (const [statusCode, error] of [[404, 'Order not found'], [409, 'Conflict: only paid orders can be fulfilled'], [403, 'Forbidden: administrators only']]) {
      responder = () => ({ statusCode, body: JSON.stringify({ error }) });
      const result = await call(key, 'set_store_order_fulfillment', { id, fulfillment_status: 'fulfilled' });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, `${statusCode}: ${error}`);
    }
  });

  it('refuses a bad fulfillment status, and a read key, without calling the store API', async () => {
    const id = '0a0b0c0d-0000-4000-8000-000000000003';
    for (const [scope, fulfillment_status] of [['store:write', 'lost'], ['store:read', 'shipped']]) {
      const result = await rpc(await mint([scope]), 'tools/call', {
        name: 'set_store_order_fulfillment',
        arguments: { id, fulfillment_status }
      });
      assert.ok(result.body.error || result.body.result.isError);
    }
    assert.equal(fake.calls.length, 0);
  });

  it('passes a service\'s validation message back as a tool error', async () => {
    responder = () => ({ statusCode: 400, body: JSON.stringify({ error: 'slug must be lowercase kebab-case' }) });
    const result = await call(await mint(['store:write']), 'create_store_product', {
      slug: 'ok-slug', name: 'X', kind: 'merchandise', fulfillment_type: 'shipping', unit_amount_cents: 100
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /slug must be lowercase/);
    assert.equal(JSON.parse(fake.calls[0].event.body).status, 'draft');
  });

  it('content keys read and set the site announcement on the admin API', async () => {
    assert.deepEqual(await toolNames(await mint(['content:read'])), ['get_impact_metrics', 'get_site_announcement', 'get_testimonials', 'whoami']);
    const write = await toolNames(await mint(['content:write']));
    assert.ok(write.includes('set_site_announcement'));

    responder = (_s, event) => ({ statusCode: 200, body: event.body ?? JSON.stringify({ enabled: false, message: '' }) });
    const result = await call(await mint(['content:write']), 'set_site_announcement', {
      enabled: true,
      message: 'Seed requests are taking longer than usual.'
    });
    assert.equal(result.isError, undefined);
    const sent = fake.calls.at(-1).event;
    assert.equal(sent.httpMethod, 'PUT');
    assert.equal(sent.path, '/admin/site-announcement');
    assert.deepEqual(JSON.parse(sent.body), {
      enabled: true,
      message: 'Seed requests are taking longer than usual.',
      link_url: null,
      link_label: null
    });
  });

  it('rejects bad arguments without calling the service', async () => {
    const result = await rpc(await mint(['store:write']), 'tools/call', {
      name: 'create_store_product',
      arguments: { slug: 'Not A Slug', name: 'X', kind: 'nope', fulfillment_type: 'shipping', unit_amount_cents: -1 }
    });
    assert.ok(result.body.error || result.body.result.isError);
    assert.equal(fake.calls.length, 0);
  });

  it('will not delete a workshop unless the slug confirms it', async () => {
    const id = '0a0b0c0d-0000-4000-8000-000000000002';
    responder = (_s, event) => (event.httpMethod === 'GET'
      ? { statusCode: 200, body: JSON.stringify({ id, slug: 'spring-planting' }) }
      : { statusCode: 200, body: JSON.stringify({ deleted: true, id }) });
    const key = await mint(['workshops:write']);
    const wrong = await call(key, 'delete_workshop', { id, confirm_slug: 'fall-harvest' });
    assert.equal(wrong.isError, true);
    assert.equal(fake.calls.some((c) => c.event.httpMethod === 'DELETE'), false);
    const right = await call(key, 'delete_workshop', { id, confirm_slug: 'spring-planting' });
    assert.equal(right.structuredContent.deleted, true);
  });

  it('gives receipt and expense access only to the corresponding scopes', async () => {
    const reader = await mint(['expenses:read']);
    const writer = await mint(['expenses:write']);
    assert.deepEqual(await toolNames(reader), ['get_expense_receipt', 'list_expenses', 'list_in_kind_contributions', 'list_offline_donations', 'whoami']);
    const tools = (await rpc(writer, 'tools/list')).body.result.tools;
    assert.equal(tools.find(t => t.name === 'void_expense').annotations.destructiveHint, true);
    assert.equal(tools.find(t => t.name === 'record_expense').annotations.idempotentHint, true);
    await call(reader, 'void_expense', { id: OPERATOR.sub, entry_date: '2026-01-01' });
    assert.equal(fake.calls.length, 0);
    assert.ok(!(await toolNames(await mint(['reports:write']))).includes('list_expenses'));
  });

  it('limits the ledger to expenses and never counts voided amounts', async () => {
    const reader = await mint(['expenses:read']);
    const range = { from: '2026-01-01', to: '2026-01-31' };
    const active = { kind: 'expense', amountCents: 125, hasReceipt: true };
    const voided = { kind: 'expense', amountCents: 175, voidedAt: '2026-01-04' };
    responder = () => ({ statusCode: 200, body: JSON.stringify({
      entries: [active, voided, { kind: 'income', amountCents: 500 }]
    }) });
    const list = async args => (await call(reader, 'list_expenses', args)).structuredContent;
    assert.deepEqual(await list(range), { entries: [active], totalCents: 125 });
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'admin');
    assert.equal(event.path, '/admin/finance/entries');
    assert.deepEqual(event.queryStringParameters, range);
    assert.deepEqual(await list({ ...range, status: 'all' }), { entries: [active, voided], totalCents: 125 });
    assert.deepEqual(await list({ ...range, status: 'voided' }), { entries: [voided], totalCents: 0 });
    const invalid = await call(reader, 'list_expenses', { ...range, from: '2026-02-01' });
    assert.equal(invalid.isError, true);
    assert.equal(fake.calls.length, 0);
  });

  it('uses a stable entry ID on retries and returns ledger conflicts', async () => {
    const writer = await mint(['expenses:write']);
    const args = { id: OPERATOR.sub, entry_date: '2026-01-01', amount_cents: 125, description: ' Seeds ' };
    responder = () => ({ statusCode: 200, body: JSON.stringify({ id: args.id }) });
    for (let i = 0; i < 2; i++) {
      const saved = await call(writer, 'record_expense', args);
      assert.deepEqual(saved.structuredContent, { id: args.id });
      const [{ event }] = fake.calls;
      assert.equal(event.httpMethod, 'PUT');
      assert.equal(event.requestContext.authorizer.userId, OPERATOR.sub);
      assert.deepEqual(JSON.parse(event.body), {
        id: args.id, kind: 'expense', amountCents: 125, entryDate: args.entry_date, description: 'Seeds'
      });
    }
    responder = () => ({ statusCode: 409, body: '{"message":"Entry ID already used."}' });
    const conflict = await call(writer, 'record_expense', { ...args, amount_cents: 200 });
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0].text, /409.*already used/);
    assert.equal(fake.calls.length, 1);
    for (const change of [{ amount_cents: 0 }, { amount_cents: 1.2 }, { entry_date: '2026-02-29' },
      { id: 'invalid' }, { description: '  ' }, { kind: 'income' }, { receipt: 'bad', receipt_from_id: args.id }]) {
      await call(writer, 'record_expense', { ...args, ...change });
      assert.equal(fake.calls.length, 0);
    }
  });

  it('supports a 2 MiB JPEG, displays it once as an image and can reuse it for a correction', async () => {
    const writer = await mint(['expenses:write']);
    const args = { id: OPERATOR.sub, entry_date: '2026-01-01', amount_cents: 125, description: 'Seeds' };
    // Pad a real JPEG to the transport limit with legal comment segments.
    const jpeg = Buffer.from(fixture.jpegBase64, 'base64');
    const segments = [jpeg.subarray(0, 2)];
    for (let remaining = 2097152 - jpeg.length; remaining > 0;) {
      const comment = Buffer.alloc(Math.min(65000, remaining));
      comment.writeUInt16BE(0xfffe);
      comment.writeUInt16BE(comment.length - 2, 2);
      segments.push(comment);
      remaining -= comment.length;
    }
    const receipt = Buffer.concat([...segments, jpeg.subarray(2)]).toString('base64');
    responder = (_service, event) => ({
      statusCode: 200, body: JSON.stringify(event.httpMethod === 'GET' ? { receipt } : { id: JSON.parse(event.body).id })
    });
    await call(writer, 'record_expense', { ...args, receipt });
    assert.equal(JSON.parse(fake.calls[0].event.body).receipt, receipt);
    const image = await call(writer, 'get_expense_receipt', { id: args.id });
    assert.deepEqual(fake.calls[0].event.queryStringParameters, { receiptId: args.id });
    assert.deepEqual(image.content, [{ type: 'image', mimeType: 'image/jpeg', data: receipt }]);
    assert.equal(image.structuredContent, undefined);
    await call(writer, 'record_expense', { ...args, id: crypto.randomUUID(), receipt_from_id: args.id });
    assert.equal(fake.calls[0].event.queryStringParameters.receiptId, args.id);
    assert.equal(JSON.parse(fake.calls[1].event.body).receipt, receipt);
    responder = () => ({ statusCode: 404, body: '{"message":"Receipt not found."}' });
    const missing = await call(writer, 'get_expense_receipt', { id: args.id });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /Receipt not found/);
  });

  it('attaches a PDF by expense ID and serves the file as a binary resource', async () => {
    const writer = await mint(['expenses:write']);
    const reader = await mint(['expenses:read']);
    const id = OPERATOR.sub;
    const receipt = fixture.pdfBase64;
    responder = (_service, event) => ({
      statusCode: 200, body: JSON.stringify(event.httpMethod === 'GET'
        ? { receipt, mimeType: 'application/pdf' } : { id, hasReceipt: true })
    });
    await call(reader, 'attach_expense_receipt', { id, receipt });
    assert.equal(fake.calls.length, 0);
    const saved = await call(writer, 'attach_expense_receipt', { id, receipt });
    assert.equal(saved.structuredContent.hasReceipt, true);
    assert.equal(fake.calls[0].event.httpMethod, 'PUT');
    assert.deepEqual(JSON.parse(fake.calls[0].event.body), { id, receipt, action: 'attach_receipt' });
    const pdf = await call(reader, 'get_expense_receipt', { id });
    assert.deepEqual(pdf.content, [{ type: 'resource', resource: {
      uri: `urn:uuid:${id}`, mimeType: 'application/pdf', blob: receipt
    } }]);
    responder = () => ({ statusCode: 409, body: '{"error":"Receipt already attached."}' });
    const conflict = await call(writer, 'attach_expense_receipt', { id, receipt });
    assert.match(conflict.content[0].text, /409/);
  });

  it('checks the expense and date before voiding and refuses income', async () => {
    const writer = await mint(['expenses:write']);
    const args = { id: OPERATOR.sub, entry_date: '2026-01-01' };
    const row = { id: args.id, kind: 'income' };
    responder = (_service, event) => ({
      statusCode: 200, body: JSON.stringify(event.httpMethod === 'GET' ? { entries: [row] } : { id: row.id, voided: true })
    });
    assert.equal((await call(writer, 'void_expense', args)).isError, true);
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(fake.calls[0].event.queryStringParameters, { from: args.entry_date, to: args.entry_date });
    row.kind = 'expense';
    assert.equal((await call(writer, 'void_expense', args)).structuredContent.voided, true);
    assert.equal(fake.calls[1].event.httpMethod, 'PUT');
    assert.deepEqual(JSON.parse(fake.calls[1].event.body), { id: args.id, action: 'void' });
    row.voidedAt = '2026-01-02';
    assert.equal((await call(writer, 'void_expense', args)).structuredContent.voided, true);
    assert.equal(fake.calls.length, 1);
  });

  it('gives in-kind contribution tools to the expenses scope, writes only to writers', async () => {
    const reader = await mint(['expenses:read']);
    const writer = await mint(['expenses:write']);
    const tools = (await rpc(writer, 'tools/list')).body.result.tools;
    for (const name of ['acknowledge_in_kind_contribution', 'list_in_kind_contributions',
      'record_in_kind_contribution', 'void_in_kind_contribution']) {
      assert.ok(tools.some(t => t.name === name), name);
    }
    assert.equal(tools.find(t => t.name === 'void_in_kind_contribution').annotations.destructiveHint, true);
    assert.equal(tools.find(t => t.name === 'record_in_kind_contribution').annotations.idempotentHint, true);
    await call(reader, 'record_in_kind_contribution', { id: OPERATOR.sub });
    assert.equal(fake.calls.length, 0);
    assert.ok(!(await toolNames(await mint(['reports:write']))).includes('list_in_kind_contributions'));
  });

  it('lists in-kind contributions with totals that never count voids', async () => {
    const reader = await mint(['expenses:read']);
    const range = { from: '2026-01-01', to: '2026-12-31' };
    const goods = { id: 'a', category: 'goods', valueCents: 24000, acknowledgedOn: '2026-03-02', voidedAt: null };
    const services = { id: 'b', category: 'services', valueCents: 50000, acknowledgedOn: null, voidedAt: null };
    const voided = { id: 'c', category: 'goods', valueCents: 9000, acknowledgedOn: null, voidedAt: '2026-03-03' };
    responder = () => ({ statusCode: 200, body: JSON.stringify({ contributions: [goods, services, voided] }) });
    const list = async args => (await call(reader, 'list_in_kind_contributions', args)).structuredContent;
    assert.deepEqual(await list(range), {
      contributions: [goods, services], totalCents: 74000,
      byCategory: { goods: 24000, services: 50000, facilities: 0, other: 0 }
    });
    const [{ service, event }] = fake.calls;
    assert.equal(service, 'admin');
    assert.equal(event.path, '/admin/finance/in-kind');
    assert.deepEqual(event.queryStringParameters, range);
    assert.equal((await list({ ...range, status: 'all' })).totalCents, 74000);
    assert.deepEqual((await list({ ...range, status: 'voided' })).contributions, [voided]);
    assert.deepEqual((await list({ ...range, unacknowledged_only: true })).contributions, [services]);
    const invalid = await call(reader, 'list_in_kind_contributions', { ...range, from: '2027-01-01' });
    assert.equal(invalid.isError, true);
    assert.equal(fake.calls.length, 0);
  });

  it('records, acknowledges and voids in-kind contributions as the operator', async () => {
    const writer = await mint(['expenses:write']);
    const args = {
      id: OPERATOR.sub, received_date: '2026-03-01', donor_name: ' Rio Farm Supply ', category: 'goods',
      description: 'Twenty bags of compost', value_cents: 24000, valuation_basis: 'Donor invoice'
    };
    responder = (_service, event) => ({ statusCode: 200, body: JSON.stringify({ id: JSON.parse(event.body).id }) });
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await call(writer, 'record_in_kind_contribution', args)).structuredContent, { id: args.id });
      const [{ event }] = fake.calls;
      assert.equal(event.httpMethod, 'PUT');
      assert.equal(event.path, '/admin/finance/in-kind');
      assert.equal(event.requestContext.authorizer.userId, OPERATOR.sub);
      assert.deepEqual(JSON.parse(event.body), {
        id: args.id, receivedDate: '2026-03-01', donorName: 'Rio Farm Supply', donorEmail: null, category: 'goods',
        description: 'Twenty bags of compost', valueCents: 24000, valuationBasis: 'Donor invoice'
      });
    }
    await call(writer, 'record_in_kind_contribution', { ...args, donor_email: 'rio@example.org' });
    assert.equal(JSON.parse(fake.calls[0].event.body).donorEmail, 'rio@example.org');
    for (const change of [{ value_cents: 0 }, { value_cents: 1.5 }, { received_date: '2026-02-29' }, { id: 'nope' },
      { donor_name: ' ' }, { category: 'cash' }, { valuation_basis: '' }, { donor_email: 'nope' }, { extra: true }]) {
      await call(writer, 'record_in_kind_contribution', { ...args, ...change });
      assert.equal(fake.calls.length, 0);
    }
    responder = () => ({ statusCode: 409, body: '{"message":"Contribution ID already used."}' });
    const conflict = await call(writer, 'record_in_kind_contribution', args);
    assert.match(conflict.content[0].text, /409.*already used/);

    responder = () => ({ statusCode: 200, body: JSON.stringify({ id: args.id, acknowledgedOn: '2026-03-04' }) });
    await call(writer, 'acknowledge_in_kind_contribution', { id: args.id, acknowledged_on: '2026-03-04' });
    assert.deepEqual(JSON.parse(fake.calls[0].event.body), { id: args.id, action: 'acknowledge', acknowledgedOn: '2026-03-04' });
    responder = () => ({ statusCode: 200, body: JSON.stringify({ id: args.id, voided: true }) });
    assert.equal((await call(writer, 'void_in_kind_contribution', { id: args.id })).structuredContent.voided, true);
    assert.deepEqual(JSON.parse(fake.calls[0].event.body), { id: args.id, action: 'void' });
  });

  it('lists pending bees by default and restricts cutting to writers', async () => {
    responder = () => ({ statusCode: 200, body: '{"data":[],"total":0}' });
    const reader = await mint(['queues:read']);
    await call(reader, 'list_donor_bees', {});
    assert.equal(fake.calls[0].event.path, '/donor-bees');
    assert.equal(fake.calls[0].event.queryStringParameters.status, 'pending');
    const args = { id: OPERATOR.sub, status: 'cut' };
    await call(reader, 'set_donor_bee_status', args);
    assert.equal(fake.calls.length, 0);
    await call(await mint(['queues:write']), 'set_donor_bee_status', args);
    assert.equal(fake.calls[0].event.path, `/donor-bees/${args.id}/statuses`);
    assert.deepEqual(JSON.parse(fake.calls[0].event.body), { status: 'cut' });
  });

  it('whats_pending reports each queue, and a failing service without failing the rest', async () => {
    responder = (service, event) => {
      if (service === 'grn') return { statusCode: 500, body: '{}' };
      if (event.path === '/requests') return { statusCode: 200, body: JSON.stringify({ data: [{ id: 'r1' }, { id: 'r2' }], total: 7 }) };
      return { statusCode: 200, body: JSON.stringify({ data: [{ id: 's1' }], total: 1 }) };
    };
    const result = await call(await mint(['queues:read']), 'whats_pending', { preview: 1 });
    const out = result.structuredContent;
    assert.equal(out.donor_bees.pending, 1);
    assert.equal(out.seed_requests.open, 7);
    assert.equal(out.seed_requests.oldest.length, 1);
    assert.equal(out.okra_submissions.pending, 1);
    assert.match(out.api_access_requests.error, /failed/);
  });

  it('whats_pending lists in-kind donors owed an acknowledgment only for keys with expenses access', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(new Date());
    const since = `${Number(today.slice(0, 4)) - 1}-01-01`;
    const row = (id, receivedDate, valueCents, extra = {}) => ({
      id, receivedDate, valueCents, donorName: `Donor ${id}`, donorEmail: null, category: 'goods',
      description: 'Compost', valuationBasis: 'Invoice', acknowledgedOn: null, voidedAt: null, ...extra
    });
    const contributions = [
      row('newer', today, 30000),
      row('older', since, 25000, { donorEmail: 'older@example.org' }),
      row('small', today, 24999),
      row('thanked', since, 90000, { acknowledgedOn: since }),
      row('voided', since, 90000, { voidedAt: '2026-01-02T00:00:00Z' })
    ];
    responder = (service) => service === 'admin'
      ? { statusCode: 200, body: JSON.stringify({ contributions }) }
      : { statusCode: 200, body: JSON.stringify({ data: [], total: 0 }) };

    const queuesOnly = (await call(await mint(['queues:read']), 'whats_pending', {})).structuredContent;
    assert.equal('in_kind_acknowledgments' in queuesOnly, false);
    assert.equal(fake.calls.some((c) => c.service === 'admin'), false);

    const out = (await call(await mint(['queues:read', 'expenses:read']), 'whats_pending', { preview: 5 })).structuredContent;
    const admin = fake.calls.filter((c) => c.event.path === '/admin/finance/in-kind');
    assert.equal(admin.length, 1);
    assert.deepEqual(admin[0].event.queryStringParameters, { from: since, to: today });
    assert.deepEqual(out.in_kind_acknowledgments, {
      since, owed: 2, under_threshold: 1,
      oldest: [
        { id: 'older', receivedDate: since, donorName: 'Donor older', donorEmail: 'older@example.org', category: 'goods', description: 'Compost', valueCents: 25000 },
        { id: 'newer', receivedDate: today, donorName: 'Donor newer', donorEmail: null, category: 'goods', description: 'Compost', valueCents: 30000 }
      ]
    });
    const one = (await call(await mint(['all:read']), 'whats_pending', { preview: 1 })).structuredContent;
    assert.deepEqual(one.in_kind_acknowledgments.oldest.map((r) => r.id), ['older']);

    responder = (service) => service === 'admin' ? { statusCode: 500, body: '{}' } : { statusCode: 200, body: '{"data":[],"total":0}' };
    const failing = (await call(await mint(['queues:read', 'expenses:write']), 'whats_pending', {})).structuredContent;
    assert.match(failing.in_kind_acknowledgments.error, /admin API failed/);
    assert.equal(failing.seed_requests.open, 0);
  });
});

describe('lambda adapter', () => {
  it('converts a REST v1 event to a Request and a Response back', async () => {
    const request = toRequest({
      httpMethod: 'POST',
      path: '/mcp',
      headers: { Host: 'api.example.org', 'Content-Type': 'application/json' },
      multiValueQueryStringParameters: { a: ['1', '2'] },
      body: Buffer.from('{"x":1}').toString('base64'),
      isBase64Encoded: true
    });
    assert.equal(request.url, 'https://api.example.org/mcp?a=1&a=2');
    assert.equal(await request.text(), '{"x":1}');
    const result = await toResult(new Response('{"ok":true}', { status: 201, headers: { 'x-a': 'b' } }));
    assert.equal(result.statusCode, 201);
    assert.equal(result.headers['x-a'], 'b');
    assert.equal(result.body, '{"ok":true}');
  });
});

describe('keys CLI', () => {
  it('mints only for an admin found by email, and prints the key once', async () => {
    const store = new MemoryKeyStore();
    const lines = [];
    const io = { out: (l) => lines.push(l), err: (l) => lines.push(l) };
    const directory = {
      async findByEmail(email) {
        return email === OPERATOR.email ? OPERATOR : null;
      },
      async isAdmin(username) {
        return username === OPERATOR.username;
      }
    };
    const tables = [];
    const deps = {
      openStore: (table) => {
        tables.push(table);
        return store;
      },
      openDirectory: () => directory,
      resolveUserPool: async () => 'pool',
      resolveTable: async (env) => `table-from-ogf-mcp-${env}`
    };
    assert.equal(await runKeysCli(['create', '--env', 'dev', '--label', 'laptop', '--operator', OPERATOR.email, '--scope', 'all:read'], deps, io), 0);
    assert.ok(lines.some((l) => /^\s+ogfmcp_/.test(l)));
    assert.equal(store.rows.size, 1);
    assert.equal(await runKeysCli(['create', '--env', 'dev', '--label', 'x', '--operator', 'stranger@example.org', '--scope', 'store:read'], deps, io), 1);
    assert.equal(await runKeysCli(['list'], deps, io), 2);
    const [id] = store.rows.keys();
    assert.equal(await runKeysCli(['revoke', '--env', 'dev', id], deps, io), 0);
    assert.equal(store.rows.size, 0);
    assert.ok(tables.every((t) => t === 'table-from-ogf-mcp-dev'));
    assert.equal(await runKeysCli(['list', '--table', 'explicit'], deps, io), 0);
    assert.equal(tables.at(-1), 'explicit');
  });
});
