// The "Where okra is growing" page: model, privacy, prerender route and the
// snapshot refresh script.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildWhereOkraIsGrowing,
  WHERE_OKRA_IS_GROWING_PATH,
  whereOkraJsonLdId,
} from '../src/site/where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../src/site/where-okra-is-growing-snapshot.mjs';
import { refreshSnapshot } from './refresh-where-okra-snapshot.mjs';
import { seoRoutes, siteUrl } from './seo-data.mjs';

const stats = { total_pins: 4, country_count: 2, contributor_count: 3, seed_packets_sent: 30 };

const pin = (overrides) => ({
  id: 'id',
  contributor_name: 'Ana',
  story_text: 'First harvest',
  privacy_mode: 'exact',
  display_lat: 30.2672,
  display_lng: -97.7431,
  country: 'United States of America',
  photo_urls: ['https://cdn.example/a.webp'],
  ...overrides,
});

const build = (input) => buildWhereOkraIsGrowing({
  stats,
  submissions: [],
  asOf: '2026-12-01',
  siteUrl: 'https://example.org',
  ...input,
});

test('headline numbers are never NaN or negative', () => {
  const model = build({ stats: { total_pins: -3, country_count: 'many', seed_packets_sent: null } });
  assert.deepEqual(model.headline, { gardens: 0, countries: 0, regions: 0, seedPacketsMailed: 0, photosShared: 0 });
  assert.equal(build({ stats: undefined }).headline.gardens, 0);
});

test('by_region rows are merged, cleaned, sorted, and used exclusively', () => {
  const row = (region, count) => ({ region, country: 'United States of America', count });
  const model = build({
    stats: { ...stats, by_region: [row('Texas', 1), row('Ohio', 2), row('Texas', 1), row('', 9), row('Utah', 0)] },
    submissions: [pin({ country: 'Brazil' })],
  });
  assert.deepEqual(model.byRegion, [row('Ohio', 2), row('Texas', 2)]);
  assert.equal(model.headline.regions, 2);

  const allDropped = build({ stats: { ...stats, by_region: [row('', 1)] }, submissions: [pin()] });
  assert.deepEqual(allDropped.byRegion, []);
});

test('without by_region, counted pins are grouped by country', () => {
  const submissions = [
    pin({ country: 'Brazil' }),
    pin({ display_lat: undefined, display_lng: undefined }),
    pin({ status: 'approved' }),
    pin({ status: 'pending_review' }),
    pin({ display_lat: 0, display_lng: 0 }),
    pin({ display_lat: null, display_lng: null }),
    pin({ country: null }),
  ];
  for (const byRegion of [undefined, null, 'x', []]) {
    const model = build({ stats: { ...stats, by_region: byRegion }, submissions });
    assert.deepEqual(model.byRegion, [
      { region: 'United States of America', country: 'United States of America', count: 2 },
      { region: 'Brazil', country: 'Brazil', count: 1 },
    ]);
    assert.equal(model.headline.photosShared, 4);
  }
});

test('stories need a name, story and photo, and stop at six in input order', () => {
  const submissions = [
    pin({ contributor_name: ' ' }),
    pin({ story_text: null }),
    pin({ photo_urls: [] }),
    ...Array.from({ length: 8 }, (_, index) => pin({ contributor_name: `Grower ${index}`, country: null })),
  ];
  const { stories } = build({ submissions });
  assert.deepEqual(stories.map((story) => story.name), [0, 1, 2, 3, 4, 5].map((index) => `Grower ${index}`));
  assert.equal(stories[0].regionLabel, null);
});

test('no coordinates, raw location text or email addresses appear in the output', () => {
  for (const privacyMode of ['exact', 'nearby', 'neighborhood', 'city']) {
    const model = build({
      submissions: [pin({
        privacy_mode: privacyMode,
        raw_location_text: '12 Garden Lane',
        contributor_email: 'ana@example.com',
        contributor_name: 'ana@example.com',
        story_text: 'Write ana@example.com or visit 30.26720, -97.74310',
      })],
    });
    const output = JSON.stringify(model);
    for (const secret of ['30.26', '97.74', 'Garden Lane', 'ana@example.com']) {
      assert.ok(!output.includes(secret), `${secret} leaked for ${privacyMode}`);
    }
  }
});

test('fallback HTML carries the numbers and escapes grower text', () => {
  const model = build({ submissions: [pin({ contributor_name: '<b>Ana</b>', story_text: '"Big" & <script>' })] });
  assert.match(model.fallbackHtml, /Gardens on the map: 4/);
  assert.match(model.fallbackHtml, /Seed packets mailed: 30/);
  assert.match(model.fallbackHtml, /2026-12-01/);
  assert.match(model.fallbackHtml, /<td>United States of America<\/td><td>1<\/td>/);
  assert.match(model.fallbackHtml, /&quot;Big&quot; &amp; &lt;script&gt;/);
  assert.doesNotMatch(model.fallbackHtml, /<script|<b>/);
  assert.match(model.fallbackHtml, /href="\/okra"/);
  assert.match(model.fallbackHtml, /href="\/okra#request-seeds"/);
});

test('JSON-LD has a breadcrumb ending at the page and one Dataset', () => {
  const model = build({});
  const [breadcrumb, dataset] = model.jsonLd;
  assert.equal(breadcrumb['@type'], 'BreadcrumbList');
  assert.equal(breadcrumb.itemListElement.at(-1).item, `https://example.org${WHERE_OKRA_IS_GROWING_PATH}`);
  assert.equal(dataset['@type'], 'Dataset');
  assert.equal(dataset.url, `https://example.org${WHERE_OKRA_IS_GROWING_PATH}`);
  assert.ok(dataset.description.includes('2026-12-01'));
  assert.ok(dataset.variableMeasured.length > 0);
});

test('the route prerenders the snapshot model', () => {
  const route = seoRoutes.find((candidate) => candidate.path === WHERE_OKRA_IS_GROWING_PATH);
  const model = buildWhereOkraIsGrowing({ ...whereOkraIsGrowingSnapshot, siteUrl });
  assert.equal(route.prerender, true);
  assert.equal(route.bodyFallback, model.fallbackHtml);
  assert.deepEqual(route.extraJsonLd, model.jsonLd.map((data) => ({ id: whereOkraJsonLdId(data), data })));
});

test('refreshing writes an importable snapshot without coordinates, and keeps it on failure', async () => {
  const outPath = join(await mkdtemp(join(tmpdir(), 'where-okra-')), 'snapshot.mjs');
  const pins = [pin({}), pin({ id: 'null-island', display_lat: 0, display_lng: 0 })];
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () => (url === 'https://api.example/okra/stats' ? stats : { data: pins }),
  });

  await refreshSnapshot({ apiBase: 'https://api.example/okra/', outPath, fetchImpl, now: new Date('2026-12-02T10:00:00Z') });
  const written = await readFile(outPath, 'utf8');
  assert.doesNotMatch(written, /display_l|30\.26|null-island/);
  const { whereOkraIsGrowingSnapshot: snapshot } = await import(`file://${outPath}`);
  assert.equal(snapshot.asOf, '2026-12-02');
  assert.equal(build(snapshot).headline.photosShared, 1);

  await writeFile(outPath, 'previous', 'utf8');
  await assert.rejects(refreshSnapshot({ outPath, fetchImpl: async () => ({ ok: false, status: 500 }) }));
  await assert.rejects(refreshSnapshot({ outPath, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }));
  assert.equal(await readFile(outPath, 'utf8'), 'previous');
});
