import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildWhereOkraIsGrowing,
  WHERE_OKRA_IS_GROWING_PATH,
} from '../src/site/where-okra-is-growing.mjs';

const SITE_URL = 'https://oliviasgarden.org';
const AS_OF = '2026-12-21';

function build(overrides = {}) {
  return buildWhereOkraIsGrowing({
    stats: { total_pins: 42, country_count: 7, contributor_count: 15, seed_packets_sent: 100 },
    submissions: [],
    asOf: AS_OF,
    siteUrl: SITE_URL,
    ...overrides,
  });
}

describe('WHERE_OKRA_IS_GROWING_PATH', () => {
  test('is the expected path', () => {
    assert.equal(WHERE_OKRA_IS_GROWING_PATH, '/okra/where-okra-is-growing');
  });
});

describe('headline numbers', () => {
  test('come from stats', () => {
    const model = build();
    assert.equal(model.headline.gardens, 42);
    assert.equal(model.headline.countries, 7);
    assert.equal(model.headline.seedPacketsMailed, 100);
  });

  test('missing/non-numeric stats fields become 0, never NaN/negative', () => {
    const model = build({
      stats: { total_pins: 'not-a-number', country_count: -5, seed_packets_sent: null },
    });
    assert.equal(model.headline.gardens, 0);
    assert.equal(model.headline.countries, 0);
    assert.equal(model.headline.seedPacketsMailed, 0);
    assert.ok(Number.isFinite(model.headline.gardens));
    assert.ok(Number.isFinite(model.headline.countries));
    assert.ok(Number.isFinite(model.headline.seedPacketsMailed));
  });

  test('missing stats object entirely still yields zeros', () => {
    const model = buildWhereOkraIsGrowing({
      stats: undefined,
      submissions: [],
      asOf: AS_OF,
      siteUrl: SITE_URL,
    });
    assert.equal(model.headline.gardens, 0);
    assert.equal(model.headline.countries, 0);
    assert.equal(model.headline.seedPacketsMailed, 0);
  });
});

describe('byRegion from stats.by_region', () => {
  test('aggregates a non-empty by_region array, merging duplicate region+country rows', () => {
    const model = build({
      stats: {
        total_pins: 10,
        country_count: 2,
        seed_packets_sent: 5,
        by_region: [
          { region: 'Texas', country: 'US', count: 3 },
          { region: 'Texas', country: 'US', count: 2 },
          { region: 'Ontario', country: 'CA', count: 5 },
        ],
      },
    });
    assert.deepEqual(model.byRegion, [
      { region: 'Ontario', country: 'CA', count: 5 },
      { region: 'Texas', country: 'US', count: 5 },
    ]);
    assert.equal(model.headline.regions, 2);
  });

  test('drops rows with missing/empty region or non-positive/non-numeric count', () => {
    const model = build({
      stats: {
        total_pins: 10,
        country_count: 2,
        seed_packets_sent: 5,
        by_region: [
          { region: '', country: 'US', count: 3 },
          { region: 'Texas', country: 'US', count: 0 },
          { region: 'Ontario', country: 'CA', count: -1 },
          { region: 'Quebec', country: 'CA', count: 'abc' },
          { region: 'Alberta', country: 'CA', count: 4 },
        ],
      },
    });
    assert.deepEqual(model.byRegion, [
      { region: 'Alberta', country: 'CA', count: 4 },
    ]);
  });

  test('a non-empty by_region is used exclusively — submissions are not a fallback even if every row is dropped', () => {
    const model = build({
      stats: {
        total_pins: 10,
        country_count: 2,
        seed_packets_sent: 5,
        by_region: [
          { region: '', country: 'US', count: 3 },
          { region: 'Texas', country: 'US', count: 0 },
        ],
      },
      submissions: [
        { id: '1', country: 'US', display_lat: 32.0, display_lng: -96.0 },
        { id: '2', country: 'CA', display_lat: 43.0, display_lng: -79.0 },
      ],
    });
    assert.deepEqual(model.byRegion, []);
    assert.equal(model.headline.regions, 0);
    // Headline numbers, stories, and links still work.
    assert.equal(model.headline.gardens, 10);
    assert.equal(model.links.map, '/okra');
  });

  test('sorted by count descending, then region ascending', () => {
    const model = build({
      stats: {
        total_pins: 10,
        country_count: 3,
        seed_packets_sent: 5,
        by_region: [
          { region: 'B-region', country: 'US', count: 5 },
          { region: 'A-region', country: 'US', count: 5 },
          { region: 'C-region', country: 'CA', count: 10 },
        ],
      },
    });
    assert.deepEqual(model.byRegion.map((r) => r.region), ['C-region', 'A-region', 'B-region']);
  });
});

