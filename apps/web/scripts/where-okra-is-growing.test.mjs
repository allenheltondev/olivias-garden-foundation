import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WHERE_OKRA_IS_GROWING_PATH, buildWhereOkraIsGrowing } from '../src/site/where-okra-is-growing.mjs';
import { seoRoutes, siteUrl } from './seo-data.mjs';

const base = { asOf: '2026-12-21', siteUrl: 'https://example.org' };
const sub = (over = {}) => ({
  id: '1', contributor_name: 'Ann', story_text: 'Grew it', privacy_mode: 'exact',
  display_lat: 30, display_lng: -97, country: 'United States', photo_urls: ['https://cdn/a.jpg'], ...over,
});

test('headline numbers default to 0 and never go negative', () => {
  const m = buildWhereOkraIsGrowing({ ...base, stats: { total_pins: 'x', country_count: -2, seed_packets_sent: 7 }, submissions: [] });
  assert.deepEqual([m.headline.gardens, m.headline.countries, m.headline.seedPacketsDistributed], [0, 0, 7]);
});

test('by_region merges, filters, and sorts; non-empty array is exclusive', () => {
  const m = buildWhereOkraIsGrowing({
    ...base,
    stats: { by_region: [{ region: 'TX', country: 'US', count: 2 }, { region: 'TX', country: 'US', count: 1 }, { region: 'CA', country: 'US', count: 3 }, { region: '', count: 5 }, { region: 'NY', count: 0 }] },
    submissions: [sub()],
  });
  assert.deepEqual(m.byRegion, [{ region: 'CA', country: 'US', count: 3 }, { region: 'TX', country: 'US', count: 3 }]);
  assert.equal(m.headline.regions, 2);
  const none = buildWhereOkraIsGrowing({ ...base, stats: { by_region: [{ region: '' }] }, submissions: [sub()] });
  assert.deepEqual(none.byRegion, []);
});

test('empty by_region falls back to counted submissions by country', () => {
  const m = buildWhereOkraIsGrowing({
    ...base, stats: { by_region: [] },
    submissions: [sub(), sub({ display_lat: undefined, display_lng: undefined }), sub({ display_lat: 0, display_lng: 0 }), sub({ status: 'pending' }), sub({ country: null })],
  });
  assert.deepEqual(m.byRegion, [{ region: 'United States', country: 'United States', count: 2 }]);
  assert.equal(m.headline.photosShared, 3);
});

test('stories are privacy-safe and capped at 6', () => {
  const subs = Array.from({ length: 8 }, (_, i) => sub({ id: String(i), story_text: `Mail me at a@b.com <b>${i}</b>` }));
  const m = buildWhereOkraIsGrowing({ ...base, stats: {}, submissions: [...subs, sub({ photo_urls: [] }), sub({ contributor_name: '' })] });
  assert.equal(m.stories.length, 6);
  const out = JSON.stringify(m);
  assert.doesNotMatch(out, /a@b\.com|display_l|30,|-97/);
  assert.match(m.fallbackHtml, /&lt;b&gt;0&lt;\/b&gt;/);
  assert.equal(m.stories[0].regionLabel, 'United States');
});

test('json-ld has breadcrumb ending at the page and one valid Dataset', () => {
  const m = buildWhereOkraIsGrowing({ ...base, stats: {}, submissions: [] });
  const crumbs = m.jsonLd.find((b) => b['@type'] === 'BreadcrumbList').itemListElement;
  assert.equal(crumbs.at(-1).item, `https://example.org${WHERE_OKRA_IS_GROWING_PATH}`);
  const datasets = m.jsonLd.filter((b) => b['@type'] === 'Dataset');
  assert.equal(datasets.length, 1);
  assert.equal(datasets[0].url, `https://example.org${WHERE_OKRA_IS_GROWING_PATH}`);
  assert.ok(datasets[0].description.includes('2026-12-21'));
});

test('route is registered for prerender with the model fallback', () => {
  const route = seoRoutes.find((r) => r.path === WHERE_OKRA_IS_GROWING_PATH);
  assert.ok(route?.prerender);
  assert.match(route.bodyFallback, /as of /);
  assert.ok(route.extraJsonLd.some((b) => b.data['@type'] === 'BreadcrumbList'));
  assert.ok(siteUrl);
});
