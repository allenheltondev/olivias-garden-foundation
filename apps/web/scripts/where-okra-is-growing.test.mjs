// Tests for the /okra/where-okra-is-growing page model (#425) and its
// registration in the build-time SEO/prerender route list.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildWhereOkraIsGrowing,
  WHERE_OKRA_IS_GROWING_PATH,
  whereOkraJsonLdBlocks,
} from '../src/site/where-okra-is-growing.mjs';
import { whereOkraIsGrowingSnapshot } from '../src/site/where-okra-is-growing-snapshot.mjs';

const siteUrl = 'https://oliviasgarden.org';
const asOf = '2026-12-24';

function build(overrides = {}) {
  return buildWhereOkraIsGrowing({ stats: {}, submissions: [], asOf, siteUrl, ...overrides });
}

describe('exports', () => {
  test('WHERE_OKRA_IS_GROWING_PATH is the page path', () => {
    assert.equal(WHERE_OKRA_IS_GROWING_PATH, '/okra/where-okra-is-growing');
  });

  test('buildWhereOkraIsGrowing is pure and synchronous', () => {
    const input = { stats: { total_pins: 5 }, submissions: [], asOf, siteUrl };
    const first = buildWhereOkraIsGrowing(input);
    const second = buildWhereOkraIsGrowing(input);
    assert.deepEqual(first, second);
    assert.notEqual(first, second);
  });
});

describe('headline numbers', () => {
  test('gardens/countries/seedPacketsMailed come from stats', () => {
    const model = build({
      stats: { total_pins: 42, country_count: 7, seed_packets_sent: 130 },
    });
    assert.equal(model.headline.gardens, 42);
    assert.equal(model.headline.countries, 7);
    assert.equal(model.headline.seedPacketsMailed, 130);
  });

  test('missing, non-numeric, negative, and NaN stats become 0, never NaN/negative', () => {
    for (const value of [undefined, null, 'abc', {}, -5, NaN, Infinity, -Infinity]) {
      const model = build({ stats: { total_pins: value, country_count: value, seed_packets_sent: value } });
      assert.equal(model.headline.gardens, 0, `total_pins=${String(value)}`);
      assert.equal(model.headline.countries, 0, `country_count=${String(value)}`);
      assert.equal(model.headline.seedPacketsMailed, 0, `seed_packets_sent=${String(value)}`);
      assert.ok(Number.isFinite(model.headline.gardens));
    }
  });

  test('zero stats stay zero', () => {
    const model = build({ stats: { total_pins: 0, country_count: 0, seed_packets_sent: 0 } });
    assert.equal(model.headline.gardens, 0);
    assert.equal(model.headline.countries, 0);
    assert.equal(model.headline.seedPacketsMailed, 0);
  });

  test('missing stats object entirely still yields a model', () => {
    const model = buildWhereOkraIsGrowing({ submissions: [], asOf, siteUrl });
    assert.equal(model.headline.gardens, 0);
    assert.equal(model.headline.regions, 0);
    assert.equal(model.path, WHERE_OKRA_IS_GROWING_PATH);
    assert.equal(model.asOf, asOf);
  });

  test('regions is byRegion.length', () => {
    const model = build({
      stats: {
        by_region: [
          { region: 'Texas', country: 'US', count: 3 },
          { region: 'Ontario', country: 'CA', count: 2 },
        ],
      },
    });
    assert.equal(model.headline.regions, 2);
    assert.equal(model.headline.regions, model.byRegion.length);
  });
});

