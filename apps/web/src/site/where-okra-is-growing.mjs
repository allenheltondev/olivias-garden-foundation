// Shared, dependency-free logic for the "Where okra is growing" page (#425).
//
// Like guide-core.mjs, this module is imported from two places and must stay
// runnable in both:
//   - the React app (via Vite), for rendering and runtime JSON-LD
//   - Node build scripts (prerender, sitemap, drift check)
// so it must not touch the filesystem, the DOM, or import.meta.env.
// Types live in where-okra-is-growing.d.mts.
//
// Privacy: the model never emits coordinates, raw location text, or email
// addresses. Aggregation and story labelling use country only, which is the
// coarsest location detail the public map already exposes.

import { escapeHtml } from './okra-guides/guide-core.mjs';

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';
export const WHERE_OKRA_IS_GROWING_TITLE = 'Where okra is growing';

const OKRA_HUB_PATH = '/okra';
const OKRA_HUB_TITLE = 'The Okra Project';
const MAX_STORIES = 6;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Headline numbers: missing/non-numeric/negative input becomes 0, never NaN. */
function headlineNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

/** Photo URLs on a submission: array entries that are non-empty strings. */
function photoUrls(submission) {
  const urls = submission?.photo_urls;
  if (!Array.isArray(urls)) {
    return [];
  }
  return urls.filter((url) => isNonEmptyString(url));
}

/**
 * A submission counts (fallback region aggregation, photosShared, story
 * selection) only when its status is absent/undefined or 'approved' and it is
 * not the zero-coordinate sentinel. The sentinel test is exactly
 * Number(display_lat) === 0 && Number(display_lng) === 0, so null/null,
 * "0"/"0" and ""/"" are all sentinels, while missing or non-numeric
 * coordinates coerce to NaN and still count.
 */
function isCountedSubmission(submission) {
  if (!submission || typeof submission !== 'object') {
    return false;
  }
  const status = submission.status;
  if (status !== undefined && status !== 'approved') {
    return false;
  }
  return !(Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0);
}

function countryOf(submission) {
  return isNonEmptyString(submission?.country) ? submission.country : null;
}

/**
 * Region rows from stats.by_region, when it is a non-empty array. Duplicate
 * region+country rows are merged (counts summed); rows with a missing/empty
 * region or a non-positive/non-numeric count are dropped. The array is used
 * exclusively — submissions are never aggregated as a fallback, even if every
 * row is dropped.
 */
function regionsFromStats(byRegion) {
  const merged = new Map();
  for (const row of byRegion) {
    if (!row || typeof row !== 'object') {
      continue;
    }
    const region = row.region;
    if (!isNonEmptyString(region)) {
      continue;
    }
    const count = Number(row.count);
    if (!Number.isFinite(count) || count <= 0) {
      continue;
    }
    const country = isNonEmptyString(row.country) ? row.country : null;
    const key = `${region}${country ?? ''}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += count;
    } else {
      merged.set(key, { region, country, count });
    }
  }
  return [...merged.values()];
}

/**
 * Fallback region rows when stats.by_region is missing, null, not an array,
 * or an empty array: counted submissions aggregated by country, with the
 * country as the region. Counted submissions with no country contribute no
 * row.
 */
function regionsFromSubmissions(counted) {
  const merged = new Map();
  for (const submission of counted) {
    const country = countryOf(submission);
    if (country === null) {
      continue;
    }
    const existing = merged.get(country);
    if (existing) {
      existing.count += 1;
    } else {
      merged.set(country, { region: country, country, count: 1 });
    }
  }
  return [...merged.values()];
}

function sortRegions(rows) {
  return [...rows].sort((left, right) => {
    if (right.count !== left.count) {
      return right.count - left.count;
    }
    if (left.region < right.region) return -1;
    if (left.region > right.region) return 1;
    return 0;
  });
}

/**
 * Stories: counted submissions with a non-empty contributor name, non-empty
 * story text, and at least one photo URL. At most MAX_STORIES, in input
 * order. regionLabel is the country (or null), never finer.
 */
function selectStories(counted) {
  const stories = [];
  for (const submission of counted) {
    if (stories.length >= MAX_STORIES) {
      break;
    }
    const name = submission.contributor_name;
    const story = submission.story_text;
    const photos = photoUrls(submission);
    if (!isNonEmptyString(name) || !isNonEmptyString(story) || photos.length === 0) {
      continue;
    }
    stories.push({
      name,
      story,
      photoUrl: photos[0],
      regionLabel: countryOf(submission),
    });
  }
  return stories;
}

function absoluteUrl(siteUrl, path) {
  return `${siteUrl}${path}`;
}

function buildBreadcrumbJsonLd(siteUrl, title) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl(siteUrl, '/') },
      { '@type': 'ListItem', position: 2, name: OKRA_HUB_TITLE, item: absoluteUrl(siteUrl, OKRA_HUB_PATH) },
      { '@type': 'ListItem', position: 3, name: title, item: absoluteUrl(siteUrl, WHERE_OKRA_IS_GROWING_PATH) },
    ],
  };
}

function buildDatasetJsonLd({ siteUrl, asOf, headline }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'Where okra is growing — Okra Project garden data',
    description: `Aggregate Okra Project data as of ${asOf}: gardens on the map, countries and regions reached, seed packets mailed, and photos shared by growers.`,
    url: absoluteUrl(siteUrl, WHERE_OKRA_IS_GROWING_PATH),
    variableMeasured: [
      { name: 'Gardens on the map', value: headline.gardens },
      { name: 'Countries reached', value: headline.countries },
      { name: 'Regions reached', value: headline.regions },
      { name: 'Seed packets mailed', value: headline.seedPacketsMailed },
      { name: 'Photos shared', value: headline.photosShared },
    ],
  };
}

/**
 * Stable data-seo-id for a model JSON-LD block, shared by the prerender
 * (seo-data.mjs) and the runtime page so the browser replaces the prerendered
 * block instead of duplicating it.
 */
export function whereOkraIsGrowingJsonLdId(block, index) {
  const type = typeof block?.['@type'] === 'string' ? block['@type'] : `block-${index}`;
  return `where-okra-is-growing-${type.toLowerCase()}`;
}

function renderFallbackHtml({ title, asOf, headline, byRegion, stories, links }) {
  const parts = [
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>Gardens from the Okra Project seed-sharing map, as of ${escapeHtml(asOf)}.</p>`,
    '<ul>',
    `  <li>Gardens on the map: ${escapeHtml(headline.gardens)}</li>`,
    `  <li>Countries reached: ${escapeHtml(headline.countries)}</li>`,
    `  <li>Regions reached: ${escapeHtml(headline.regions)}</li>`,
    `  <li>Seed packets mailed: ${escapeHtml(headline.seedPacketsMailed)}</li>`,
    `  <li>Photos shared: ${escapeHtml(headline.photosShared)}</li>`,
    '</ul>',
    '<h2>Gardens by region</h2>',
    '<table>',
    '  <thead><tr><th scope="col">Region</th><th scope="col">Country</th><th scope="col">Gardens</th></tr></thead>',
    '  <tbody>',
    ...byRegion.map(
      (row) =>
        `    <tr><td>${escapeHtml(row.region)}</td><td>${escapeHtml(row.country ?? '')}</td><td>${escapeHtml(row.count)}</td></tr>`,
    ),
    '  </tbody>',
    '</table>',
  ];

  if (stories.length > 0) {
    parts.push('<h2>Grower stories</h2>');
    for (const story of stories) {
      parts.push(
        '<figure>',
        `  <img src="${escapeHtml(story.photoUrl)}" alt="${escapeHtml(story.name)}" />`,
        `  <figcaption>${escapeHtml(story.name)}${story.regionLabel ? ` — ${escapeHtml(story.regionLabel)}` : ''}</figcaption>`,
        `  <p>${escapeHtml(story.story)}</p>`,
        '</figure>',
      );
    }
  }

  parts.push(
    '<h2>Add your garden</h2>',
    `<p><a href="${escapeHtml(links.map)}">See the full Okra Project map</a> and <a href="${escapeHtml(links.seedRequest)}">request free okra seeds</a>.</p>`,
  );

  return parts.join('\n');
}

