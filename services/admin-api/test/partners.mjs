import assert from 'node:assert/strict';
import { handler } from '../src/handlers/api.mjs';
import {
  addDays,
  chicagoToday,
  csvCell,
  domainsOf,
  orgNameKey,
  readCommitment,
  readCreate,
  readFollowUp,
  readListQuery,
  readListing,
  readOutreach,
  readPack,
  readPublicProfile,
  readSign,
  readUpdate
} from '../src/services/partner-input.mjs';
import { createPartner, getPartner, listPartners } from '../src/services/partners.mjs';

const today = '2026-06-15';
const bad = (message) => ({ status: 400, message });
const minimal = { orgName: ' Example Garden ', primaryType: 'community_garden', source: 'inbound' };

// Creating: trimmed, defaulted, and strict about each field.
const created = readCreate(minimal);
assert.equal(created.fields.orgName, 'Example Garden');
assert.equal(created.status, 'prospect');
assert.equal(created.allowDuplicate, false);
assert.deepEqual(created.fields.tags, []);
for (const [change, message] of [
  [{ orgName: ' ' }, /orgName is required/],
  [{ orgName: 'x'.repeat(201) }, /at most 200/],
  [{ primaryType: 'bakery' }, /primaryType must be one of/],
  [{ tags: ['nonprofit', 'bakery'] }, /tags\[1\]/],
  [{ source: 'magic' }, /source must be one of/],
  [{ status: 'lost' }, /status must be one of/],
  [{ contactEmail: 'nope@local' }, /contactEmail must be a valid email/],
  [{ websiteUrl: 'example.org' }, /websiteUrl must be a web address/],
  [{ websiteUrl: 'javascript:alert(1)' }, /websiteUrl/],
  [{ websiteUrl: 'https://user:pass@example.org' }, /websiteUrl/],
  [{ socialUrls: ['https://social.example/a', 'x'] }, /socialUrls\[1\]/],
  [{ mailingAddress: { region: 'Texas' } }, /two-letter US state/],
  [{ mailingAddress: { postalCode: '7500' } }, /ZIP code/],
  [{ mailingAddress: { street: '1 Main' } }, /unknown fields: street/],
  [{ followUpOn: '2026-02-30' }, /followUpOn must be a calendar date/],
  [{ id: '12' }, /id must be a UUID/],
  [{ notes: 'a\0b' }, /notes must be text/],
  [{ contact_email: 'a@example.org' }, /unknown fields: contact_email/]
]) assert.throws(() => readCreate({ ...minimal, ...change }), bad(message));
assert.throws(() => readCreate(null), bad(/JSON object/));

assert.deepEqual(readCreate({ ...minimal, mailingAddress: { city: 'Sampleton', region: 'tx', postalCode: '75001-1234' } }).fields.mailingAddress,
  { line1: null, line2: null, city: 'Sampleton', region: 'TX', postalCode: '75001-1234', country: 'US' });
// Other countries keep their own regions and postal codes.
assert.equal(readCreate({ ...minimal, mailingAddress: { region: 'Ontario', postalCode: 'K1A 0B1', country: 'ca' } }).fields.mailingAddress.region, 'Ontario');
assert.equal(readCreate({ ...minimal, mailingAddress: { line1: '', country: 'US' } }).fields.mailingAddress, null);

// Updates touch only what was sent; status has its own route so history is never skipped.
assert.deepEqual(readUpdate({ notes: '' }), { notes: null });
assert.throws(() => readUpdate({}), bad(/at least one field/));
assert.throws(() => readUpdate({ status: 'listed' }), bad(/unknown fields: status/));
assert.throws(() => readUpdate({ orgName: null }), bad(/orgName is required/));

assert.deepEqual(readFollowUp({ followUpOn: null, followUpOwner: 'Sam' }), { followUpOn: null, followUpOwner: null });
const entry = { occurredOn: today, channel: 'email', direction: 'outbound', summary: 'Said hello' };
assert.equal(readOutreach(entry, today).followUp, null);
assert.deepEqual(readOutreach({ ...entry, followUpOn: null }, today).followUp, { followUpOn: null, followUpOwner: null });
assert.throws(() => readOutreach({ ...entry, occurredOn: '2026-06-16' }, today), bad(/future/));
assert.throws(() => readOutreach({ ...entry, channel: 'fax' }, today), bad(/channel/));

const item = { crop: 'Okra', variety: 'Clemson Spineless', quantity: 10, source: 'harvested' };
assert.deepEqual(readPack({ sentOn: today, contents: [item] }, today).contents, [item]);
for (const contents of [[], [{ ...item, quantity: 0 }], [{ ...item, quantity: 1.5 }], [{ ...item, source: 'bought' }], [{ ...item, crop: '' }]]) {
  assert.throws(() => readPack({ sentOn: today, contents }, today), { status: 400 });
}

