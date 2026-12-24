// Tests for the "Where okra is growing" page model (#425).
// Run with: node --test "scripts/**/*.test.mjs" (from apps/web).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildWhereOkraIsGrowing,
  WHERE_OKRA_IS_GROWING_PATH,
  whereOkraIsGrowingJsonLdId,
} from '../src/site/where-okra-is-growing.mjs';

const SITE_URL = 'https://oliviasgarden.org';
const AS_OF = '2026-12-24';

function build(overrides = {}) {
  return buildWhereOkraIsGrowing({
    stats: { total_pins: 42, country_count: 7, contributor_count: 15, seed_packets_sent: 120 },
    submissions: [],
    asOf: AS_OF,
    siteUrl: SITE_URL,
    ...overrides,
  });
}

function submission(overrides = {}) {
  return {
    id: 'pin-1',
    contributor_name: 'Alice',
    story_text: 'My okra is thriving.',
    privacy_mode: 'city',
    display_lat: 33.1,
    display_lng: -96.6,
    country: 'United States',
    photo_urls: ['https://cdn.example.com/photo.jpg'],
    ...overrides,
  };
}

test('exports the page path', () => {
  assert.equal(WHERE_OKRA_IS_GROWING_PATH, '/okra/where-okra-is-growing');
});

test('headline numbers come from stats', () => {
  const model = build();
  assert.equal(model.path, '/okra/where-okra-is-growing');
  assert.equal(model.asOf, AS_OF);
  assert.equal(model.headline.gardens, 42);
  assert.equal(model.headline.countries, 7);
  assert.equal(model.headline.seedPacketsMailed, 120);
  assert.equal(model.headline.photosShared, 0);
  assert.equal(model.headline.regions, 0);
});

test('missing or non-numeric stats never produce NaN or negative headline numbers', () => {
  for (const stats of [
    undefined,
    null,
    {},
    { total_pins: 'abc', country_count: null, seed_packets_sent: undefined },
    { total_pins: -5, country_count: -1, seed_packets_sent: Number.NaN },
    { total_pins: Number.POSITIVE_INFINITY },
  ]) {
    const model = build({ stats });
    for (const value of Object.values(model.headline)) {
      assert.equal(typeof value, 'number');
      assert.ok(Number.isFinite(value), `expected finite, got ${value}`);
      assert.ok(value >= 0, `expected non-negative, got ${value}`);
    }
  }
});

test('non-empty by_region is aggregated exclusively, merging duplicates and dropping bad rows', () => {
  const model = build({
    stats: {
      total_pins: 10,
      country_count: 2,
      seed_packets_sent: 5,
      by_region: [
        { region: 'Texas', country: 'United States', count: 3 },
        { region: 'Texas', country: 'United States', count: 4 },
        { region: 'Japan', country: 'Japan', count: 2 },
        { region: '', country: 'Nowhere', count: 9 }, // dropped: empty region
        { region: 'Ghost', country: 'Nowhere', count: 0 }, // dropped: non-positive
        { region: 'Ghost', country: 'Nowhere', count: -2 }, // dropped: negative
        { region: 'Ghost', country: 'Nowhere', count: 'abc' }, // dropped: non-numeric
        { country: 'NoRegion', count: 5 }, // dropped: missing region
        null, // dropped: not an object
      ],
    },
    // Submissions must NOT be aggregated when by_region is a non-empty array.
    submissions: [submission({ country: 'Brazil' })],
  });

  assert.deepEqual(model.byRegion, [
    { region: 'Texas', country: 'United States', count: 7 },
    { region: 'Japan', country: 'Japan', count: 2 },
  ]);
  assert.equal(model.headline.regions, 2);
});

test('a non-empty by_region whose rows are all dropped yields an empty byRegion, not a submission fallback', () => {
  const model = build({
    stats: {
      total_pins: 3,
      by_region: [{ region: '', country: 'X', count: 1 }],
    },
    submissions: [submission({ country: 'Brazil' })],
  });

  assert.deepEqual(model.byRegion, []);
  assert.equal(model.headline.regions, 0);
  // Headline numbers, as-of date, stories, and links still exist.
  assert.equal(model.headline.gardens, 3);
  assert.equal(model.asOf, AS_OF);
  assert.equal(model.links.map, '/okra');
});