describe('byRegion from stats.by_region', () => {
  test('a non-empty by_region array is used exclusively', () => {
    const model = build({
      stats: { by_region: [{ region: 'Texas', country: 'US', count: 5 }] },
      submissions: [
        { id: 'a', country: 'Japan', display_lat: 1, display_lng: 1 },
        { id: 'b', country: 'Japan', display_lat: 2, display_lng: 2 },
      ],
    });
    assert.deepEqual(model.byRegion, [{ region: 'Texas', country: 'US', count: 5 }]);
  });

  test('duplicate region+country rows are merged', () => {
    const model = build({
      stats: {
        by_region: [
          { region: 'Texas', country: 'US', count: 2 },
          { region: 'Texas', country: 'US', count: 3 },
          { region: 'Ontario', country: 'CA', count: 4 },
        ],
      },
    });
    assert.deepEqual(model.byRegion, [
      { region: 'Texas', country: 'US', count: 5 },
      { region: 'Ontario', country: 'CA', count: 4 },
    ]);
  });

  test('rows with missing/empty region or non-positive/non-numeric count are dropped', () => {
    const model = build({
      stats: {
        by_region: [
          { region: '', country: 'US', count: 5 },
          { region: '   ', country: 'US', count: 5 },
          { region: null, country: 'US', count: 5 },
          { country: 'US', count: 5 },
          { region: 'Texas', country: 'US', count: 0 },
          { region: 'Texas', country: 'US', count: -2 },
          { region: 'Texas', country: 'US', count: 'abc' },
          { region: 'Texas', country: 'US', count: null },
          { region: 'Ohio', country: 'US', count: 2 },
        ],
      },
    });
    assert.deepEqual(model.byRegion, [{ region: 'Ohio', country: 'US', count: 2 }]);
  });

  test('a non-empty by_region where every row is dropped yields [] and no submission fallback', () => {
    const model = build({
      stats: { by_region: [{ region: '', country: 'US', count: 0 }] },
      submissions: [{ id: 'a', country: 'Japan', display_lat: 1, display_lng: 1 }],
    });
    assert.deepEqual(model.byRegion, []);
    assert.equal(model.headline.regions, 0);
  });

  test('sorted by count descending, then region ascending', () => {
    const model = build({
      stats: {
        by_region: [
          { region: 'Beta', country: 'X', count: 2 },
          { region: 'Alpha', country: 'X', count: 2 },
          { region: 'Gamma', country: 'X', count: 9 },
        ],
      },
    });
    assert.deepEqual(
      model.byRegion.map((row) => row.region),
      ['Gamma', 'Alpha', 'Beta'],
    );
  });
});

describe('byRegion fallback from submissions', () => {
  const counted = (overrides) => ({
    id: 'x',
    display_lat: 10,
    display_lng: 20,
    ...overrides,
  });

  test('missing by_region aggregates counted submissions by country', () => {
    const model = build({
      submissions: [
        counted({ id: 'a', country: 'US' }),
        counted({ id: 'b', country: 'US' }),
        counted({ id: 'c', country: 'CA' }),
      ],
    });
    assert.deepEqual(model.byRegion, [
      { region: 'US', country: 'US', count: 2 },
      { region: 'CA', country: 'CA', count: 1 },
    ]);
  });

  test('null, non-array, and empty-array by_region all fall back to submissions', () => {
    const submissions = [counted({ id: 'a', country: 'US' })];
    for (const byRegion of [null, undefined, 'nope', [], {}]) {
      const model = build({ stats: { by_region: byRegion }, submissions });
      assert.deepEqual(model.byRegion, [{ region: 'US', country: 'US', count: 1 }], `by_region=${JSON.stringify(byRegion)}`);
    }
  });

  test('counted submissions with no country contribute no row', () => {
    const model = build({
      submissions: [
        counted({ id: 'a', country: null }),
        counted({ id: 'b' }),
        counted({ id: 'c', country: '' }),
        counted({ id: 'd', country: '  ' }),
        counted({ id: 'e', country: 'US' }),
      ],
    });
    assert.deepEqual(model.byRegion, [{ region: 'US', country: 'US', count: 1 }]);
  });

  test('an empty byRegion still yields headline numbers, as-of date, stories, and links', () => {
    const model = build({
      stats: { total_pins: 3, country_count: 1, seed_packets_sent: 9 },
      submissions: [
        counted({
          id: 'a',
          country: null,
          contributor_name: 'Alice',
          story_text: 'My okra is tall.',
          photo_urls: ['https://cdn.example.com/a.jpg'],
        }),
      ],
    });
    assert.deepEqual(model.byRegion, []);
    assert.equal(model.headline.gardens, 3);
    assert.equal(model.headline.regions, 0);
    assert.equal(model.asOf, asOf);
    assert.equal(model.stories.length, 1);
    assert.equal(model.links.map, '/okra');
    assert.match(model.fallbackHtml, /3/);
    assert.match(model.fallbackHtml, /2026-12-24/);
  });
});

