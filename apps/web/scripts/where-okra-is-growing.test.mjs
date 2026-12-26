import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RESERVED_GUIDE_SLUGS } from '../src/site/okra-guides/guide-core.mjs';
import { whereOkraIsGrowingSnapshot } from '../src/site/where-okra-is-growing-snapshot.mjs';
import { buildWhereOkraIsGrowing, WHERE_OKRA_IS_GROWING_PATH } from '../src/site/where-okra-is-growing.mjs';
import { publicMapBase, refreshSnapshot } from './refresh-where-okra-snapshot.mjs';
import { seoRoutes, siteUrl } from './seo-data.mjs';

const stats = { total_pins: 4, country_count: 2, contributor_count: 3, seed_packets_sent: 1234 };
const pin = (over = {}) => ({
  id: 'p1',
  contributor_name: 'Ada',
  story_text: 'Pods by July.',
  privacy_mode: 'city',
  display_lat: 33.19876,
  display_lng: -96.61543,
  country: 'United States of America',
  photo_urls: ['https://cdn.example/a.jpg'],
  ...over,
});
const build = (input) => buildWhereOkraIsGrowing({ stats, submissions: [], asOf: '2026-12-01', siteUrl: 'https://example.org', ...input });

test('headline numbers come from stats and are never negative or NaN', () => {
  const model = build({ stats: { total_pins: -3, country_count: 'many', seed_packets_sent: undefined } });
  assert.deepEqual(model.headline, { gardens: 0, countries: 0, regions: 0, seedPacketsMailed: 0, photosShared: 0 });
  assert.equal(build({}).headline.seedPacketsMailed, 1234);
});

test('by_region rows are merged, cleaned and sorted', () => {
  const model = build({
    stats: {
      ...stats,
      by_region: [
        { region: 'Texas', country: 'US', count: 1 },
        { region: 'Ohio', country: 'US', count: 3 },
        { region: 'Texas', country: 'US', count: 2 },
        { region: '', country: 'US', count: 9 },
        { region: 'Iowa', country: 'US', count: 0 },
      ],
    },
    submissions: [pin({ country: 'Canada' })],
  });
  assert.deepEqual(model.byRegion, [
    { region: 'Ohio', country: 'US', count: 3 },
    { region: 'Texas', country: 'US', count: 3 },
  ]);
  assert.equal(model.headline.regions, 2);
});

test('an unusable non-empty by_region does not fall back to pins', () => {
  const model = build({ stats: { ...stats, by_region: [{ region: '', count: 1 }] }, submissions: [pin()] });
  assert.deepEqual(model.byRegion, []);
});

test('without by_region, counted pins are grouped by country', () => {
  const submissions = [
    pin(),
    pin({ status: 'approved', display_lat: undefined, display_lng: undefined, country: 'Canada' }),
    pin({ status: 'pending_review' }),
    pin({ display_lat: 0, display_lng: 0 }),
    pin({ display_lat: null, display_lng: '' }),
    pin({ country: null }),
  ];
  for (const by_region of [undefined, null, [], 'nope']) {
    const model = build({ stats: { ...stats, by_region }, submissions });
    assert.deepEqual(model.byRegion.map((row) => [row.region, row.count]), [['Canada', 1], ['United States of America', 1]]);
    assert.equal(model.headline.photosShared, 3);
  }
});

test('stories and output leak no coordinates, typed locations or emails, in any privacy mode', () => {
  const submissions = ['exact', 'nearby', 'neighborhood', 'city'].map((privacy_mode) => pin({
    privacy_mode,
    raw_location_text: '12 Elm Street, McKinney',
    contributor_email: 'ada@example.com',
    story_text: 'Write me at ada@example.com.',
  }));
  submissions.push(pin({ contributor_name: 'private.person@example.com' }));
  const model = build({ submissions });
  assert.equal(model.stories.length, 4);
  assert.equal(model.stories[0].story, 'Write me at [email removed].');
  assert.equal(model.stories[0].regionLabel, 'United States of America');
  assert.doesNotMatch(JSON.stringify(model), /33\.19876|96\.61543|Elm Street|@example\.com|display_l/);
});

test('at most six complete stories, in input order, escaped in the fallback', () => {
  const submissions = [
    pin({ contributor_name: '' }),
    pin({ story_text: ' ' }),
    pin({ photo_urls: [] }),
    ...Array.from({ length: 8 }, (_, i) => pin({ contributor_name: `<b>${i}</b>` })),
  ];
  const model = build({ submissions });
  assert.deepEqual(model.stories.map((story) => story.name), [0, 1, 2, 3, 4, 5].map((i) => `<b>${i}</b>`));
  assert.match(model.fallbackHtml, /&lt;b&gt;0&lt;\/b&gt;/);
  assert.doesNotMatch(model.fallbackHtml, /<b>/);
  assert.match(model.fallbackHtml, /Seed packets mailed: 1,234/);
  assert.match(model.fallbackHtml, /2026-12-01/);
});

test('JSON-LD has breadcrumbs, and a dated Dataset once there is data', () => {
  const [breadcrumbs, dataset] = build({}).jsonLd;
  assert.equal(breadcrumbs['@type'], 'BreadcrumbList');
  assert.equal(breadcrumbs.itemListElement.at(-1).item, `https://example.org${WHERE_OKRA_IS_GROWING_PATH}`);
  assert.equal(dataset['@type'], 'Dataset');
  assert.match(dataset.description, /2026-12-01/);
  assert.equal(dataset.variableMeasured[0].value, 4);
  assert.deepEqual(build({ stats: {} }).jsonLd.map((block) => block['@type']), ['BreadcrumbList']);
});

test('the route is prerendered from the snapshot and its slug is reserved', () => {
  const route = seoRoutes.find((entry) => entry.path === WHERE_OKRA_IS_GROWING_PATH);
  const model = buildWhereOkraIsGrowing({ ...whereOkraIsGrowingSnapshot, siteUrl });
  assert.equal(route.prerender, true);
  assert.equal(route.bodyFallback, model.fallbackHtml);
  assert.deepEqual(route.extraJsonLd.map((block) => block.data), model.jsonLd);
  assert.ok(RESERVED_GUIDE_SLUGS.includes('where-okra-is-growing'));
});

test('refreshing keeps only publishable fields, and a failure keeps the old file', async () => {
  const outPath = join(await mkdtemp(join(tmpdir(), 'where-okra-')), 'snapshot.mjs');
  await writeFile(outPath, 'old', 'utf8');
  const respond = (pinsOk) => async (url) => ({
    ok: url.endsWith('/stats') || pinsOk,
    status: 500,
    json: async () => (url.endsWith('/stats') ? stats : { data: [pin({ story_text: 'me@example.com' }), pin({ display_lat: 0, display_lng: 0 }), pin({ contributor_name: 'me@example.com' })] }),
  });

  await assert.rejects(refreshSnapshot({ apiBase: 'https://api.example', outPath, fetchImpl: respond(false) }));
  assert.equal(await readFile(outPath, 'utf8'), 'old');

  const snapshot = await refreshSnapshot({ apiBase: 'https://api.example', outPath, fetchImpl: respond(true), asOf: '2026-12-02' });
  assert.deepEqual(snapshot.submissions.map((entry) => entry.contributor_name), ['Ada', null]);
  assert.doesNotMatch(await readFile(outPath, 'utf8'), /@example\.com|display_l|33\.19876/);
  assert.equal(publicMapBase('https://api.example/okra/'), 'https://api.example/okra');
});