test('missing, null, non-array, or empty by_region falls back to counted submissions by country', () => {
  const submissions = [
    submission({ id: 'a', country: 'United States' }),
    submission({ id: 'b', country: 'United States' }),
    submission({ id: 'c', country: 'Japan' }),
    submission({ id: 'd', country: null }), // no country: no row
    submission({ id: 'e', country: undefined }), // no country: no row
  ];

  for (const byRegion of [undefined, null, 'not-an-array', 42, []]) {
    const model = build({
      stats: { total_pins: 5, by_region: byRegion },
      submissions,
    });
    assert.deepEqual(
      model.byRegion,
      [
        { region: 'United States', country: 'United States', count: 2 },
        { region: 'Japan', country: 'Japan', count: 1 },
      ],
      `by_region=${JSON.stringify(byRegion)}`,
    );
    assert.equal(model.headline.regions, 2);
  }
});

test('byRegion is sorted by count descending, then region ascending', () => {
  const model = build({
    stats: {
      by_region: [
        { region: 'Japan', country: 'Japan', count: 2 },
        { region: 'Texas', country: 'United States', count: 5 },
        { region: 'Alberta', country: 'Canada', count: 5 },
        { region: 'Brazil', country: 'Brazil', count: 1 },
      ],
    },
  });

  assert.deepEqual(
    model.byRegion.map((row) => row.region),
    ['Alberta', 'Texas', 'Japan', 'Brazil'],
  );
});

test('counted submissions: status must be absent or approved', () => {
  const base = { country: 'Japan' };
  const counted = (status) =>
    build({ stats: {}, submissions: [submission({ ...base, status })] }).headline.photosShared;

  assert.equal(counted(undefined), 1);
  assert.equal(counted('approved'), 1);
  assert.equal(counted('pending_review'), 0);
  assert.equal(counted('denied'), 0);
  assert.equal(counted(null), 0);
});

test('counted submissions: the zero-coordinate sentinel never counts, missing coordinates do', () => {
  const photosFor = (lat, lng) =>
    build({
      stats: {},
      submissions: [submission({ display_lat: lat, display_lng: lng })],
    }).headline.photosShared;

  // Sentinels (both coerce to 0): never counted.
  assert.equal(photosFor(0, 0), 0);
  assert.equal(photosFor(null, null), 0);
  assert.equal(photosFor('0', '0'), 0);
  assert.equal(photosFor('', ''), 0);

  // Missing or non-numeric coordinates coerce to NaN: still counted.
  assert.equal(photosFor(undefined, undefined), 1);
  assert.equal(photosFor('abc', 'abc'), 1);

  // Exactly one zero or one missing coordinate: counted.
  assert.equal(photosFor(0, 33.1), 1);
  assert.equal(photosFor(undefined, -96.6), 1);
});

test('photosShared counts photo URLs on counted submissions only', () => {
  const model = build({
    stats: {},
    submissions: [
      submission({ id: 'a', photo_urls: ['https://x/1.jpg', 'https://x/2.jpg'] }),
      submission({ id: 'b', photo_urls: [] }),
      submission({ id: 'c', photo_urls: undefined }), // no photo_urls
      submission({ id: 'd', photo_urls: 'not-an-array' }),
      submission({ id: 'e', status: 'denied', photo_urls: ['https://x/3.jpg'] }),
      submission({ id: 'f', display_lat: 0, display_lng: 0, photo_urls: ['https://x/4.jpg'] }),
    ],
  });

  assert.equal(model.headline.photosShared, 2);
});