describe('counted submissions', () => {
  const sub = (overrides) => ({
    id: 'x',
    country: 'US',
    contributor_name: 'Alice',
    story_text: 'Story',
    photo_urls: ['https://cdn.example.com/p.jpg'],
    ...overrides,
  });

  test('status absent or approved counts; other statuses do not', () => {
    const model = build({
      submissions: [
        sub({ id: 'a' }), // status absent
        sub({ id: 'b', status: 'approved' }),
        sub({ id: 'c', status: 'pending_review' }),
        sub({ id: 'd', status: 'denied' }),
      ],
    });
    // photosShared counts 1 photo per counted submission
    assert.equal(model.headline.photosShared, 2);
    assert.equal(model.stories.length, 2);
  });

  test('the zero-coordinate sentinel never counts, in any coercible form', () => {
    const sentinels = [
      { display_lat: 0, display_lng: 0 },
      { display_lat: null, display_lng: null },
      { display_lat: '0', display_lng: '0' },
      { display_lat: '', display_lng: '' },
      { display_lat: 0.0, display_lng: -0 },
    ];
    for (const coords of sentinels) {
      const model = build({ submissions: [sub({ id: 'a', ...coords })] });
      assert.equal(model.headline.photosShared, 0, JSON.stringify(coords));
      assert.equal(model.stories.length, 0, JSON.stringify(coords));
      assert.deepEqual(model.byRegion, [], JSON.stringify(coords));
    }
  });

  test('missing or non-numeric coordinates still count (they coerce to NaN, not 0)', () => {
    const cases = [
      {},
      { display_lat: undefined, display_lng: undefined },
      { display_lat: 'abc', display_lng: 'def' },
      { display_lat: NaN, display_lng: NaN },
    ];
    for (const coords of cases) {
      const model = build({ submissions: [sub({ id: 'a', ...coords })] });
      assert.equal(model.headline.photosShared, 1, JSON.stringify(coords));
      assert.equal(model.stories.length, 1, JSON.stringify(coords));
    }
  });

  test('exactly one zero or one missing coordinate still counts', () => {
    const cases = [
      { display_lat: 0, display_lng: 5 },
      { display_lat: 5, display_lng: 0 },
      { display_lat: 0 },
      { display_lng: 0 },
    ];
    for (const coords of cases) {
      const model = build({ submissions: [sub({ id: 'a', ...coords })] });
      assert.equal(model.headline.photosShared, 1, JSON.stringify(coords));
    }
  });

  test('non-object entries in submissions are ignored', () => {
    const model = build({ submissions: [null, undefined, 42, 'nope', sub({ id: 'a' })] });
    assert.equal(model.headline.photosShared, 1);
  });
});

describe('photosShared', () => {
  test('counts photo URLs on counted submissions only', () => {
    const model = build({
      submissions: [
        { id: 'a', display_lat: 1, display_lng: 1, photo_urls: ['u1', 'u2', 'u3'] },
        { id: 'b', display_lat: 1, display_lng: 1, photo_urls: ['u4'] },
        { id: 'c', display_lat: 0, display_lng: 0, photo_urls: ['u5', 'u6'] }, // sentinel
        { id: 'd', display_lat: 1, display_lng: 1, photo_urls: [] },
        { id: 'e', display_lat: 1, display_lng: 1 }, // no photo_urls
        { id: 'f', display_lat: 1, display_lng: 1, photo_urls: null },
        { id: 'g', status: 'denied', display_lat: 1, display_lng: 1, photo_urls: ['u7'] },
      ],
    });
    assert.equal(model.headline.photosShared, 4);
  });
});

