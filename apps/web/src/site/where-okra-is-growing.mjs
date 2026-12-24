// Builds the page model for /okra/where-okra-is-growing (#425).
//
// This module is imported from two places and must stay runnable in both:
//   - the React app (via Vite), for rendering and runtime JSON-LD
//   - Node build scripts (prerender, sitemap, drift check)
// so it must not touch the filesystem, the DOM, or import.meta.env.
// Types live in where-okra-is-growing.d.mts.
//
// Privacy rules enforced here (issue #425 Done-when):
//   - Output never contains coordinates, raw location text, or email
//     addresses, at any privacy mode. Coordinates are only read to apply
//     the zero-coordinate sentinel test; they are never emitted.
//   - Locations are aggregated to region/country level only. Story labels
//     use the country (or null), never anything finer.
//   - A submission only counts when its status is absent or 'approved'
//     and it is not the zero-coordinate sentinel.

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';

const PAGE_TITLE = 'Where okra is growing';
const OKRA_HUB_PATH = '/okra';
const OKRA_HUB_TITLE = 'The Okra Project';
const MAX_STORIES = 6;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Headline numbers: missing/non-numeric/negative/NaN all become 0. */
function toCount(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/** Non-empty trimmed string, or null. */
function toLabel(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * A submission counts (fallback byRegion aggregation, photosShared, story
 * selection) only when its status is absent/undefined or 'approved' and it
 * is not the zero-coordinate sentinel. The sentinel test is exactly
 * `Number(display_lat) === 0 && Number(display_lng) === 0`, so null/null,
 * "0"/"0", and ""/"" are sentinels, while missing or non-numeric
 * coordinates coerce to NaN and still count.
 */
function isCountedSubmission(submission) {
  if (!submission || typeof submission !== 'object') return false;
  const status = submission.status;
  if (status !== undefined && status !== 'approved') return false;
  const isSentinel =
    Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0;
  return !isSentinel;
}

/** Non-empty-string photo URLs on a submission, in order. */
function photoUrlsOf(submission) {
  const urls = submission?.photo_urls;
  if (!Array.isArray(urls)) return [];
  return urls.filter((url) => typeof url === 'string' && url.trim() !== '');
}

/**
 * Aggregate stats.by_region rows: merge duplicate region+country rows,
 * drop rows with a missing/empty region or a non-positive/non-numeric
 * count. Returns null when by_region is not a non-empty array (caller then
 * falls back to aggregating counted submissions by country).
 */
function aggregateStatsByRegion(byRegion) {
  if (!Array.isArray(byRegion) || byRegion.length === 0) return null;

  const merged = new Map();
  for (const row of byRegion) {
    if (!row || typeof row !== 'object') continue;
    const region = toLabel(row.region);
    const count = Number(row.count);
    if (region === null || !Number.isFinite(count) || count <= 0) continue;
    const country = toLabel(row.country);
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

/** Aggregate counted submissions by country (region === country). */
function aggregateSubmissionsByCountry(counted) {
  const merged = new Map();
  for (const submission of counted) {
    const country = toLabel(submission.country);
    if (country === null) continue;
    const existing = merged.get(country);
    if (existing) {
      existing.count += 1;
    } else {
      merged.set(country, { region: country, country, count: 1 });
    }
  }
  return [...merged.values()];
}

function sortByRegion(rows) {
  return [...rows].sort(
    (a, b) => b.count - a.count || (a.region < b.region ? -1 : a.region > b.region ? 1 : 0),
  );
}

function buildBreadcrumbJsonLd(siteUrl, path, title) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: OKRA_HUB_TITLE, item: `${siteUrl}${OKRA_HUB_PATH}` },
      { '@type': 'ListItem', position: 3, name: title, item: `${siteUrl}${path}` },
    ],
  };
}

function buildDatasetJsonLd({ siteUrl, path, asOf, headline }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'Where okra is growing — Okra Project community data',
    description:
      `Aggregate, privacy-safe counts from the Okra Project seed-sharing map as of ${asOf}: ` +
      'gardens on the map, countries and regions represented, seed packets mailed, and photos ' +
      'shared. Locations are aggregated to region/country level only; no exact grower ' +
      'locations are published.',
    url: `${siteUrl}${path}`,
    variableMeasured: [
      { '@type': 'PropertyValue', name: 'Gardens on the map', value: headline.gardens },
      { '@type': 'PropertyValue', name: 'Countries represented', value: headline.countries },
      { '@type': 'PropertyValue', name: 'Regions represented', value: headline.regions },
      { '@type': 'PropertyValue', name: 'Seed packets mailed', value: headline.seedPacketsMailed },
      { '@type': 'PropertyValue', name: 'Photos shared', value: headline.photosShared },
    ],
  };
}