test('stories require name, story, and a photo; at most 6, in input order', () => {
  const submissions = [
    submission({ id: 'no-name', contributor_name: '' }),
    submission({ id: 'no-story', story_text: '' }),
    submission({ id: 'no-photo', photo_urls: [] }),
    submission({ id: 'denied', status: 'denied' }),
    submission({ id: 'sentinel', display_lat: 0, display_lng: 0 }),
    ...Array.from({ length: 8 }, (_, index) =>
      submission({
        id: `ok-${index}`,
        contributor_name: `Grower ${index}`,
        story_text: `Story ${index}`,
        photo_urls: [`https://x/${index}.jpg`],
        country: index % 2 === 0 ? 'United States' : null,
      }),
    ),
  ];

  const model = build({ stats: {}, submissions });

  assert.equal(model.stories.length, 6);
  assert.deepEqual(
    model.stories.map((story) => story.name),
    ['Grower 0', 'Grower 1', 'Grower 2', 'Grower 3', 'Grower 4', 'Grower 5'],
  );
  assert.equal(model.stories[0].story, 'Story 0');
  assert.equal(model.stories[0].photoUrl, 'https://x/0.jpg');
  assert.equal(model.stories[0].regionLabel, 'United States');
  assert.equal(model.stories[1].regionLabel, null);
});

test('output never contains coordinates, raw location text, or email addresses', () => {
  const model = build({
    stats: { total_pins: 1, by_region: [{ region: 'Texas', country: 'United States', count: 1 }] },
    submissions: [
      submission({
        contributor_name: 'Alice',
        story_text: 'Grower story',
        display_lat: 33.1234,
        display_lng: -96.5678,
        country: 'United States',
        photo_urls: ['https://cdn.example.com/photo.jpg'],
        contributor_email: 'alice@example.com',
        raw_location_text: '123 Main St, McKinney, TX',
      }),
    ],
  });

  const serialized = JSON.stringify(model);
  assert.ok(!serialized.includes('33.1234'), 'latitude leaked');
  assert.ok(!serialized.includes('-96.5678'), 'longitude leaked');
  assert.ok(!serialized.includes('alice@example.com'), 'email leaked');
  assert.ok(!serialized.includes('123 Main St'), 'raw location leaked');
  assert.ok(!('display_lat' in model), 'display_lat leaked');
  assert.ok(!('display_lng' in model), 'display_lng leaked');
});

test('links point at the map and an internal seed path', () => {
  const model = build();
  assert.equal(model.links.map, '/okra');
  assert.ok(model.links.seedRequest.startsWith('/'));
  assert.ok(!model.links.seedRequest.startsWith('//'));
  assert.ok(model.links.seedRequest.includes('seed'));
});

test('jsonLd carries string @type values, a BreadcrumbList ending at this page, and at most one Dataset', () => {
  const model = build({
    stats: { total_pins: 42, by_region: [{ region: 'Texas', country: 'United States', count: 42 }] },
  });

  assert.ok(Array.isArray(model.jsonLd));
  assert.ok(model.jsonLd.length >= 1);
  for (const block of model.jsonLd) {
    assert.equal(typeof block['@type'], 'string');
  }

  const breadcrumbs = model.jsonLd.filter((block) => block['@type'] === 'BreadcrumbList');
  assert.equal(breadcrumbs.length, 1);
  const items = breadcrumbs[0].itemListElement;
  assert.equal(items[items.length - 1].item, `${SITE_URL}${WHERE_OKRA_IS_GROWING_PATH}`);

  const datasets = model.jsonLd.filter((block) => block['@type'] === 'Dataset');
  assert.ok(datasets.length <= 1, 'more than one Dataset block');
});