describe('stories', () => {
  const storySub = (overrides) => ({
    id: 'x',
    display_lat: 1,
    display_lng: 1,
    contributor_name: 'Alice',
    story_text: 'My okra feeds the neighborhood.',
    photo_urls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'],
    country: 'US',
    ...overrides,
  });

  test('requires non-empty name, story, and at least one photo URL', () => {
    const model = build({
      submissions: [
        storySub({ id: 'a' }),
        storySub({ id: 'b', contributor_name: '' }),
        storySub({ id: 'c', contributor_name: '   ' }),
        storySub({ id: 'd', contributor_name: null }),
        storySub({ id: 'e', story_text: '' }),
        storySub({ id: 'f', story_text: null }),
        storySub({ id: 'g', photo_urls: [] }),
        storySub({ id: 'h', photo_urls: null }),
      ],
    });
    assert.equal(model.stories.length, 1);
    assert.deepEqual(model.stories[0], {
      name: 'Alice',
      story: 'My okra feeds the neighborhood.',
      photoUrl: 'https://cdn.example.com/a.jpg',
      regionLabel: 'US',
    });
  });

  test('at most 6 stories, in input order', () => {
    const submissions = Array.from({ length: 10 }, (_, i) =>
      storySub({ id: `s${i}`, contributor_name: `Grower ${i}` }),
    );
    const model = build({ submissions });
    assert.equal(model.stories.length, 6);
    assert.deepEqual(
      model.stories.map((story) => story.name),
      ['Grower 0', 'Grower 1', 'Grower 2', 'Grower 3', 'Grower 4', 'Grower 5'],
    );
  });

  test('regionLabel is the country or null, never finer', () => {
    const withCountry = build({ submissions: [storySub({ id: 'a', country: 'Japan' })] });
    assert.equal(withCountry.stories[0].regionLabel, 'Japan');

    const withoutCountry = build({ submissions: [storySub({ id: 'a', country: null })] });
    assert.equal(withoutCountry.stories[0].regionLabel, null);
  });

  test('stories come only from counted submissions', () => {
    const model = build({
      submissions: [
        storySub({ id: 'a', status: 'pending_review' }),
        storySub({ id: 'b', display_lat: 0, display_lng: 0 }),
        storySub({ id: 'c' }),
      ],
    });
    assert.equal(model.stories.length, 1);
  });
});

describe('privacy', () => {
  test('output never contains coordinates, at any privacy mode', () => {
    const model = build({
      submissions: [
        {
          id: 'a',
          display_lat: 33.1234567,
          display_lng: -96.7654321,
          privacy_mode: 'exact',
          contributor_name: 'Alice',
          story_text: 'Story',
          photo_urls: ['https://cdn.example.com/a.jpg'],
          country: 'US',
        },
        {
          id: 'b',
          display_lat: 33.1234567,
          display_lng: -96.7654321,
          privacy_mode: 'city',
          country: 'US',
        },
      ],
    });
    const serialized = JSON.stringify(model);
    assert.ok(!serialized.includes('33.1234567'), 'lat leaked');
    assert.ok(!serialized.includes('-96.7654321'), 'lng leaked');
    assert.ok(!serialized.includes('display_lat'));
    assert.ok(!serialized.includes('display_lng'));
    assert.ok(!model.fallbackHtml.includes('33.1234567'));
  });

  test('output never contains email addresses or raw location text fields', () => {
    const model = build({
      submissions: [
        {
          id: 'a',
          display_lat: 1,
          display_lng: 1,
          contributor_name: 'Alice',
          contributor_email: 'alice@example.com',
          raw_location_text: '123 Main St, McKinney TX',
          story_text: 'Story',
          photo_urls: ['https://cdn.example.com/a.jpg'],
          country: 'US',
        },
      ],
    });
    const serialized = JSON.stringify(model);
    assert.ok(!serialized.includes('alice@example.com'));
    assert.ok(!serialized.includes('123 Main St'));
    assert.ok(!serialized.includes('contributor_email'));
    assert.ok(!serialized.includes('raw_location_text'));
  });
});

describe('links', () => {
  test('map links to /okra and seedRequest is an internal path mentioning seed', () => {
    const model = build({});
    assert.equal(model.links.map, '/okra');
    assert.ok(model.links.seedRequest.startsWith('/'), 'seedRequest must be internal');
    assert.ok(!model.links.seedRequest.startsWith('//'));
    assert.match(model.links.seedRequest, /seed/i);
  });
});