/** Stable data-seo-id for each JSON-LD block, shared by prerender and runtime. */
export function whereOkraJsonLdId(block, index) {
  const type = typeof block?.['@type'] === 'string' ? block['@type'] : 'block';
  const slug = type.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `where-okra-${slug || index}`;
}

/** The model's JSON-LD as {id, data} blocks for ensureStructuredData/prerender. */
export function whereOkraJsonLdBlocks(model) {
  return (model?.jsonLd ?? []).map((data, index) => ({
    id: whereOkraJsonLdId(data, index),
    data,
  }));
}

function renderFallbackHtml({ title, asOf, headline, byRegion, stories, links }) {
  const parts = [
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>Real numbers from the Okra Project, a free okra seed-sharing program run by Olivia's Garden Foundation. Numbers are as of ${escapeHtml(asOf)} and update as the project grows.</p>`,
    '<ul>',
    `  <li><strong>${escapeHtml(headline.gardens)}</strong> gardens on the map</li>`,
    `  <li><strong>${escapeHtml(headline.countries)}</strong> countries represented</li>`,
    `  <li><strong>${escapeHtml(headline.regions)}</strong> regions represented</li>`,
    `  <li><strong>${escapeHtml(headline.seedPacketsMailed)}</strong> seed packets mailed</li>`,
    `  <li><strong>${escapeHtml(headline.photosShared)}</strong> photos shared</li>`,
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
    `<p><a href="${escapeHtml(links.map)}">See the full interactive Okra Project map</a>, or <a href="${escapeHtml(links.seedRequest)}">request free okra seeds</a> and add your own pin. Grower locations are only ever published at the level each grower's privacy settings allow.</p>`,
  );

  return parts.map((part) => `      ${part}`).join('\n');
}

/**
 * Pure, synchronous page-model builder for /okra/where-okra-is-growing.
 *
 * @param {Object} input
 * @param {Object} [input.stats] - GET /okra/stats shape: {total_pins,
 *   country_count, contributor_count, seed_packets_sent} plus the optional
 *   by_region: [{region, country, count}] aggregate.
 * @param {Array} [input.submissions] - public-pin shape: {id,
 *   contributor_name, story_text, privacy_mode, display_lat, display_lng,
 *   country, photo_urls, status?}.
 * @param {string} [input.asOf] - ISO date string the numbers are as of.
 * @param {string} [input.siteUrl] - site origin, no trailing slash.
 */
export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl } = {}) {
  const path = WHERE_OKRA_IS_GROWING_PATH;
  const title = PAGE_TITLE;
  const asOfDate = typeof asOf === 'string' ? asOf : '';
  const origin = typeof siteUrl === 'string' ? siteUrl : '';

  const statsInput = stats && typeof stats === 'object' ? stats : {};
  const submissionsInput = Array.isArray(submissions) ? submissions : [];
  const counted = submissionsInput.filter(isCountedSubmission);

  // byRegion: a non-empty stats.by_region array is used exclusively;
  // otherwise fall back to aggregating counted submissions by country.
  const fromStats = aggregateStatsByRegion(statsInput.by_region);
  const byRegion = sortByRegion(
    fromStats ?? aggregateSubmissionsByCountry(counted),
  );

  const photosShared = counted.reduce(
    (total, submission) => total + photoUrlsOf(submission).length,
    0,
  );

  const headline = {
    gardens: toCount(statsInput.total_pins),
    countries: toCount(statsInput.country_count),
    regions: byRegion.length,
    seedPacketsMailed: toCount(statsInput.seed_packets_sent),
    photosShared,
  };

  const stories = [];
  for (const submission of counted) {
    if (stories.length >= MAX_STORIES) break;
    const name = toLabel(submission.contributor_name);
    const story = toLabel(submission.story_text);
    const photoUrls = photoUrlsOf(submission);
    if (name === null || story === null || photoUrls.length === 0) continue;
    stories.push({
      name,
      story,
      photoUrl: photoUrls[0],
      regionLabel: toLabel(submission.country),
    });
  }

  const links = {
    map: OKRA_HUB_PATH,
    seedRequest: `${OKRA_HUB_PATH}#request-seeds`,
  };

  const jsonLd = [buildBreadcrumbJsonLd(origin, path, title)];
  // Dataset is optional per the issue; emit one only when we have a real
  // as-of date and site origin to describe.
  if (asOfDate !== '' && origin !== '') {
    jsonLd.push(buildDatasetJsonLd({ siteUrl: origin, path, asOf: asOfDate, headline }));
  }

  const model = {
    path,
    title,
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
