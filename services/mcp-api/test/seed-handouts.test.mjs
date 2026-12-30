import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { MemoryKeyStore, mintKey } from '../src/mcp/keys.mjs';
import { FakeBackends } from '../src/mcp/backends.mjs';
import { StaticOperatorDirectory } from '../src/mcp/operator.mjs';
import { mcpEndpoint } from '../src/mcp/handler.mjs';

const VERSION = '2026-07-28';
const OPERATOR = { sub: '11111111-2222-4333-8444-555555555555', username: 'op-user', email: 'op@example.org' };
const ID = '8f1c2a4e-6b3d-4c9f-8a21-5d7e9b0c3f16';
const market = { id: ID, handed_out_on: '2026-12-05', packets: 40, description: 'Farmers market table, McKinney' };
const LOCATION = { lat: 33.2, lng: -96.6, precision: 'city' };
const PIN = { locality: 'McKinney, TX', country: 'US' };

describe('seed hand-out tools', () => {
  let keys;
  let minted;
  let endpoint;
  let calls;
  let located;
  let locateResult;
  let respond;

  beforeEach(() => {
    keys = new MemoryKeyStore();
    minted = {};
    calls = [];
    located = [];
    locateResult = LOCATION;
    respond = (event) => {
      const body = JSON.parse(event.body ?? '{}');
      return { statusCode: 201, body: JSON.stringify({ created: true, handout: { id: ID, city: body.city ?? null, voidedAt: null, mapPin: body.map_location ? PIN : null } }) };
    };
    endpoint = mcpEndpoint({
      keys,
      operators: new StaticOperatorDirectory([OPERATOR.username]),
      logger: { info() {}, warn() {}, error() {} },
      locateSeedPin: async (request) => {
        located.push(request);
        return locateResult;
      },
      backendsFor: (operator, correlationId) => new FakeBackends((service, event) => {
        calls.push({ service, method: event.httpMethod, path: event.path, query: event.queryStringParameters, body: JSON.parse(event.body ?? 'null') });
        return respond(event);
      }, { operator, correlationId })
    });
  });

  async function rpc(scopes, method, params = {}) {
    const label = scopes.join();
    minted[label] ??= (await mintKey(keys, { label, scopes, operator: OPERATOR })).key;
    const key = minted[label];
    const res = await endpoint(new Request('https://api.example.org/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': VERSION,
        'mcp-method': method,
        ...(params.name ? { 'mcp-name': params.name } : {})
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method,
        params: {
          ...params,
          _meta: {
            'io.modelcontextprotocol/protocolVersion': VERSION,
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
            'io.modelcontextprotocol/clientCapabilities': {}
          }
        }
      })
    }));
    return res.json();
  }
  const call = async (name, args, scopes = ['queues:write']) => {
    const body = await rpc(scopes, 'tools/call', { name, arguments: args });
    return body.result ?? { isError: true, error: body.error };
  };

  it('gives a read key the list only', async () => {
    const names = async (scopes) => (await rpc(scopes, 'tools/list')).result.tools.map((t) => t.name).filter((n) => n.includes('seed_handout')).sort();
    assert.deepEqual(await names(['queues:read']), ['list_seed_handouts']);
    assert.deepEqual(await names(['queues:write']), ['list_seed_handouts', 'record_seed_handout', 'void_seed_handout']);
    assert.deepEqual(await names(['reports:write']), []);
    assert.equal((await call('record_seed_handout', market, ['queues:read'])).isError, true);
    assert.equal(calls.length, 0);
  });

  it('records a hand-out without a place, looking nothing up', async () => {
    const out = await call('record_seed_handout', market);
    assert.deepEqual(calls, [{ service: 'okra', method: 'POST', path: '/seed-handouts', query: null, body: market }]);
    assert.equal(located.length, 0);
    assert.equal(out.structuredContent.created, true);
    assert.match(out.structuredContent.map_pin.reason, /no city/);
  });

  it('looks up the city, US by default, and reports the pin', async () => {
    const out = await call('record_seed_handout', { ...market, city: 'McKinney', region: 'TX' });
    assert.deepEqual(located[0].pinAddress, { city: 'McKinney', region: 'TX', country: 'US' });
    assert.deepEqual(calls[0].body, { ...market, city: 'McKinney', region: 'TX', country: 'US', map_location: LOCATION });
    assert.deepEqual(out.structuredContent.map_pin, { placed: true, pin: PIN });
  });

  it('uses a given map_location, and says how to add a pin when the city is not found', async () => {
    await call('record_seed_handout', { ...market, city: 'McKinney', map_location: { lat: 1, lng: 2 } });
    assert.equal(located.length, 0);
    assert.deepEqual(calls[0].body.map_location, { lat: 1, lng: 2 });

    locateResult = null;
    const out = await call('record_seed_handout', { ...market, city: 'Nowhere' });
    assert.equal('map_location' in calls[1].body, false);
    assert.match(out.structuredContent.map_pin.warning, /could not be found.*same id.*map_location/s);
  });

  it('refuses bad input before calling the okra API', async () => {
    for (const change of [{ packets: 0 }, { packets: 10_001 }, { packets: 1.5 }, { handed_out_on: '2026-13-01' }, { id: 'x' }, { description: ' ' },
      { recipient_name: 'Jane' }, { region: 'TX' }, { map_location: { lat: 1, lng: 2 } }]) {
      assert.equal((await call('record_seed_handout', { ...market, ...change })).isError, true, JSON.stringify(change));
    }
    assert.equal(calls.length, 0);
  });

  it('passes on a reused id, and flags a replay of a voided hand-out', async () => {
    respond = () => ({ statusCode: 409, body: JSON.stringify({ error: { code: 'HANDOUT_ID_REUSED', message: 'That id is already used' } }) });
    const reused = await call('record_seed_handout', market);
    assert.equal(reused.isError, true);
    assert.match(reused.content[0].text, /409: That id is already used/);

    respond = () => ({ statusCode: 200, body: JSON.stringify({ created: false, handout: { id: ID, city: null, voidedAt: '2026-12-06T00:00:00Z', mapPin: null } }) });
    assert.match((await call('record_seed_handout', market)).structuredContent.note, /voided.*new UUID/s);
  });

  it('lists active hand-outs by default, with the API\'s active total', async () => {
    const data = [{ id: 'a', packets: 40, voidedAt: null }, { id: 'b', packets: 7, voidedAt: '2026-12-06T00:00:00Z' }];
    respond = () => ({ statusCode: 200, body: JSON.stringify({ data, total: 2, activeHandouts: 1, activePackets: 40 }) });
    const range = { from: '2026-12-01', to: '2026-12-31' };
    const ids = async (args) => (await call('list_seed_handouts', args, ['queues:read'])).structuredContent.handouts.map((h) => h.id);
    assert.deepEqual(await ids(range), ['a']);
    assert.deepEqual(await ids({ ...range, status: 'voided' }), ['b']);
    assert.deepEqual(await ids({ ...range, status: 'all' }), ['a', 'b']);
    assert.deepEqual(calls[0].query, range);
    assert.equal((await call('list_seed_handouts', { from: '2026-12-31', to: '2026-12-01' })).isError, true);
    assert.equal(calls.length, 3);
  });

  it('voids, and says so when the pin removal is unconfirmed', async () => {
    const handout = { id: ID, city: 'McKinney', voidedAt: '2026-12-06T00:00:00Z', mapPin: null };
    respond = () => ({ statusCode: 200, body: JSON.stringify({ handout }) });
    assert.equal((await call('void_seed_handout', { id: ID })).structuredContent.warning, undefined);
    assert.equal(calls[0].path, `/seed-handouts/${ID}/void`);
    delete handout.mapPin;
    assert.match((await call('void_seed_handout', { id: ID })).structuredContent.warning, /void_seed_handout again/);
  });
});
