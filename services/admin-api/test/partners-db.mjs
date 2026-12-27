/**
 * Runs partner storage and the public view against a real Postgres: who is
 * public, retries and history all live in SQL and cannot be usefully mocked.
 *
 * Needs ADMIN_TEST_DATABASE_URL. The Admin Backend Tests job sets it, with
 * ADMIN_TEST_REQUIRE_DB=true so a missing database fails rather than skips.
 * Each run uses its own schema and drops it afterwards.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const url = process.env.ADMIN_TEST_DATABASE_URL;

async function run() {
  const schema = `partners_test_${process.pid}_${Date.now()}`;
  const scoped = new URL(url);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  scoped.searchParams.set('sslmode', 'disable');
  const db = new pg.Client({ connectionString: scoped.toString() });
  await db.connect();
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = scoped.toString();
  const { getPool } = await import('../src/services/db.mjs');
  try {
    await db.query(`create schema ${schema}`);
    await db.query(await readFile(new URL('../db/migrations/0043_partners.sql', import.meta.url), 'utf8'));
    await check(db);
  } finally {
    await getPool().end();
    await db.query(`drop schema if exists ${schema} cascade`);
    await db.end();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
}

async function check(db) {
  const { handler } = await import('../src/handlers/api.mjs');
  // The real public reader, so its SQL is checked against the real view.
  const { listPublicPartners, listPublicPartnerPins } = await import('../../web-api/src/services/partners.mjs');
  const { chicagoToday, addDays } = await import('../src/services/partner-input.mjs');
  const today = chicagoToday();

  const send = async (method, path, body, { query, mcp } = {}) => {
    const response = await handler({
      httpMethod: method, path: `/admin/partners${path}`, headers: { 'x-correlation-id': 'corr-test' },
      queryStringParameters: query ?? null, body: body === undefined ? null : JSON.stringify(body),
      requestContext: { ...(mcp ? { apiId: 'mcp-direct-invoke' } : {}), authorizer: { userId: 'admin-1', isAdmin: 'true' } }
    }, {});
    return { status: response.statusCode, body: JSON.parse(response.body) };
  };
  const ok = async (...args) => {
    const { status, body } = await send(...args);
    assert.ok(status < 300, `${args[0]} ${args[1]}: ${status} ${JSON.stringify(body)}`);
    return body;
  };

  const garden = {
    id: crypto.randomUUID(), orgName: 'Example Garden', contactName: 'Pat Example', contactEmail: 'pat@garden.example',
    contactPhone: '555-0100', websiteUrl: 'https://garden.example', primaryType: 'community_garden', tags: ['satellite_grower'],
    source: 'inbound', notes: 'PRIVATE-NOTE', followUpOn: addDays(today, -1), followUpOwner: 'Sam',
    mailingAddress: { line1: '1 Private St', city: 'Sampleton', region: 'TX', postalCode: '75001' }
  };

  // Creating is safe to retry; the id cannot be reused for something else.
  const first = await send('POST', '', garden);
  assert.equal(first.status, 201);
  assert.equal(first.body.partner.lastContactedOn, null);
  const replay = await send('POST', '', garden);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.created, false);
  assert.equal((await send('POST', '', { ...garden, orgName: 'Another' })).status, 409);
  assert.equal((await db.query('select count(*)::int as n from partner_status_history')).rows[0].n, 1);

  // Duplicates warn by name, email or domain, and can be saved anyway.
  for (const [fields, matched] of [
    [{ orgName: 'EXAMPLE garden!' }, 'name'],
    [{ orgName: 'B', contactEmail: 'PAT@garden.example' }, 'email'],
    [{ orgName: 'C', websiteUrl: 'https://www.garden.example/x' }, 'domain']
  ]) {
    const { status, body } = await send('POST', '', { primaryType: 'nonprofit', source: 'outbound', ...fields });
    assert.equal(status, 409);
    assert.match(body.error, new RegExp(`Example Garden \\(same ${matched}, id ${garden.id}\\)`));
  }
  const second = await ok('POST', '', { orgName: 'Example Garden', primaryType: 'for_profit_resource_sharer', source: 'outbound', allowDuplicate: true });
  assert.equal(second.duplicates[0].id, garden.id);
  const seedCo = await ok('POST', '', { orgName: 'Sample Seed_Co', primaryType: 'seed_donor', source: 'outbound', followUpOn: addDays(today, 3) });

  // Lists: filters, literal search, paging and overdue.
  const names = async (query) => (await ok('GET', '', undefined, { query })).partners.map((p) => p.orgName);
  assert.deepEqual(await names({ type: 'satellite_grower' }), ['Example Garden']);
  assert.deepEqual(await names({ source: 'outbound', sort: 'name' }), ['Example Garden', 'Sample Seed_Co']);
  assert.deepEqual(await names({ followUp: 'overdue' }), ['Example Garden']);
  assert.deepEqual(await names({ followUp: 'week' }), ['Example Garden', 'Sample Seed_Co']);
  assert.deepEqual(await names({ followUp: 'this_week' }), ['Sample Seed_Co']);
  // Each report count opens a list of exactly that many.
  const counts = await ok('GET', '/report');
  assert.equal((await names({ followUp: 'this_week' })).length, counts.followUpsDueThisWeek);
  assert.equal((await names({ followUp: 'overdue' })).length, counts.followUpsOverdue);
  for (const [type, count] of Object.entries(counts.byType)) assert.equal((await names({ type })).length, count, type);
  for (const [status, count] of Object.entries(counts.byStatus)) assert.equal((await names({ status })).length, count, status);
  assert.deepEqual(await names({ search: 'sampleton' }), ['Example Garden']);
  assert.deepEqual(await names({ search: 'd_c' }), ['Sample Seed_Co']);
  const page = await ok('GET', '', undefined, { query: { limit: '1', offset: '1' } });
  assert.equal(page.total, 3);
  assert.equal(page.partners.length, 1);
  assert.equal((await ok('GET', '')).partners[0].followUpOverdue, true);

  // Partial update; clearing; and audit without the values.
  const id = `/${garden.id}`;
  const updated = await ok('PUT', id, { contactName: null, theirCommitments: 'Two plants' });
  assert.equal(updated.partner.contactName, null);
  assert.equal(updated.partner.contactEmail, 'pat@garden.example');
  assert.deepEqual(updated.partner.audit[0].changes, { fields: ['contactName', 'theirCommitments'] });
  assert.equal((await send('PUT', `/${crypto.randomUUID()}`, { notes: 'x' })).status, 404);

  // Status history is appended, with who and from where; repeats add nothing.
  await ok('POST', `${id}/status`, { status: 'contacted', note: 'Wrote to them' }, { mcp: true });
  assert.equal((await ok('POST', `${id}/status`, { status: 'contacted' })).changed, false);
  const { statusHistory } = (await ok('POST', `${id}/status`, { status: 'replied' })).partner;
  assert.deepEqual(statusHistory.map(({ from, to, channel }) => [from, to, channel]),
    [['contacted', 'replied', 'admin'], ['prospect', 'contacted', 'mcp'], [null, 'prospect', 'admin']]);

  // Outreach: a late retry does not undo a newer follow-up.
  const outreach = { occurredOn: today, channel: 'email', direction: 'outbound', summary: 'Offered seeds', followUpOn: addDays(today, 5) };
  const entryPath = `${id}/outreach/${crypto.randomUUID()}`;
  const logged = await ok('PUT', entryPath, outreach);
  assert.equal(logged.partner.lastContactedOn, today);
  assert.equal(logged.partner.followUpOn, addDays(today, 5));
  await ok('PUT', `${id}/follow-up`, { followUpOn: addDays(today, 9) });
  const retried = await ok('PUT', entryPath, outreach);
  assert.equal(retried.changed, false);
  assert.equal(retried.partner.followUpOn, addDays(today, 9));
  assert.equal(retried.partner.outreach.length, 1);
  assert.equal((await send('PUT', `/${seedCo.partner.id}${entryPath.slice(id.length)}`, outreach)).status, 409);

  // Packs: same id corrects, and does not add another.
  const packPath = `${id}/packs/${crypto.randomUUID()}`;
  const pack = { sentOn: today, contents: [{ crop: 'Okra', variety: 'Clemson Spineless', quantity: 10, source: 'harvested' }], cards: ['Planting card'] };
  await ok('PUT', packPath, pack);
  assert.equal((await ok('PUT', packPath, pack)).changed, false);
  const tracked = await ok('PUT', packPath, { ...pack, tracking: 'TRACK-1' });
  assert.deepEqual(tracked.partner.packs.map((p) => p.tracking), ['TRACK-1']);

  await ok('PUT', `${id}/sign`, { offeredOn: today });
  assert.deepEqual((await ok('PUT', `${id}/sign`, { postedOn: today })).partner.sign, { offeredOn: today, postedOn: today });
  await ok('PUT', `${id}/listing`, { ourListedOn: today, ourUrl: 'https://oliviasgarden.org/partners' });
  await ok('PUT', `${id}/listing`, { theirUrl: 'https://garden.example/friends', theirVerifiedOn: today });
  await ok('PUT', `${id}/satellite/2027`, { status: 'agreed', plantsCommitted: 2 });
  await ok('PUT', `${id}/satellite/2026`, { status: 'completed', quantityReceived: '1 lb' });
  const grower = await ok('PUT', `${id}/satellite/2027`, { status: 'active' });
  assert.deepEqual(grower.partner.commitments.map((c) => [c.season, c.status, c.plantsCommitted]), [[2027, 'active', 2], [2026, 'completed', null]]);

  const report = await ok('GET', '/report');
  assert.deepEqual([report.total, report.packsSent, report.signsPosted, report.listingsVerifiedBothWays, report.activeSatelliteGrowers,
    report.plantsCommitted, report.followUpsOverdue, report.followUpsDueThisWeek], [3, 1, 1, 1, 1, 2, 0, 1]);
  assert.equal(report.byStatus.replied, 1);
  assert.equal(report.byType.seed_donor, 1);

  const exported = await ok('GET', '/export', undefined, { query: { type: 'community_garden' } });
  assert.equal(exported.count, 1);
  assert.match(exported.csv, /Example Garden,,pat@garden\.example,555-0100,1 Private St,,Sampleton,TX,75001,US/);
  assert.match(exported.csv, /10 x Okra Clemson Spineless/);

  // Public only with permission, and only at the right stage.
  const publicItems = async () => [(await listPublicPartners()).items, (await listPublicPartnerPins()).items];
  assert.deepEqual(await publicItems(), [[], []]);
  const profile = {
    partnersPage: true, name: 'Example Garden', city: 'Sampleton', region: 'TX', blurb: 'We grow okra.', websiteUrl: 'https://garden.example',
    grantedOn: today, grantedBy: 'Pat Example', exactTextApproved: true
  };
  assert.equal((await send('PUT', `${id}/public`, { ...profile, exactTextApproved: false })).status, 400);
  const early = await ok('PUT', `${id}/public`, profile);
  assert.equal(early.partner.onPartnersPage, false);
  assert.deepEqual(await publicItems(), [[], []]);
  assert.equal((await ok('PUT', `${id}/public`, { ...profile, showBeforeListed: true })).partner.onPartnersPage, true);
  await ok('PUT', `${id}/public`, profile);
  await ok('POST', `${id}/status`, { status: 'listed' });
  const item = {
    id: garden.id, type: 'community_garden', name: 'Example Garden', city: 'Sampleton', region: 'TX', country: 'US',
    blurb: 'We grow okra.', websiteUrl: 'https://garden.example'
  };
  assert.deepEqual(await publicItems(), [[item], []]);
  await ok('PUT', `${id}/public`, { ...profile, partnersPage: false, map: true, mapLocation: { lat: 32.123456, lng: -96.567891 } });
  assert.deepEqual(await publicItems(), [[], [{ ...item, lat: 32.12, lng: -96.57 }]]);
  await ok('PUT', `${id}/public`, { ...profile, map: true, mapLocation: { lat: 32.123456, lng: -96.567891 } });
  const text = JSON.stringify(await publicItems());
  for (const secret of ['pat@', '555-0100', 'Private St', '75001', 'PRIVATE-NOTE', 'Pat Example', '32.123456']) {
    assert.ok(!text.includes(secret), secret);
  }
  // Hidden again when the relationship pauses, or it turns out to be a for-profit resource sharer.
  await ok('POST', `${id}/status`, { status: 'paused' });
  assert.deepEqual(await publicItems(), [[], []]);
  await ok('POST', `${id}/status`, { status: 'active_satellite' });
  assert.equal((await publicItems())[0].length, 1);
  await ok('PUT', id, { tags: ['for_profit_resource_sharer'] });
  assert.deepEqual(await publicItems(), [[], []]);
  await ok('PUT', id, { tags: [] });
  await ok('PUT', `${id}/public`, { partnersPage: false, map: false });
  assert.deepEqual(await publicItems(), [[], []]);
  assert.equal((await send('PUT', `/${second.partner.id}/public`, profile)).status, 400);

  // The database refuses a public row without an approval, whatever wrote it.
  await assert.rejects(db.query('update partners set public_display=true where id=$1', [seedCo.partner.id]), /partners_public_approval/);
  // Database errors stay private.
  await db.query('alter table partner_audit_log rename to hidden');
  const failed = await send('PUT', id, { notes: 'secret detail' });
  assert.deepEqual([failed.status, failed.body.error], [500, 'Unable to access partner records.']);
  await db.query('alter table hidden rename to partner_audit_log');
  assert.equal((await ok('GET', id)).partner.notes, 'PRIVATE-NOTE');
}

if (url) {
  await run();
  console.log('partner database tests passed');
} else if (process.env.ADMIN_TEST_REQUIRE_DB === 'true') {
  throw new Error('ADMIN_TEST_DATABASE_URL is required.');
} else {
  console.log('partner database tests skipped: ADMIN_TEST_DATABASE_URL is not set');
}
