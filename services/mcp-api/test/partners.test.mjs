import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { FakeBackends } from '../src/mcp/backends.mjs';
import { mcpEndpoint } from '../src/mcp/handler.mjs';
import { MemoryKeyStore, mintKey } from '../src/mcp/keys.mjs';
import { StaticOperatorDirectory } from '../src/mcp/operator.mjs';

const VERSION = '2026-07-28';
const OPERATOR = { sub: '11111111-2222-4333-8444-555555555555', username: 'op-user', email: 'op@example.org' };
const ID = '0a0b0c0d-0000-4000-8000-000000000001';
const CHILD = '0a0b0c0d-0000-4000-8000-000000000002';
const quiet = { info() {}, warn() {}, error() {} };

const READS = {
  list_partners: [{ status: 'contacted', follow_up: 'overdue' }, '', { status: 'contacted', followUp: 'overdue', sort: 'follow_up', limit: '50', offset: '0' }],
  search_partners: [{ query: 'garden.example' }, '', { search: 'garden.example', sort: 'name', limit: '50', offset: '0' }],
  get_partner: [{ partner_id: ID }, `/${ID}`, null],
  get_partner_report: [{}, '/report', null]
};
const approved = {
  partner_id: ID, partners_page: true, map: false, public_name: 'Example Garden', public_blurb: 'We grow okra.',
  granted_on: '2026-06-01', granted_by: 'Pat Example', exact_text_approved: true
};
// name: [arguments, method, path, body, arguments the schema refuses]
const WRITES = {
  create_partner: [
    { id: CHILD, org_name: 'Example Garden', primary_type: 'community_garden', source: 'referral', contact_email: 'pat@garden.example',
      mailing_address: { city: 'Sampleton', region: 'TX', postal_code: '75001' } },
    'POST', '',
    { id: CHILD, orgName: 'Example Garden', primaryType: 'community_garden', source: 'referral', contactEmail: 'pat@garden.example',
      mailingAddress: { city: 'Sampleton', region: 'TX', postalCode: '75001' }, status: 'prospect', allowDuplicate: false },
    { id: CHILD, org_name: 'X', primary_type: 'bakery', source: 'inbound' }],
  update_partner: [{ partner_id: ID, notes: null, website_url: 'https://garden.example' }, 'PUT', `/${ID}`,
    { notes: null, websiteUrl: 'https://garden.example' }, { partner_id: ID, contact_email: 'nope' }],
  set_partner_status: [{ partner_id: ID, status: 'replied', note: 'Wrote back' }, 'POST', `/${ID}/status`,
    { status: 'replied', note: 'Wrote back' }, { partner_id: ID, status: 'lost' }],
  log_partner_outreach: [
    { partner_id: ID, id: CHILD, occurred_on: '2026-06-01', channel: 'email', direction: 'outbound', summary: 'Hello', follow_up_on: '2026-07-01' },
    'PUT', `/${ID}/outreach/${CHILD}`,
    { occurredOn: '2026-06-01', channel: 'email', direction: 'outbound', summary: 'Hello', followUpOn: '2026-07-01' },
    { partner_id: ID, id: CHILD, occurred_on: 'June 1', channel: 'email', direction: 'outbound', summary: 'Hello' }],
  set_partner_followup: [{ partner_id: ID, follow_up_on: '2026-07-01', follow_up_owner: 'Sam' }, 'PUT', `/${ID}/follow-up`,
    { followUpOn: '2026-07-01', followUpOwner: 'Sam' }, { partner_id: ID }],
  record_partner_pack: [
    { partner_id: ID, id: CHILD, sent_on: '2026-06-01', contents: [{ crop: 'Okra', quantity: 5, source: 'harvested' }], cards: ['Planting card'] },
    'PUT', `/${ID}/packs/${CHILD}`,
    { sentOn: '2026-06-01', contents: [{ crop: 'Okra', quantity: 5, source: 'harvested' }], cards: ['Planting card'] },
    { partner_id: ID, id: CHILD, sent_on: '2026-06-01', contents: [] }],
  record_partner_sign: [{ partner_id: ID, posted_on: '2026-06-01' }, 'PUT', `/${ID}/sign`, { postedOn: '2026-06-01' },
    { partner_id: ID, photo_url: 'nope' }],
  record_partner_listing: [{ partner_id: ID, their_url: 'https://garden.example/friends', their_verified_on: '2026-06-01' }, 'PUT', `/${ID}/listing`,
    { theirUrl: 'https://garden.example/friends', theirVerifiedOn: '2026-06-01' }, { partner_id: ID, our_url: 'ftp://x.example' }],
  record_satellite_commitment: [{ partner_id: ID, season: 2027, status: 'agreed', plants_committed: 2 }, 'PUT', `/${ID}/satellite/2027`,
    { status: 'agreed', plantsCommitted: 2 }, { partner_id: ID, season: 27 }],
  set_partner_public_permission: [approved, 'PUT', `/${ID}/public`,
    { partnersPage: true, map: false, name: 'Example Garden', blurb: 'We grow okra.', grantedOn: '2026-06-01', grantedBy: 'Pat Example',
      exactTextApproved: true, showBeforeListed: false }, { partner_id: ID, partners_page: 'yes', map: false }]
};