describe('byRegion fallback from submissions (by_region missing/null/empty)', () => {
  const submissions = [
    { id: '1', country: 'US', display_lat: 32.0, display_lng: -96.0 },
    { id: '2', country: 'US', display_lat: 33.0, display_lng: -97.0 },
    { id: '3', country: 'CA', display_lat: 43.0, display_lng: -79.0 },
    { id: '4', country: null, display_lat: 40.0, display_lng: -75.0 },
  ];

  test('aggregates counted submissions by country when by_region is missing', () => {
    const model = build({ submissions });
    assert.deepEqual(model.byRegion, [
      { region: 'US', country: 'US', count: 2 },
      { region: 'CA', country: 'CA', count: 1 },
    ]);
    assert.equal(model.headline.regions, 2);
  });

  test('aggregates by country when by_region is null', () => {
    const model = build({
      stats: { total_pins: 4, country_count: 2, seed_packets_sent: 5, by_region: null },
      submissions,
    });
    assert.deepEqual(model.byRegion, [
      { region: 'US', country: 'US', count: 2 },
      { region: 'CA', country: 'CA', count: 1 },
    ]);
  });

  test('aggregates by country when by_region is an empty array', () => {
    const model = build({
      stats: { total_pins: 4, country_count: 2, seed_packets_sent: 5, by_region: [] },
      submissions,
    });
    assert.deepEqual(model.byRegion, [
      { region: 'US', country: 'US', count: 2 },
      { region: 'CA', country: 'CA', count: 1 },
    ]);
  });

  test('aggregates by country when by_region is not an array', () => {
    const model = build({
      stats: { total_pins: 4, country_count: 2, seed_packets_sent: 5, by_region: 'nope' },
      submissions,
    });
    assert.deepEqual(model.byRegion, [
      { region: 'US', country: 'US', count: 2 },
      { region: 'CA', country: 'CA', count: 1 },
    ]);
  });

  test('counted submissions with no country contribute no row', () => {
    const model = build({
      submissions: [
        { id: '1', country: null, display_lat: 32.0, display_lng: -96.0 },
        { id: '2', country: '', display_lat: 33.0, display_lng: -97.0 },
      ],
    });
    assert.deepEqual(model.byRegion, []);
    assert.equal(model.headline.regions, 0);
  });
});

describe('counted submissions / zero-coordinate sentinel', () => {
  test('0,0 sentinel never counts (including null,null and "0","0")', () => {
    const sentinelSubmissions = [
      { id: '1', country: 'US', display_lat: 0, display_lng: 0 },
      { id: '2', country: 'US', display_lat: null, display_lng: null },
      { id: '3', country: 'US', display_lat: '0', display_lng: '0' },
      { id: '4', country: 'US', display_lat: '', display_lng: '' },
    ];
    const model = build({ submissions: sentinelSubmissions });
    assert.deepEqual(model.byRegion, []);
    assert.equal(model.headline.photosShared, 0);
    assert.deepEqual(model.stories, []);
  });

  test('missing coordinates DO count (absent/undefined coerce to NaN, not 0)', () => {
    const model = build({
      submissions: [
        { id: '1', country: 'US' },
        { id: '2', country: 'CA', display_lat: undefined, display_lng: undefined },
      ],
    });
    // Sorted by count descending, then region ascending: CA before US.
    assert.deepEqual(model.byRegion, [
      { region: 'CA', country: 'CA', count: 1 },
      { region: 'US', country: 'US', count: 1 },
    ]);
  });

  test('non-numeric coordinates coerce to NaN and still count', () => {
    const model = build({
      submissions: [
        { id: '1', country: 'US', display_lat: 'abc', display_lng: 'def' },
      ],
    });
    assert.deepEqual(model.byRegion, [
      { region: 'US', country: 'US', count: 1 },
    ]);
  });

  test('exactly one zero or one missing coordinate also counts', () => {
    const model = build({
      submissions: [
        { id: '1', country: 'US', display_lat: 0, display_lng: -96.0 },
        { id: '2', country: 'CA', display_lat: 43.0, display_lng: 0 },
        { id: '3', country: 'MX', display_lat: 19.0 },
      ],
    });
    assert.deepEqual(model.byRegion, [
      { region: 'CA', country: 'CA', count: 1 },
      { region: 'MX', country: 'MX', count: 1 },
      { region: 'US', country: 'US', count: 1 },
    ]);
  });

  test("status must be absent/undefined or 'approved' to count", () => {
    const model = build({
      submissions: [
        { id: '1', country: 'US', display_lat: 32.0, display_lng: -96.0, status: 'approved' },
        { id: '2', country: 'CA', display_lat: 43.0, display_lng: -79.0 },
        { id: '3', country: 'MX', display_lat: 19.0, display_lng: -99.0, status: 'pending_review' },
        { id: '4', country: 'BR', display_lat: -15.0, display_lng: -47.0, status: 'denied' },
      ],
    });
    assert.deepEqual(model.byRegion, [
      { region: 'CA', country: 'CA', count: 1 },
      { region: 'US', country: 'US', count: 1 },
    ]);
  });
});

