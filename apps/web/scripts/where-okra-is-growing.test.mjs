import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildWhereOkraIsGrowing,
  toSnapshot,
  WHERE_OKRA_IS_GROWING_PATH,
  whereOkraJsonLdBlocks,
} from '../src/site/where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../src/site/where-okra-is-growing-snapshot.mjs';
import { okraPublicUrl, refreshSnapshot } from './refresh-where-okra-snapshot.mjs';
import { seoRoutes, siteUrl as seoSiteUrl } from './seo-data.mjs';

const siteUrl = 'https://example.org';
const asOf = '2026-12-20';
const stats = { total_pins: 4, country_count: 2, contributor_count: 3, seed_packets_sent: 28 };
const pin = (overrides = {}) => ({
  id: 'p1',
  contributor_name: 'Ada',
  story_text: 'Six feet tall by August.',
  privacy_mode: 'city',
  display_lat: 30.26715,
  display_lng: -97.74306,
  country: 'United States of America',
  photo_urls: ['https://cdn.example.org/a.jpg'],
  ...overrides,
});
const build = (input) => buildWhereOkraIsGrowing({ stats, submissions: [], asOf, siteUrl, ...input });

test('headline numbers never go missing, NaN or negative', () => {
  const { headline } = build({ stats: { total_pins: 'x', country_count: -3, seed_packets_sent: null } });
  assert.deepEqual(headline, { gardens: 0, countries: 0, regions: 0, seedPacketsMailed: 0, photosShared: 0 });
});

test('a non-empty by_region is merged, cleaned, sorted and used exclusively', () => {
  const by_region = [
    { region: 'Texas', country: 'US', count: 2 },
    { region: 'Ohio', country: 'US', count: 3 },
    { region: 'Texas', country: 'US', count: 1 },
    { region: '', country: 'US', count: 9 },
    { region: 'Iowa', country: 'US', count: 0 },
    { region: 'Utah', country: 'US', count: 'many' },
  ];
  const model = build({ stats: { ...stats, by_region }, submissions: [pin()] });
  assert.deepEqual(model.byRegion, [
    { region: 'Ohio', country: 'US', count: 3 },
    { region: 'Texas', country: 'US', count: 3 },
  ]);
  assert.equal(model.headline.regions, 2);

  const allDropped = build({ stats: { ...stats, by_region: [{ region: '', count: 1 }] }, submissions: [pin()] });
  assert.deepEqual(allDropped.byRegion, []);
});

test('without by_region, counted pins are grouped by country', () => {
  const submissions = [
    pin(),
    pin({ country: 'Nigeria', status: 'approved', display_lat: undefined, display_lng: undefined }),
    pin({ country: 'Nigeria', display_lat: 0 }),
    pin({ country: null }),
    pin({ country: 'Brazil', status: 'pending_review' }),
    pin({ country: 'Brazil', display_lat: null, display_lng: '0' }),
  ];
  for (const by_region of [undefined, null, 'nope', []]) {
    const model = build({ stats: { ...stats, by_region }, submissions });
    assert.deepEqual(model.byRegion, [
      { region: 'Nigeria', country: 'Nigeria', count: 2 },
      { region: 'United States of America', country: 'United States of America', count: 1 },
    ]);
    assert.equal(model.headline.photosShared, 4);
  }
});

test('stories need a name, text and photo, and are capped at six in input order', () => {
  const submissions = [
    pin({ contributor_name: ' ' }),
    pin({ story_text: null }),
    pin({ photo_urls: [] }),
    ...Array.from({ length: 8 }, (_, index) => pin({ contributor_name: `Grower ${index}` })),
  ];
  const { stories } = build({ submissions });
  assert.deepEqual(stories.map((story) => story.name), [0, 1, 2, 3, 4, 5].map((index) => `Grower ${index}`));
  assert.equal(stories[0].regionLabel, 'United States of America');
});

test('output never carries coordinates, raw location text or email addresses', () => {
  for (const privacy_mode of ['exact', 'nearby', 'neighborhood', 'city']) {
    const model = build({
      submissions: [pin({
        privacy_mode,
        raw_location_text: '12 Elm Street',
        contributor_email: 'private@example.net',
        contributor_name: 'ada@example.net',
        story_text: 'Write me at ada.l@example.net. My bed is at 30.26715, -97.74306.',
      })],
    });
    const output = JSON.stringify(model);
    for (const secret of ['30.26715', '97.74306', 'Elm Street', 'private@', 'ada@', 'ada.l@']) {
      assert.ok(!output.includes(secret), `${secret} leaked at ${privacy_mode}`);
    }
  }
});