test('an emitted Dataset satisfies the schema.org validation rules', () => {
  const model = build({
    stats: { total_pins: 42, country_count: 7, seed_packets_sent: 120, by_region: [{ region: 'Texas', country: 'United States', count: 42 }] },
    submissions: [submission()],
  });

  const datasets = model.jsonLd.filter((block) => block['@type'] === 'Dataset');
  if (datasets.length === 0) {
    return; // Dataset is optional; emitting none passes.
  }
  const dataset = datasets[0];

  assert.ok(
    ['http://schema.org', 'http://schema.org/', 'https://schema.org', 'https://schema.org/'].includes(dataset['@context']),
    `@context was ${dataset['@context']}`,
  );
  assert.equal(typeof dataset.name, 'string');
  assert.ok(dataset.name.length > 0);
  assert.equal(typeof dataset.description, 'string');
  assert.ok(dataset.description.includes(AS_OF), 'description must contain the exact as-of date');
  assert.equal(dataset.url, `${SITE_URL}${WHERE_OKRA_IS_GROWING_PATH}`);

  // coverage = variableMeasured ?? distribution
  const coverage = dataset.variableMeasured ?? dataset.distribution;
  assert.ok(coverage !== null && coverage !== undefined, 'coverage missing');
  const entries = Array.isArray(coverage)
    ? coverage
    : typeof coverage === 'string'
      ? [coverage]
      : Object.values(coverage);
  assert.ok(entries.length >= 1, 'coverage must be non-empty');
  for (const entry of entries) {
    if (typeof entry === 'string') {
      assert.ok(entry.length > 0);
      continue;
    }
    assert.ok(entry && typeof entry === 'object');
    const hasName = typeof entry.name === 'string' && entry.name.length > 0;
    const hasContentUrl = typeof entry.contentUrl === 'string' && entry.contentUrl.length > 0;
    const hasUrl = typeof entry.url === 'string' && entry.url.length > 0;
    assert.ok(hasName || hasContentUrl || hasUrl, 'entry needs name, contentUrl, or url');
    if ('value' in entry) {
      const value = entry.value;
      const valid =
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.length > 0);
      assert.ok(valid, `invalid value ${JSON.stringify(value)}`);
    }
  }
});

test('fallbackHtml contains headline numbers, as-of date, region rows, stories, and links, escaped', () => {
  const model = build({
    stats: {
      total_pins: 42,
      country_count: 7,
      seed_packets_sent: 120,
      by_region: [{ region: 'Texas <b>', country: 'United States', count: 42 }],
    },
    submissions: [
      submission({
        contributor_name: 'Alice & Bob',
        story_text: 'My <script> okra',
        photo_urls: ['https://cdn.example.com/photo.jpg?a=1&b=2'],
        country: 'United States',
      }),
    ],
  });

  const html = model.fallbackHtml;
  assert.ok(html.includes('42'), 'headline gardens missing');
  assert.ok(html.includes('120'), 'seed packets missing');
  assert.ok(html.includes(AS_OF), 'as-of date missing');
  assert.ok(html.includes('Texas &lt;b&gt;'), 'region row missing or unescaped');
  assert.ok(html.includes('Alice &amp; Bob'), 'story name missing or unescaped');
  assert.ok(html.includes('My &lt;script&gt; okra'), 'story text missing or unescaped');
  assert.ok(html.includes('href="/okra"'), 'map link missing');
  assert.ok(html.includes('request-seeds'), 'seed link missing');
  assert.ok(!html.includes('<script>'), 'unescaped script tag');
});

test('an empty byRegion still yields headline numbers, as-of date, stories, and links', () => {
  const model = build({
    stats: { total_pins: 3, country_count: 1, seed_packets_sent: 9, by_region: [] },
    submissions: [submission({ country: null })],
  });

  assert.deepEqual(model.byRegion, []);
  assert.equal(model.headline.gardens, 3);
  assert.equal(model.asOf, AS_OF);
  assert.equal(model.stories.length, 1);
  assert.ok(model.fallbackHtml.includes('3'));
  assert.ok(model.fallbackHtml.includes('<table>'));
});

test('the model is pure and synchronous: same input, same output', () => {
  const input = {
    stats: { total_pins: 5, by_region: [{ region: 'Texas', country: 'United States', count: 5 }] },
    submissions: [submission()],
    asOf: AS_OF,
    siteUrl: SITE_URL,
  };
  assert.deepEqual(buildWhereOkraIsGrowing(input), buildWhereOkraIsGrowing(input));
});

test('whereOkraIsGrowingJsonLdId derives stable ids from the block @type', () => {
  assert.equal(
    whereOkraIsGrowingJsonLdId({ '@type': 'BreadcrumbList' }, 0),
    'where-okra-is-growing-breadcrumblist',
  );
  assert.equal(
    whereOkraIsGrowingJsonLdId({ '@type': 'Dataset' }, 1),
    'where-okra-is-growing-dataset',
  );
});
