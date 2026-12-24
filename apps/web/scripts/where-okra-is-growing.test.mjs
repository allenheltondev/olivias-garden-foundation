import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWhereOkraIsGrowing,
  WHERE_OKRA_IS_GROWING_PATH,
} from '../src/site/where-okra-is-growing.mjs';
import { seoRoutes } from './seo-data.mjs';

const siteUrl = 'https://example.org';
const asOf = '2026-03-01';
const pin = (over = {}) => ({
  id: 'a', contributor_name: 'Ann', story_text: 'Grew okra', privacy_mode: 'city',
  display_lat: 30.1, display_lng: -97.2, country: 'United States', photo_urls: ['https://cdn/x.jpg'], ...over,
});
const build = (input) => buildWhereOkraIsGrowing({ asOf, siteUrl, ...input });

test('headline numbers come from stats and clamp bad values', () => {
  const model = build({ stats: { total_pins: 5, country_count: 'x', seed_packets_sent: -3 }, submissions: [] });
  assert.deepEqual(model.headline, { gardens: 5, countries: 0, regions: 0, seedPacketsMailed: 0, photosShared: 0 });
});

test('by_region is used exclusively when non-empty, merged and sorted', () => {
  const model = build({
    stats: { by_region: [
      { region: 'B', country: 'X', count: 1 }, { region: 'A', country: 'X', count: 1 },
      { region: 'B', country: 'X', count: 2 }, { region: '', country: 'X', count: 9 }, { region: 'C', count: 0 },
    ] },
    submissions: [pin()],
  });
  assert.deepEqual(model.byRegion.map((r) => [r.region, r.count]), [['B', 3], ['A', 1]]);
  assert.equal(model.headline.regions, 2);
  const dropped = build({ stats: { by_region: [{ region: '', count: 1 }] }, submissions: [pin()] });
  assert.deepEqual(dropped.byRegion, []);
});

test('empty by_region falls back to counted submissions by country', () => {
  const model = build({
    stats: { by_region: [] },
    submissions: [pin(), pin({ id: 'b' }), pin({ id: 'c', country: 'Canada' }),
      pin({ id: 'd', status: 'pending' }), pin({ id: 'e', display_lat: 0, display_lng: 0 }),
      pin({ id: 'f', display_lat: undefined, display_lng: undefined, country: 'Canada' })],
  });
  assert.deepEqual(model.byRegion, [
    { region: 'Canada', country: 'Canada', count: 2 },
    { region: 'United States', country: 'United States', count: 2 },
  ]);
  assert.equal(model.headline.photosShared, 4);
});

test('stories are privacy-safe, capped at 6, and need name, story and photo', () => {
  const submissions = Array.from({ length: 8 }, (_, i) => pin({ id: String(i), story_text: `Mail me at a@b.com ${i}` }));
  submissions.unshift(pin({ contributor_name: '' }), pin({ photo_urls: [] }));
  const model = build({ stats: {}, submissions });
  assert.equal(model.stories.length, 6);
  assert.equal(model.stories[0].regionLabel, 'United States');
  const out = JSON.stringify(model);
  assert.ok(!out.includes('a@b.com'));
  assert.ok(!out.includes('30.1'));
  assert.ok(!out.includes('-97.2'));
});

test('json-ld has a breadcrumb and a valid Dataset; html is escaped', () => {
  const model = build({ stats: { total_pins: 2 }, submissions: [pin({ contributor_name: '<b>x</b>' })] });
  const types = model.jsonLd.map((b) => b['@type']);
  assert.ok(types.includes('BreadcrumbList'));
  assert.equal(types.filter((t) => t === 'Dataset').length, 1);
  const dataset = model.jsonLd.find((b) => b['@type'] === 'Dataset');
  assert.equal(dataset.url, siteUrl + WHERE_OKRA_IS_GROWING_PATH);
  assert.ok(dataset.description.includes(asOf));
  assert.ok(model.fallbackHtml.includes(asOf));
  assert.ok(!model.fallbackHtml.includes('<b>x</b>'));
  assert.ok(model.links.seedRequest.startsWith('/') && model.links.seedRequest.includes('seed'));
});

test('route is registered for prerender with the model fallback', () => {
  const route = seoRoutes.find((r) => r.path === WHERE_OKRA_IS_GROWING_PATH);
  assert.ok(route?.prerender);
  assert.ok(route.bodyFallback.includes('As of'));
  assert.ok(route.extraJsonLd.some((b) => b.data['@type'] === 'BreadcrumbList'));
});