describe('jsonLd', () => {
  test('every block carries a string @type and a BreadcrumbList ends at this page', () => {
    const model = build({
      stats: { by_region: [{ region: 'Texas', country: 'US', count: 5 }] },
    });
    assert.ok(Array.isArray(model.jsonLd));
    assert.ok(model.jsonLd.length >= 1);
    for (const block of model.jsonLd) {
      assert.equal(typeof block['@type'], 'string');
    }
    const breadcrumbs = model.jsonLd.filter((block) => block['@type'] === 'BreadcrumbList');
    assert.equal(breadcrumbs.length, 1);
    const items = breadcrumbs[0].itemListElement;
    const last = items[items.length - 1];
    assert.equal(last.item, `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`);
  });

  test('at most one Dataset block; when emitted it satisfies the schema rules', () => {
    const model = build({
      stats: { total_pins: 42, country_count: 7, seed_packets_sent: 130, by_region: [{ region: 'Texas', country: 'US', count: 42 }] },
      submissions: [
        { id: 'a', display_lat: 1, display_lng: 1, photo_urls: ['https://cdn.example.com/a.jpg'] },
      ],
    });
    const datasets = model.jsonLd.filter((block) => block['@type'] === 'Dataset');
    assert.ok(datasets.length <= 1, 'more than one Dataset emitted');

    if (datasets.length === 1) {
      const dataset = datasets[0];
      assert.ok(
        dataset['@context'] === 'http://schema.org' ||
          dataset['@context'] === 'https://schema.org' ||
          dataset['@context'] === 'http://schema.org/' ||
          dataset['@context'] === 'https://schema.org/',
        `@context was ${dataset['@context']}`,
      );
      assert.equal(typeof dataset.name, 'string');
      assert.ok(dataset.name.length > 0);
      assert.equal(typeof dataset.description, 'string');
      assert.ok(dataset.description.includes(asOf), 'description must contain the as-of date');
      assert.equal(dataset.url, `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`);

      // coverage = variableMeasured ?? distribution
      const coverage = dataset.variableMeasured ?? dataset.distribution;
      assert.ok(coverage !== null && coverage !== undefined, 'coverage missing');
      const entries = Array.isArray(coverage) ? coverage : null;
      if (entries) {
        assert.ok(entries.length >= 1, 'coverage array must be non-empty');
        for (const entry of entries) {
          const isString = typeof entry === 'string' && entry.length > 0;
          const isObject =
            entry &&
            typeof entry === 'object' &&
            ['name', 'contentUrl', 'url'].some(
              (key) => typeof entry[key] === 'string' && entry[key].length > 0,
            );
          assert.ok(isString || isObject, `bad coverage entry: ${JSON.stringify(entry)}`);
          if (isObject && 'value' in entry) {
            const value = entry.value;
            const valid =
              (typeof value === 'number' && Number.isFinite(value)) ||
              (typeof value === 'string' && value.length > 0);
            assert.ok(valid, `bad coverage value: ${JSON.stringify(value)}`);
          }
        }
      } else if (typeof coverage === 'string') {
        assert.ok(coverage.length > 0);
      } else {
        assert.ok(Object.keys(coverage).length >= 1, 'coverage object must be non-empty');
      }
    }
  });

  test('no Dataset is emitted when asOf or siteUrl is missing (still valid)', () => {
    const noAsOf = buildWhereOkraIsGrowing({ stats: {}, submissions: [], siteUrl });
    assert.equal(noAsOf.jsonLd.filter((b) => b['@type'] === 'Dataset').length, 0);
    assert.equal(noAsOf.jsonLd.filter((b) => b['@type'] === 'BreadcrumbList').length, 1);

    const noSite = buildWhereOkraIsGrowing({ stats: {}, submissions: [], asOf });
    assert.equal(noSite.jsonLd.filter((b) => b['@type'] === 'Dataset').length, 0);
    assert.equal(noSite.jsonLd.filter((b) => b['@type'] === 'BreadcrumbList').length, 1);
  });

  test('whereOkraJsonLdBlocks derives stable ids from @type', () => {
    const model = build({});
    const blocks = whereOkraJsonLdBlocks(model);
    assert.equal(blocks.length, model.jsonLd.length);
    for (const block of blocks) {
      assert.ok(block.id.startsWith('where-okra-'));
      assert.equal(typeof block.data, 'object');
    }
    const ids = blocks.map((block) => block.id);
    assert.equal(new Set(ids).size, ids.length, 'ids must be unique');
  });
});