test('fallback HTML carries the content and escapes grower text', () => {
  const model = build({ submissions: [pin({ contributor_name: '<Ada & "Bo">', story_text: '<script>x</script>' })] });
  assert.ok(!model.fallbackHtml.includes('<script>'));
  assert.match(model.fallbackHtml, /&lt;Ada &amp; &quot;Bo&quot;&gt;/);
  assert.match(model.fallbackHtml, /Gardens on the map: 4/);
  assert.match(model.fallbackHtml, /Seed packets mailed: 28/);
  assert.ok(model.fallbackHtml.includes(asOf));
  assert.ok(model.fallbackHtml.includes('href="/okra"'));
  assert.ok(model.fallbackHtml.includes('href="/okra?request=seeds"'));
});

test('JSON-LD always has breadcrumbs, and a Dataset only when there is data', () => {
  const { jsonLd } = build({ submissions: [pin()] });
  assert.deepEqual(jsonLd.map((block) => block['@type']), ['BreadcrumbList', 'Dataset']);
  assert.equal(jsonLd[0].itemListElement.at(-1).item, `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`);
  assert.equal(jsonLd[1].url, `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`);
  assert.ok(jsonLd[1].description.includes(asOf));

  const empty = build({ stats: {} });
  assert.deepEqual(empty.jsonLd.map((block) => block['@type']), ['BreadcrumbList']);
});

test('the snapshot builds the same page without coordinates or unused names', () => {
  const submissions = [pin(), pin({ contributor_name: 'No Photo', photo_urls: [] }), pin({ status: 'denied' })];
  const snapshot = toSnapshot({ stats, submissions, asOf });
  assert.deepEqual(buildWhereOkraIsGrowing({ ...snapshot, siteUrl }), build({ submissions }));
  const text = JSON.stringify(snapshot);
  assert.ok(!text.includes('display_'));
  assert.ok(!text.includes('No Photo'));
});

test('the route is prerendered from the committed snapshot', () => {
  const route = seoRoutes.find((candidate) => candidate.path === WHERE_OKRA_IS_GROWING_PATH);
  const model = buildWhereOkraIsGrowing({ ...whereOkraIsGrowingSnapshot, siteUrl: seoSiteUrl });
  assert.equal(route.prerender, true);
  assert.equal(route.bodyFallback, model.fallbackHtml);
  assert.deepEqual(route.extraJsonLd, whereOkraJsonLdBlocks(model.jsonLd));
});

test('refreshing rewrites the snapshot, and a failure leaves it alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'where-okra-'));
  const outPath = join(dir, 'snapshot.mjs');
  const respond = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
  const fetchImpl = async (url) => respond(url.endsWith('/stats') ? stats : { data: [pin()] });

  try {
    await writeFile(outPath, 'original', 'utf8');
    const failures = [
      { fetchImpl: async () => respond({}, false) },
      { fetchImpl: async () => respond({ message: 'wrong shape' }) },
      { fetchImpl: async () => { throw new Error('offline'); } },
      { apiBase: '' },
    ];
    for (const failure of failures) {
      await assert.rejects(refreshSnapshot({ apiBase: 'https://api.example.org/api', outPath, asOf, ...failure }));
      assert.equal(await readFile(outPath, 'utf8'), 'original');
    }

    await refreshSnapshot({ apiBase: 'https://api.example.org/api', outPath, fetchImpl, asOf });
    const { whereOkraIsGrowingSnapshot: written } = await import(pathToFileURL(outPath).href);
    assert.equal(written.asOf, asOf);
    assert.equal(written.stats.total_pins, 4);
    assert.equal(written.submissions.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the API base is joined the same way the app does it', () => {
  assert.equal(okraPublicUrl('https://api.example.org/api/'), 'https://api.example.org/api/okra');
  assert.equal(okraPublicUrl('https://api.example.org/okra'), 'https://api.example.org/okra');
});
