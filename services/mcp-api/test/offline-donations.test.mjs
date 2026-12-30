import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { FakeBackends } from '../src/mcp/backends.mjs';
import { mcpEndpoint } from '../src/mcp/handler.mjs';
import { MemoryKeyStore, mintKey } from '../src/mcp/keys.mjs';
import { StaticOperatorDirectory } from '../src/mcp/operator.mjs';

const VERSION = '2026-07-28';
const OPERATOR = { sub: '11111111-2222-4333-8444-555555555555', username: 'op-user', email: 'op@example.org' };
const ID = '0a0b0c0d-0000-4000-8000-000000000001';
const PATH = '/admin/finance/offline-donations';
const quiet = { info() {}, warn() {}, error() {} };

describe('offline donation tools', () => {
  let keys;
  let endpoint;
  let calls;
  let responder;

  beforeEach(() => {
    keys = new MemoryKeyStore();
    calls = [];
    responder = () => ({});
    endpoint = mcpEndpoint({
      keys,
      operators: new StaticOperatorDirectory([OPERATOR.username]),
      logger: quiet,
      backendsFor: (operator, correlationId) => new FakeBackends((service, event) => {
        calls.push({ service, event });
        const { statusCode = 200, ...body } = responder(service, event);
        return { statusCode, body: JSON.stringify(body) };
      }, { operator, correlationId })
    });
  });

  async function rpc(key, method, params = {}) {
    const res = await endpoint(new Request('https://api.example.org/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': VERSION,
        'mcp-method': method, ...(method === 'tools/call' ? { 'mcp-name': params.name } : {}), authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method,
        params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } }
      })
    }));
    return (await res.json()).result;
  }
  const mint = async (...scopes) => (await mintKey(keys, { label: 'agent', scopes, operator: OPERATOR })).key;
  const call = async (key, name, args) => {
    calls.length = 0;
    return rpc(key, 'tools/call', { name, arguments: args });
  };
  const offlineTools = async (key) => (await rpc(key, 'tools/list')).tools.filter(t => t.name.includes('offline_donation'));

  it('belongs to the expenses scope, writes only to writers', async () => {
    const writes = await offlineTools(await mint('expenses:write'));
    assert.deepEqual(writes.map(t => t.name).sort(), ['acknowledge_offline_donation', 'list_offline_donations',
      'record_offline_donation', 'void_offline_donation']);
    assert.equal(writes.find(t => t.name === 'void_offline_donation').annotations.destructiveHint, true);
    const reader = await mint('expenses:read');
    assert.deepEqual((await offlineTools(reader)).map(t => t.name), ['list_offline_donations']);
    assert.deepEqual(await offlineTools(await mint('reports:write', 'queues:write')), []);
    await call(reader, 'void_offline_donation', { id: ID });
    assert.equal(calls.length, 0);
  });

  it('lists donations with totals that never count voids', async () => {
    const reader = await mint('expenses:read');
    const named = { id: 'a', amountCents: 25000, donorName: 'Pat', acknowledgedOn: null, voidedAt: null };
    const anonymous = { id: 'b', amountCents: 2000, donorName: null, acknowledgedOn: null, voidedAt: null };
    const voided = { id: 'c', amountCents: 900, donorName: 'Sam', acknowledgedOn: null, voidedAt: '2026-03-03' };
    responder = () => ({ donations: [named, anonymous, voided], totalCents: 27000 });
    const range = { from: '2026-01-01', to: '2026-12-31' };
    const list = async args => (await call(reader, 'list_offline_donations', { ...range, ...args })).structuredContent;
    assert.deepEqual(await list(), { donations: [named, anonymous], totalCents: 27000 });
    assert.equal(calls[0].event.path, PATH);
    assert.deepEqual(calls[0].event.queryStringParameters, range);
    assert.deepEqual(await list({ status: 'all' }), { donations: [named, anonymous, voided], totalCents: 27000 });
    assert.deepEqual(await list({ status: 'voided' }), { donations: [voided], totalCents: 0 });
    // An anonymous donor cannot be thanked in writing.
    assert.deepEqual(await list({ unacknowledged_only: true }), { donations: [named], totalCents: 25000 });
    assert.equal((await call(reader, 'list_offline_donations', { ...range, from: '2027-01-01' })).isError, true);
    assert.equal(calls.length, 0);
  });

  it('records, acknowledges and voids as the operator', async () => {
    const writer = await mint('expenses:write');
    const cash = { id: ID, received_date: '2026-03-01', amount_cents: 2000, method: 'cash' };
    const check = { ...cash, method: 'check', check_number: '1042', donor_name: ' Pat Example ', donor_email: 'pat@example.org', note: 'Mailed' };
    const body = () => JSON.parse(calls[0].event.body);
    responder = () => ({ id: ID });
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await call(writer, 'record_offline_donation', cash)).structuredContent, { id: ID });
      assert.equal(calls[0].event.httpMethod, 'PUT');
      assert.equal(calls[0].event.path, PATH);
      assert.equal(calls[0].event.requestContext.authorizer.userId, OPERATOR.sub);
      assert.deepEqual(body(), { id: ID, receivedDate: '2026-03-01', amountCents: 2000, method: 'cash', checkNumber: null,
        donorName: null, donorEmail: null, note: null });
    }
    await call(writer, 'record_offline_donation', check);
    assert.deepEqual(body(), { id: ID, receivedDate: '2026-03-01', amountCents: 2000, method: 'check', checkNumber: '1042',
      donorName: 'Pat Example', donorEmail: 'pat@example.org', note: 'Mailed' });
    for (const change of [{ amount_cents: 0 }, { amount_cents: 1.5 }, { method: 'card' }, { received_date: '2026-02-29' },
      { id: 'nope' }, { donor_name: ' ' }, { donor_email: 'nope' }, { extra: true }]) {
      await call(writer, 'record_offline_donation', { ...check, ...change });
      assert.equal(calls.length, 0, JSON.stringify(change));
    }
    responder = () => ({ statusCode: 409, message: 'Donation ID already used.' });
    assert.match((await call(writer, 'record_offline_donation', cash)).content[0].text, /409.*already used/);

    responder = () => ({ id: ID });
    await call(writer, 'acknowledge_offline_donation', { id: ID, acknowledged_on: '2026-03-04' });
    assert.deepEqual(body(), { id: ID, action: 'acknowledge', acknowledgedOn: '2026-03-04' });
    await call(writer, 'void_offline_donation', { id: ID });
    assert.deepEqual(body(), { id: ID, action: 'void' });
  });

  it('whats_pending lists named donors of $250 or more, only for keys with expenses access', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(new Date());
    const since = `${Number(today.slice(0, 4)) - 1}-01-01`;
    const row = (id, receivedDate, amountCents, extra) => ({ id, receivedDate, amountCents, method: 'check', checkNumber: '7',
      donorName: `Donor ${id}`, donorEmail: null, note: 'private', acknowledgedOn: null, voidedAt: null, ...extra });
    responder = (_, { path }) => path === PATH
      ? { donations: [row('newer', today, 30000), row('older', since, 25000), row('small', today, 24999),
        row('anonymous', since, 90000, { donorName: null }), row('thanked', since, 90000, { acknowledgedOn: since }),
        row('voided', since, 90000, { voidedAt: since })] }
      : path === '/admin/finance/in-kind' ? { contributions: [] } : { data: [], total: 0 };
    const queuesOnly = (await call(await mint('queues:read'), 'whats_pending', {})).structuredContent;
    assert.equal('offline_donation_acknowledgments' in queuesOnly, false);
    assert.equal(calls.some(c => c.service === 'admin'), false);
    const out = (await call(await mint('queues:read', 'expenses:read'), 'whats_pending', { preview: 1 })).structuredContent;
    assert.deepEqual(calls.find(c => c.event.path === PATH).event.queryStringParameters, { from: since, to: today });
    assert.deepEqual(out.offline_donation_acknowledgments, {
      since, owed: 2, under_threshold: 1,
      oldest: [{ id: 'older', receivedDate: since, donorName: 'Donor older', donorEmail: null, method: 'check', amountCents: 25000 }]
    });
    assert.equal(out.in_kind_acknowledgments.owed, 0);
  });
});