// Partial saves keep earlier dates.
assert.deepEqual(readSign({ offeredOn: '2026-06-01' }, { sentOn: today }, today), { offeredOn: '2026-06-01', sentOn: today });
assert.throws(() => readListing({}, { ourUrl: 'https://elsewhere.example/partners' }, today), bad(/oliviasgarden\.org/));
assert.throws(() => readListing({}, { theirVerifiedOn: today }, today), bad(/theirUrl is required/));
assert.throws(() => readCommitment({}, { plantsCommitted: 2 }, today), bad(/status is required/));
assert.deepEqual(readCommitment({ status: 'agreed', plantsCommitted: 2 }, { status: 'active' }, today), { status: 'active', plantsCommitted: 2 });

// Nothing becomes public without the approval of exactly this text.
const profile = {
  partnersPage: true, name: 'Example Garden', city: 'Sampleton', region: 'TX', blurb: 'We grow okra.',
  grantedOn: today, grantedBy: 'Pat Example', exactTextApproved: true
};
assert.equal(readPublicProfile(profile, ['community_garden'], today).lat, null);
for (const [change, message] of [
  [{ exactTextApproved: undefined }, /exactTextApproved/],
  [{ grantedOn: null }, /grantedOn and grantedBy/],
  [{ grantedBy: '' }, /grantedOn and grantedBy/],
  [{ grantedOn: '2026-07-01' }, /future/],
  [{ name: '' }, /name is required/],
  [{ map: true }, /mapLocation/],
  [{ map: true, city: null, mapLocation: { lat: 1, lng: 1 } }, /city is required/],
  [{ map: true, mapLocation: { lat: 91, lng: 1 } }, /valid lat and lng/],
  [{ map: true, mapPrecision: 'exact', mapLocation: { lat: 32.123456, lng: -96.5 } }, /exactLocationApproved/],
  [{ address: '1 Private St' }, /unknown fields: address/]
]) assert.throws(() => readPublicProfile({ ...profile, ...change }, ['community_garden'], today), bad(message));
for (const types of [['for_profit_resource_sharer'], ['nonprofit', 'for_profit_resource_sharer']]) {
  assert.throws(() => readPublicProfile(profile, types, today), bad(/not shown publicly/));
}
const pinned = { ...profile, map: true, mapLocation: { lat: 32.123456, lng: -96.567891 } };
assert.deepEqual((({ lat, lng }) => [lat, lng])(readPublicProfile(pinned, [], today)), [32.12, -96.57]);
assert.deepEqual((({ lat, lng }) => [lat, lng])(readPublicProfile({ ...pinned, mapPrecision: 'exact', exactLocationApproved: true }, [], today)),
  [32.12346, -96.56789]);
// Withdrawing permission needs no approval, and drops the location.
assert.equal(readPublicProfile({ partnersPage: false, map: false, mapLocation: { lat: 1, lng: 1 } }, [], today).lat, null);

// Duplicate keys ignore punctuation, www and shared mail or social hosts.
assert.equal(orgNameKey("The Example's Garden, Inc."), 'theexamplesgardeninc');
assert.deepEqual(domainsOf({ websiteUrl: 'https://www.Garden.example/about', contactEmail: 'hi@garden.example' }), ['garden.example']);
assert.deepEqual(domainsOf({ websiteUrl: 'https://facebook.com/garden', contactEmail: 'not-a-real-address@gmail.com' }), []);

assert.equal(readListQuery({}).limit, 50);
for (const query of [{ limit: '201' }, { offset: '-1' }, { limit: 'x' }, { status: 'nope' }, { followUp: 'soon' }, { sort: 'x' }]) {
  assert.throws(() => readListQuery(query), { status: 400 });
}
assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
assert.equal(csvCell('Plain'), 'Plain');
assert.equal(addDays('2026-12-28', 7), '2027-01-04');
// 03:00 UTC is still the evening before in Chicago.
assert.equal(chicagoToday(new Date('2026-04-04T03:00:00Z')), '2026-04-03');

// Admins only, before anything reaches the database.
const untouched = async () => { throw new Error('should not query'); };
const denied = { requestContext: { authorizer: { userId: 'b', isAdmin: 'false' } } };
await assert.rejects(async () => createPartner(denied, minimal, untouched), /Forbidden/);
await assert.rejects(async () => listPartners(denied, untouched), /Forbidden/);
await assert.rejects(async () => getPartner({}, 'x', untouched), /Missing userId/);

const call = (method, path, event = {}) => handler({ httpMethod: method, path, headers: {}, ...event }, {});
const forbidden = await call('GET', '/admin/partners', denied);
assert.equal(forbidden.statusCode, 403);
assert.equal(forbidden.headers['cache-control'], 'private, no-store');
assert.equal((await call('GET', '/admin/partners')).statusCode, 401);
const admin = { requestContext: { authorizer: { userId: 'a', isAdmin: 'true' } } };
assert.equal((await call('GET', '/admin/partners/not-a-uuid', admin)).statusCode, 400);
assert.equal((await call('DELETE', '/admin/partners/not-a-uuid', admin)).statusCode, 404);
assert.equal((await call('POST', '/admin/partners', { ...admin, body: '{' })).statusCode, 400);
console.log('partner tests passed');
