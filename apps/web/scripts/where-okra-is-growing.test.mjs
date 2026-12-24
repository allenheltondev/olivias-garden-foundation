import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWhereOkraIsGrowing, WHERE_OKRA_IS_GROWING_PATH } from '../src/site/where-okra-is-growing.mjs';

const siteUrl = 'https://example.org';
const asOf = '2026-12-21';
const pin = (over = {}) => ({
  id: 'a', contributor_name: 'Ann', story_text: 'My <b>okra</b>', privacy_mode: 'city',
  display_lat: 33.1, display_lng: -96.2, country: 'US', photo_urls: ['https://cdn/x.jpg'], ...over,
});
const build = (input) => buildWhereOkraIsGrowing({ asOf, siteUrl, ...input });

test('headline numbers are sanitized and regions come from by_region', () => {
  const model = build({
    stats: { total_pins: 5, country_count: 'x', seed_packets_sent: -3, by_region: [
      { region: 'TX', country: 'US', count: 2 }, { region: 'TX', country: 'US', count: 1 },
      { region: 'OK', country: 'US', count: 3 }, { region: '', count: 4 }, { region: 'NM', count: 0 },
    ] },
    submissions: [pin()],
  });
  assert.equal(model.path, WHERE_OKRA_IS_GROWING_PATH);
  assert.deepEqual(model.headline, { gardens: 5, countries: 0, regions: 2, seedPacketsMailed: 0, photosShared: 1 });
  assert.deepEqual(model.byRegion.map((r) => [r.region, r.count]), [['OK', 3], ['TX', 3]]);
});

test('empty by_region falls back to countries; non-empty all-dropped does not', () => {
  const subs = [pin(), pin({ id: 'b' }), pin({ id: 'c', country: null })];
  assert.deepEqual(build({ stats: { by_region: [] }, submissions: subs }).byRegion, [{ region: 'US', country: 'US', count: 2 }]);
  assert.deepEqual(build({ stats: { by_region: [{ region: '', count: 1 }] }, submissions: subs }).byRegion, []);
});

test('counted submissions follow the zero-coordinate and status rules', () => {
  const model = build({ stats: {}, submissions: [
    pin({ display_lat: 0, display_lng: 0 }), pin({ display_lat: null, display_lng: null }),
    pin({ status: 'pending_review' }), pin({ display_lat: undefined, display_lng: undefined }),
    pin({ display_lat: 0, display_lng: 5, status: 'approved' }),
  ] });
  assert.equal(model.headline.photosShared, 2);
});

test('stories: required fields, max 6, country-only label, no coordinates or email', () => {
  const subs = Array.from({ length: 8 }, (_, i) => pin({ id: String(i), contributor_name: `G${i}`, contributor_email: 'a@b.c', raw_location_text: '1 Main St' }));
  subs.unshift(pin({ story_text: '' }), pin({ photo_urls: [] }));
  const model = build({ stats: {}, submissions: subs });
  assert.equal(model.stories.length, 6);
  assert.equal(model.stories[0].name, 'G0');
  assert.equal(model.stories[0].regionLabel, 'US');
  const out = JSON.stringify(model);
  assert.ok(!out.includes('a@b.c') && !out.includes('1 Main St') && !out.includes('33.1') && !out.includes('-96.2'));
});

test('json-ld has a breadcrumb ending at the page and a valid Dataset', () => {
  const model = build({ stats: { total_pins: 1 }, submissions: [] });
  const crumbs = model.jsonLd.find((b) => b['@type'] === 'BreadcrumbList');
  assert.equal(crumbs.itemListElement.at(-1).item, `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`);
  const datasets = model.jsonLd.filter((b) => b['@type'] === 'Dataset');
  assert.ok(datasets.length <= 1);
  for (const d of datasets) {
    assert.equal(d.url, `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`);
    assert.ok(d.description.includes(asOf));
  }
  assert.match(model.links.seedRequest, /^\/.*seed/);
});

test('fallback html escapes text and includes numbers, as-of, rows and links', () => {
  const model = build({ stats: { total_pins: 1234, by_region: [{ region: '<TX>', country: 'US', count: 2 }] }, submissions: [pin()] });
  assert.ok(model.fallbackHtml.includes('1,234'));
  assert.ok(model.fallbackHtml.includes(asOf));
  assert.ok(model.fallbackHtml.includes('&lt;TX&gt;'));
  assert.ok(model.fallbackHtml.includes('My &lt;b&gt;okra&lt;/b&gt;'));
  assert.ok(!model.fallbackHtml.includes('<b>'));
  assert.ok(model.fallbackHtml.includes(model.links.map));
});