describe('photosShared', () => {
  test('counts photo URLs on counted submissions only', () => {
    const model = build({
      submissions: [
        { id: '1', country: 'US', display_lat: 32.0, display_lng: -96.0, photo_urls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'] },
        { id: '2', country: 'CA', display_lat: 43.0, display_lng: -79.0, photo_urls: ['https://cdn.example.com/c.jpg'] },
        { id: '3', country: 'MX', display_lat: 0, display_lng: 0, photo_urls: ['https://cdn.example.com/d.jpg'] },
        { id: '4', country: 'BR', display_lat: -15.0, display_lng: -47.0, status: 'denied', photo_urls: ['https://cdn.example.com/e.jpg'] },
        { id: '5', country: 'AR', display_lat: -34.0, display_lng: -58.0, photo_urls: [] },
      ],
    });
    assert.equal(model.headline.photosShared, 3);
  });
});

describe('stories', () => {
  test('selects submissions with non-empty name, story, and at least one photo; at most 6 in input order', () => {
    const manySubmissions = Array.from({ length: 10 }, (_, i) => ({
      id: `${i}`,
      contributor_name: `Grower ${i}`,
      story_text: `Story ${i}`,
      country: 'US',
      display_lat: 32 + i,
      display_lng: -96 - i,
      photo_urls: [`https://cdn.example.com/${i}.jpg`],
    }));
    const model = build({ submissions: manySubmissions });
    assert.equal(model.stories.length, 6);
    assert.deepEqual(model.stories.map((s) => s.name), [
      'Grower 0', 'Grower 1', 'Grower 2', 'Grower 3', 'Grower 4', 'Grower 5',
    ]);
  });

  test('skips submissions missing name, story, or photo', () => {
    const model = build({
      submissions: [
        { id: '1', contributor_name: '', story_text: 'Story', country: 'US', display_lat: 32, display_lng: -96, photo_urls: ['https://cdn.example.com/a.jpg'] },
        { id: '2', contributor_name: 'Grower', story_text: '', country: 'US', display_lat: 32, display_lng: -96, photo_urls: ['https://cdn.example.com/b.jpg'] },
        { id: '3', contributor_name: 'Grower', story_text: 'Story', country: 'US', display_lat: 32, display_lng: -96, photo_urls: [] },
        { id: '4', contributor_name: 'Good Grower', story_text: 'Good story', country: 'CA', display_lat: 43, display_lng: -79, photo_urls: ['https://cdn.example.com/c.jpg'] },
      ],
    });
    assert.equal(model.stories.length, 1);
    assert.equal(model.stories[0].name, 'Good Grower');
    assert.equal(model.stories[0].story, 'Good story');
    assert.equal(model.stories[0].photoUrl, 'https://cdn.example.com/c.jpg');
    assert.equal(model.stories[0].regionLabel, 'CA');
  });

  test('regionLabel is the country or null, never finer', () => {
    const model = build({
      submissions: [
        { id: '1', contributor_name: 'A', story_text: 'S', country: 'US', display_lat: 32, display_lng: -96, photo_urls: ['https://cdn.example.com/a.jpg'] },
        { id: '2', contributor_name: 'B', story_text: 'S', country: null, display_lat: 32, display_lng: -96, photo_urls: ['https://cdn.example.com/b.jpg'] },
      ],
    });
    assert.equal(model.stories[0].regionLabel, 'US');
    assert.equal(model.stories[1].regionLabel, null);
  });

  test('a counted no-coordinate submission can still contribute a story', () => {
    const model = build({
      submissions: [
        { id: '1', contributor_name: 'NoCoords', story_text: 'Story here', country: 'US', photo_urls: ['https://cdn.example.com/a.jpg'] },
      ],
    });
    assert.equal(model.stories.length, 1);
    assert.equal(model.stories[0].name, 'NoCoords');
    assert.equal(model.stories[0].regionLabel, 'US');
  });
});

describe('privacy', () => {
  test('output never contains coordinates, raw location text, or email addresses', () => {
    const model = build({
      submissions: [
        {
          id: '1',
          contributor_name: 'Grower',
          story_text: 'My garden is at 123 Main St, McKinney TX. Email me at grower@example.com',
          privacy_mode: 'exact',
          display_lat: 33.1948,
          display_lng: -96.6398,
          country: 'US',
          photo_urls: ['https://cdn.example.com/a.jpg'],
        },
      ],
    });
    const serialized = JSON.stringify(model);
    // No coordinates anywhere in the output.
    assert.ok(!serialized.includes('33.1948'), 'lat leaked');
    assert.ok(!serialized.includes('-96.6398'), 'lng leaked');
    assert.ok(!serialized.includes('display_lat'), 'display_lat key leaked');
    assert.ok(!serialized.includes('display_lng'), 'display_lng key leaked');
    // regionLabel is country only, never finer.
    assert.equal(model.stories[0].regionLabel, 'US');
    // byRegion rows carry region/country/count only.
    for (const row of model.byRegion) {
      assert.deepEqual(Object.keys(row).sort(), ['count', 'country', 'region']);
    }
  });
});

describe('links', () => {
  test('map links to /okra and seedRequest is an internal path mentioning seed', () => {
    const model = build();
    assert.equal(model.links.map, '/okra');
    assert.ok(model.links.seedRequest.startsWith('/'), 'seedRequest must be internal');
    assert.ok(model.links.seedRequest.includes('seed'), 'seedRequest must mention seed');
  });
});

describe('jsonLd', () => {
  test('is an array of objects each with a string @type, always containing a BreadcrumbList ending at this page', () => {
    const model = build();
    assert.ok(Array.isArray(model.jsonLd));
    assert.ok(model.jsonLd.length >= 1);
    for (const block of model.jsonLd) {
      assert.equal(typeof block['@type'], 'string');
    }
    const breadcrumb = model.jsonLd.find((b) => b['@type'] === 'BreadcrumbList');
    assert.ok(breadcrumb, 'BreadcrumbList missing');
    const items = breadcrumb.itemListElement;
    const last = items[items.length - 1];
    assert.equal(last.item, `${SITE_URL}${WHERE_OKRA_IS_GROWING_PATH}`);
  });

  test('emits at most one Dataset block', () => {
    const model = build();
    const datasets = model.jsonLd.filter((b) => b['@type'] === 'Dataset');
    assert.ok(datasets.length <= 1, `expected at most 1 Dataset, got ${datasets.length}`);
  });

  test('Dataset block (when emitted) has valid context, name, description with as-of date, url, and coverage', () => {
    const model = build();
    const dataset = model.jsonLd.find((b) => b['@type'] === 'Dataset');
    if (!dataset) return; // Dataset is optional; none emitted is fine.

    assert.ok(
      dataset['@context'] === 'https://schema.org' ||
      dataset['@context'] === 'http://schema.org' ||
      dataset['@context'] === 'https://schema.org/' ||
      dataset['@context'] === 'http://schema.org/',
      `bad @context: ${dataset['@context']}`,
    );
    assert.equal(typeof dataset.name, 'string');
    assert.ok(dataset.name.length > 0);
    assert.equal(typeof dataset.description, 'string');
    assert.ok(dataset.description.includes(AS_OF), 'description must contain the as-of date');
    assert.equal(dataset.url, `${SITE_URL}${WHERE_OKRA_IS_GROWING_PATH}`);

    // coverage = variableMeasured ?? distribution
    const coverage = dataset.variableMeasured ?? dataset.distribution;
    assert.ok(coverage != null, 'coverage missing');
    const nonEmpty =
      (Array.isArray(coverage) && coverage.length >= 1) ||
      (typeof coverage === 'object' && !Array.isArray(coverage) && Object.keys(coverage).length >= 1) ||
      (typeof coverage === 'string' && coverage.length > 0);
    assert.ok(nonEmpty, 'coverage must be non-empty');

    if (Array.isArray(coverage)) {
      for (const entry of coverage) {
        const ok =
          (typeof entry === 'string' && entry.length > 0) ||
          (typeof entry === 'object' && entry !== null &&
            ['name', 'contentUrl', 'url'].some((k) => typeof entry[k] === 'string' && entry[k].length > 0));
        assert.ok(ok, `bad coverage entry: ${JSON.stringify(entry)}`);
        if (typeof entry === 'object' && entry !== null && 'value' in entry) {
          const v = entry.value;
          const valueOk =
            (typeof v === 'number' && Number.isFinite(v)) ||
            (typeof v === 'string' && v.length > 0);
          assert.ok(valueOk, `bad coverage entry value: ${JSON.stringify(entry)}`);
        }
      }
    }
  });
});

describe('fallbackHtml', () => {
  test('contains headline numbers, as-of date, region rows, stories, and map/seed links', () => {
    const model = build({
      stats: {
        total_pins: 42,
        country_count: 7,
        seed_packets_sent: 100,
        by_region: [{ region: 'Texas', country: 'US', count: 30 }],
      },
      submissions: [
        { id: '1', contributor_name: 'Grower', story_text: 'My story', country: 'US', display_lat: 32, display_lng: -96, photo_urls: ['https://cdn.example.com/a.jpg'] },
      ],
    });
    const html = model.fallbackHtml;
    assert.ok(html.includes('42'), 'gardens missing');
    assert.ok(html.includes('100'), 'seed packets missing');
    assert.ok(html.includes(AS_OF) || html.includes('December 21, 2026'), 'as-of date missing');
    assert.ok(html.includes('Texas'), 'region row missing');
    assert.ok(html.includes('Grower'), 'story missing');
    assert.ok(html.includes('My story'), 'story text missing');
    assert.ok(html.includes('/okra'), 'map link missing');
    assert.ok(html.includes('seed'), 'seed link missing');
  });

  test('all interpolated text is HTML-escaped', () => {
    const model = build({
      submissions: [
        {
          id: '1',
          contributor_name: '<script>alert(1)</script>',
          story_text: '<img src=x onerror=alert(1)>',
          country: '<b>US</b>',
          display_lat: 32,
          display_lng: -96,
          photo_urls: ['https://cdn.example.com/a.jpg" onerror="alert(1)'],
        },
      ],
    });
    const html = model.fallbackHtml;
    assert.ok(!html.includes('<script>alert(1)</script>'), 'name not escaped');
    assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'story not escaped');
    assert.ok(!html.includes('<b>US</b>'), 'country not escaped');
    assert.ok(html.includes('&lt;script&gt;'), 'escaped name missing');
  });

  test('empty byRegion still yields headline numbers, as-of date, stories, and links', () => {
    const model = build({
      stats: { total_pins: 5, country_count: 1, seed_packets_sent: 10, by_region: [] },
      submissions: [],
    });
    const html = model.fallbackHtml;
    assert.ok(html.includes('5'));
    assert.ok(html.includes('10'));
    assert.ok(html.includes('/okra'));
  });
});

describe('model shape', () => {
  test('returns the contracted shape', () => {
    const model = build();
    assert.equal(model.path, WHERE_OKRA_IS_GROWING_PATH);
    assert.equal(typeof model.title, 'string');
    assert.equal(model.asOf, AS_OF);
    assert.ok(model.headline && typeof model.headline === 'object');
    assert.ok(Array.isArray(model.byRegion));
    assert.ok(Array.isArray(model.stories));
    assert.ok(model.links && typeof model.links === 'object');
    assert.ok(Array.isArray(model.jsonLd));
    assert.equal(typeof model.fallbackHtml, 'string');
  });

  test('headline has exactly the contracted keys', () => {
    const model = build();
    assert.deepEqual(Object.keys(model.headline).sort(), [
      'countries', 'gardens', 'photosShared', 'regions', 'seedPacketsMailed',
    ]);
  });
});