describe('partner tools', () => {
  let keys;
  let endpoint;
  let calls;
  let located;
  let city;
  let answer;

  beforeEach(() => {
    keys = new MemoryKeyStore();
    calls = [];
    located = [];
    city = { lat: 32.1, lng: -96.5, precision: 'city' };
    answer = { statusCode: 200, body: '{"ok":true}' };
    endpoint = mcpEndpoint({
      keys,
      operators: new StaticOperatorDirectory([OPERATOR.username]),
      logger: quiet,
      locateSeedPin: async (request) => {
        located.push(request);
        return city;
      },
      backendsFor: (operator, correlationId) => new FakeBackends((service, event) => {
        calls.push({ service, event });
        return answer;
      }, { operator, correlationId })
    });
  });

  const mint = async (...scopes) => (await mintKey(keys, { label: 'agent', scopes, operator: OPERATOR })).key;
  async function rpc(key, method, params = {}) {
    const response = await endpoint(new Request('https://mcp.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}`,
        'mcp-protocol-version': VERSION, 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {})
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method,
        params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } }
      })
    }));
    const text = await response.text();
    return JSON.parse(text.startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data:')).slice(5));
  }
  const call = (key, name, args) => rpc(key, 'tools/call', { name, arguments: args });
  const refused = (body) => Boolean(body.error || body.result?.isError);

  it('gives readers the read tools, writers all of them, and other scopes none', async () => {
    const names = async (key) => (await rpc(key, 'tools/list')).result.tools.map((t) => t.name).filter((n) => n !== 'whoami').sort();
    assert.deepEqual(await names(await mint('partners:read')), Object.keys(READS).sort());
    assert.deepEqual(await names(await mint('partners:write')), [...Object.keys(READS), ...Object.keys(WRITES)].sort());
    assert.ok(!(await names(await mint('queues:write', 'reports:write'))).some((n) => n.includes('partner') || n.includes('satellite')));
  });

  for (const [name, [args, path, query]] of Object.entries(READS)) {
    it(`${name} reads the admin API, and is denied without the scope`, async () => {
      assert.ok(!refused(await call(await mint('partners:read'), name, args)));
      const [{ service, event }] = calls;
      assert.deepEqual([service, event.httpMethod, event.path, event.queryStringParameters], ['admin', 'GET', `/admin/partners${path}`, query]);
      assert.ok(refused(await call(await mint('content:write'), name, args)));
      assert.ok(refused(await call(await mint('partners:read'), name, { ...args, surprise: 1 })));
      assert.equal(calls.length, 1);
    });
  }

  for (const [name, [args, method, path, body, invalid]] of Object.entries(WRITES)) {
    it(`${name} writes through the admin API, checks its arguments, and is denied to readers`, async () => {
      const writer = await mint('partners:write');
      const result = await call(writer, name, args);
      assert.ok(!refused(result), JSON.stringify(result));
      const [{ event }] = calls;
      assert.deepEqual([event.httpMethod, event.path], [method, `/admin/partners${path}`]);
      assert.deepEqual(JSON.parse(event.body), body);
      assert.ok(refused(await call(writer, name, invalid)));
      assert.ok(refused(await call(await mint('partners:read'), name, args)));
      assert.equal(calls.length, 1);
    });
  }

  for (const name of ['create_partner', 'log_partner_outreach', 'record_partner_pack']) {
    it(`${name} is safe to repeat: nothing is saved without an id, and a retry reuses it`, async () => {
      const writer = await mint('partners:write');
      const { tools } = (await rpc(writer, 'tools/list')).result;
      assert.equal(tools.find((tool) => tool.name === name).annotations.idempotentHint, true);

      const { id, ...args } = WRITES[name][0];
      const repeated = name === 'create_partner' ? { ...args, allow_duplicate: true } : args;
      assert.ok(refused(await call(writer, name, repeated)));
      assert.ok(refused(await call(writer, name, repeated)));
      assert.equal(calls.length, 0);

      await call(writer, name, { ...repeated, id });
      await call(writer, name, { ...repeated, id });
      const [first, second] = calls.map(({ event }) => [event.httpMethod, event.path, event.body]);
      assert.deepEqual(second, first);
      assert.ok(first.join(' ').includes(id));
    });
  }

  it('passes on a duplicate warning', async () => {
    answer = { statusCode: 409, body: JSON.stringify({ error: `Possible duplicate of Example Garden (same name, id ${ID}).` }) };
    const { result } = await call(await mint('partners:write'), 'create_partner', WRITES.create_partner[0]);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, new RegExp(ID));
  });

  it('pins a city from the public city only, or an exact place only when given', async () => {
    const writer = await mint('partners:write');
    const args = { ...approved, map: true, public_city: 'Sampleton', public_region: 'TX' };
    await call(writer, 'set_partner_public_permission', args);
    assert.deepEqual(located.map((request) => request.shippingAddress), [{ city: 'Sampleton', region: 'TX', country: 'US' }]);
    let sent = JSON.parse(calls[0].event.body);
    assert.deepEqual([sent.mapPrecision, sent.mapLocation, sent.exactLocationApproved], ['city', { lat: 32.1, lng: -96.5 }, undefined]);

    await call(writer, 'set_partner_public_permission', { ...args, exact_location: { lat: 32.12345, lng: -96.5 } });
    sent = JSON.parse(calls[1].event.body);
    assert.deepEqual([sent.mapPrecision, sent.exactLocationApproved, located.length], ['exact', true, 1]);

    city = null;
    assert.ok(refused(await call(writer, 'set_partner_public_permission', args)));
    assert.equal(calls.length, 2);
  });
});