describe('fallbackHtml', () => {
  test('contains headline numbers, as-of date, region rows, stories, and links', () => {
    const model = build({
      stats: {
        total_pins: 42,
        country_count: 7,
        seed_packets_sent: 130,
        by_region: [
          { region: 'Texas', country: 'US', count: 30 },
          { region: 'Ontario', country: 'CA', count: 12 },
        ],
      },
      submissions: [
        {
          id: 'a',
          display_lat: 1,
          display_lng: 1,
          contributor_name: 'Alice',
          story_text: 'My okra is tall.',
          photo_urls: ['https://cdn.example.com/a.jpg'],
          country: 'US',
        },
      ],
    });
    const html = model.fallbackHtml;
    assert.match(html, /<h1>/);
    assert.ok(html.includes('42'));
    assert.ok(html.includes('130'));
    assert.ok(html.includes(asOf));
    assert.ok(html.includes('Texas'));
    assert.ok(html.includes('Ontario'));
    assert.ok(html.includes('Alice'));
    assert.ok(html.includes('My okra is tall.'));
    assert.ok(html.includes('href="/okra"'));
    assert.ok(html.includes(model.links.seedRequest));
  });

  test('all interpolated text is HTML-escaped', () => {
    const model = build({
      stats: { by_region: [{ region: '<script>alert(1)</script>', country: 'US" onload="x', count: 1 }] },
      submissions: [
        {
          id: 'a',
          display_lat: 1,
          display_lng: 1,
          contributor_name: '<img src=x onerror=alert(1)>',
          story_text: 'A & B <b>bold</b> "quoted"',
          photo_urls: ['https://cdn.example.com/a.jpg" onerror="x'],
          country: 'US',
        },
      ],
    });
    const html = model.fallbackHtml;
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
    assert.ok(!html.includes('<b>bold</b>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('&amp;'));
    assert.ok(html.includes('&lt;b&gt;'));
  });

  test('an empty byRegion yields a table with no region rows', () => {
    const model = build({ stats: { total_pins: 5 } });
    assert.match(model.fallbackHtml, /<table>/);
    const tbody = model.fallbackHtml.match(/<tbody>([\s\S]*?)<\/tbody>/);
    assert.ok(tbody);
    assert.ok(!tbody[1].includes('<tr>'), 'no region rows expected');
  });
});

describe('snapshot module', () => {
  test('exports the model-input shape', () => {
    assert.equal(typeof whereOkraIsGrowingSnapshot.asOf, 'string');
    assert.match(whereOkraIsGrowingSnapshot.asOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof whereOkraIsGrowingSnapshot.stats, 'object');
    assert.ok(Array.isArray(whereOkraIsGrowingSnapshot.submissions));
  });

  test('the snapshot builds a valid model', () => {
    const model = buildWhereOkraIsGrowing({
      stats: whereOkraIsGrowingSnapshot.stats,
      submissions: whereOkraIsGrowingSnapshot.submissions,
      asOf: whereOkraIsGrowingSnapshot.asOf,
      siteUrl,
    });
    assert.equal(model.path, WHERE_OKRA_IS_GROWING_PATH);
    assert.ok(model.fallbackHtml.length > 0);
    assert.ok(model.jsonLd.some((block) => block['@type'] === 'BreadcrumbList'));
    assert.ok(model.jsonLd.filter((block) => block['@type'] === 'Dataset').length <= 1);
  });
});

describe('seo-data registration', () => {
  test('the route is registered for prerender with the model fallback and JSON-LD', async () => {
    const { seoRoutes, prerenderRoutes } = await import('./seo-data.mjs');
    const route = seoRoutes.find((candidate) => candidate.path === WHERE_OKRA_IS_GROWING_PATH);
    assert.ok(route, 'route missing from seoRoutes');
    assert.ok(prerenderRoutes.includes(route), 'route must be prerendered');
    assert.equal(route.prerender, true);
    assert.equal(typeof route.bodyFallback, 'string');
    assert.ok(route.bodyFallback.includes('<h1>'), 'bodyFallback must be the model fallbackHtml');
    assert.ok(Array.isArray(route.extraJsonLd));
    assert.ok(route.extraJsonLd.length >= 1);
    assert.ok(
      route.extraJsonLd.some((block) => block.data?.['@type'] === 'BreadcrumbList'),
      'BreadcrumbList must be in extraJsonLd',
    );
    assert.ok(route.extraJsonLd.filter((block) => block.data?.['@type'] === 'Dataset').length <= 1);
    for (const block of route.extraJsonLd) {
      assert.ok(block.id.startsWith('where-okra-'));
    }
  });
});