/**
 * Builds the full page model for /okra/where-okra-is-growing from public
 * Okra Project data. Pure and synchronous: same input, same output.
 *
 * @param {object} input
 * @param {object} [input.stats] - GET /okra/stats shape: total_pins,
 *   country_count, contributor_count, seed_packets_sent, plus the optional
 *   by_region aggregate [{region, country, count}].
 * @param {Array<object>} [input.submissions] - public-pin shape: id,
 *   contributor_name, story_text, privacy_mode, display_lat, display_lng,
 *   country, photo_urls, status?.
 * @param {string} input.asOf - ISO date string the numbers are current as of.
 * @param {string} input.siteUrl - absolute site origin, no trailing slash.
 */
export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl } = {}) {
  const statsInput = stats && typeof stats === 'object' ? stats : {};
  const submissionsInput = Array.isArray(submissions) ? submissions : [];
  const asOfDate = typeof asOf === 'string' ? asOf : String(asOf ?? '');
  const origin = typeof siteUrl === 'string' ? siteUrl : '';

  const counted = submissionsInput.filter(isCountedSubmission);

  // A non-empty by_region array is used exclusively; anything else (missing,
  // null, not an array, empty) falls back to aggregating counted submissions
  // by country.
  const byRegionInput = statsInput.by_region;
  const regions =
    Array.isArray(byRegionInput) && byRegionInput.length > 0
      ? regionsFromStats(byRegionInput)
      : regionsFromSubmissions(counted);
  const byRegion = sortRegions(regions);

  const headline = {
    gardens: headlineNumber(statsInput.total_pins),
    countries: headlineNumber(statsInput.country_count),
    regions: byRegion.length,
    seedPacketsMailed: headlineNumber(statsInput.seed_packets_sent),
    photosShared: counted.reduce((total, submission) => total + photoUrls(submission).length, 0),
  };

  const stories = selectStories(counted);

  const links = {
    map: OKRA_HUB_PATH,
    seedRequest: `${OKRA_HUB_PATH}#request-seeds`,
  };

  const jsonLd = [
    buildBreadcrumbJsonLd(origin, WHERE_OKRA_IS_GROWING_TITLE),
    buildDatasetJsonLd({ siteUrl: origin, asOf: asOfDate, headline }),
  ];

  const model = {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title: WHERE_OKRA_IS_GROWING_TITLE,
    asOf: asOfDate,
    headline,
    byRegion,
    stories,
    links,
    jsonLd,
  };

  return {
    ...model,
    fallbackHtml: renderFallbackHtml(model),
  };
}
