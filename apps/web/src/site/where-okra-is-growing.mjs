// Shared, dependency-free logic for the "Where okra is growing" page.
//
// This module is imported from two places and must stay runnable in both:
//   - the React app (via Vite), for rendering and runtime JSON-LD
//   - Node build scripts (prerender, sitemap, drift check, snapshot refresh)
// so it must not touch the filesystem, the DOM, or import.meta.env.
// Types live in where-okra-is-growing.d.mts.
//
// Privacy: output never contains coordinates, raw location text, or email
// addresses, at any privacy mode. Aggregation and story labelling use country
// only, never anything finer.

import { escapeHtml, formatGuideDate, OKRA_HUB_PATH, OKRA_HUB_TITLE } from './okra-guides/guide-core.mjs';

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';

const MAX_STORIES = 6;

/** Coerce a stats field to a safe non-negative integer; never NaN/negative. */
function safeCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
}

/**
 * A submission counts (fallback byRegion aggregation, photosShared, story
 * selection) only when status is absent/undefined or 'approved' AND it is not
 * the zero-coordinate sentinel. The sentinel test is exactly
 * Number(display_lat) === 0 && Number(display_lng) === 0. Missing coordinates
 * coerce to NaN, not 0, so a no-coordinate submission still counts.
 */
function isCountedSubmission(submission) {
  if (!submission || typeof submission !== 'object') return false;
  const status = submission.status;
  if (status !== undefined && status !== null && status !== 'approved') return false;
  const lat = Number(submission.display_lat);
  const lng = Number(submission.display_lng);
  if (lat === 0 && lng === 0) return false;
  return true;
}

/** Photo URLs on a submission, as a flat array of non-empty strings. */
function photoUrls(submission) {
  const urls = submission?.photo_urls;
  if (!Array.isArray(urls)) return [];
  return urls.filter((url) => typeof url === 'string' && url.trim().length > 0);
}

/**
 * Aggregate stats.by_region rows: merge duplicate region+country pairs, drop
 * rows with a missing/empty region or a non-positive/non-numeric count.
 */
function aggregateByRegion(rows) {
  const merged = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const region = typeof row.region === 'string' ? row.region.trim() : '';
    if (!region) continue;
    const country = typeof row.country === 'string' && row.country.trim() ? row.country.trim() : null;
    const count = Number(row.count);
    if (!Number.isFinite(count) || count <= 0) continue;
    const key = `${region}${country ?? ''}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += Math.floor(count);
    } else {
      merged.set(key, { region, country, count: Math.floor(count) });
    }
  }
  return [...merged.values()];
}

/**
 * Fallback aggregation: group counted submissions by country (country is the
 * region). Submissions with no country contribute no row.
 */
function aggregateByCountry(submissions) {
  const merged = new Map();
  for (const submission of submissions) {
    if (!isCountedSubmission(submission)) continue;
    const country = typeof submission.country === 'string' ? submission.country.trim() : '';
    if (!country) continue;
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
  return [...rows].sort((a, b) => b.count - a.count || a.region.localeCompare(b.region));
}

/**
 * Select stories: non-empty contributor_name, non-empty story_text, and at
 * least one photo URL; at most 6, in input order. regionLabel is the country
 * (or null), never finer.
 */
function selectStories(submissions) {
  const stories = [];
  for (const submission of submissions) {
    if (stories.length >= MAX_STORIES) break;
    if (!isCountedSubmission(submission)) continue;
    const name = typeof submission.contributor_name === 'string' ? submission.contributor_name.trim() : '';
    const story = typeof submission.story_text === 'string' ? submission.story_text.trim() : '';
    const photos = photoUrls(submission);
    if (!name || !story || photos.length === 0) continue;
    const country = typeof submission.country === 'string' && submission.country.trim()
      ? submission.country.trim()
      : null;
    stories.push({ name, story, photoUrl: photos[0], regionLabel: country });
  }
  return stories;
}

function buildBreadcrumbJsonLd(siteUrl, title) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: OKRA_HUB_TITLE, item: `${siteUrl}${OKRA_HUB_PATH}` },
      { '@type': 'ListItem', position: 3, name: title, item: `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}` },
    ],
  };
}

function buildDatasetJsonLd({ siteUrl, title, asOf, headline, byRegion }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: title,
    description: `Where okra is growing across the ${OKRA_HUB_TITLE} seed-sharing map, as of ${asOf}.`,
    url: `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`,
    variableMeasured: [
      { '@type': 'PropertyValue', name: 'Gardens on the map', value: headline.gardens },
      { '@type': 'PropertyValue', name: 'Countries and provinces', value: headline.countries },
      { '@type': 'PropertyValue', name: 'Regions', value: headline.regions },
      { '@type': 'PropertyValue', name: 'Seed packets mailed', value: headline.seedPacketsMailed },
      { '@type': 'PropertyValue', name: 'Photos shared', value: headline.photosShared },
      ...byRegion.map((row) => ({
        '@type': 'PropertyValue',
        name: `Gardens in ${row.region}${row.country && row.country !== row.region ? `, ${row.country}` : ''}`,
        value: row.count,
      })),
    ],
  };
}

/**
 * Build the full page model for /okra/where-okra-is-growing.
 *
 * @param {object} input
 * @param {object} input.stats - GET /okra/stats shape, plus optional by_region.
 * @param {object[]} input.submissions - public-pin shape submissions.
 * @param {string} input.asOf - ISO date string for the "as of" label.
 * @param {string} input.siteUrl - site origin, no trailing slash.
 */
export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl }) {
  const safeStats = stats && typeof stats === 'object' ? stats : {};
  const submissionList = Array.isArray(submissions) ? submissions : [];
  const safeAsOf = typeof asOf === 'string' && asOf ? asOf : '';
  const safeSiteUrl = typeof siteUrl === 'string' ? siteUrl.replace(/\/+$/, '') : '';

  const title = 'Where okra is growing';

  // Headline numbers from stats; missing/non-numeric -> 0, never NaN/negative.
  const gardens = safeCount(safeStats.total_pins);
  const countries = safeCount(safeStats.country_count);
  const seedPacketsMailed = safeCount(safeStats.seed_packets_sent);

  // byRegion: aggregate stats.by_region only when it is a non-empty array.
  // Otherwise fall back to aggregating counted submissions by country.
  const byRegionInput = safeStats.by_region;
  let byRegion;
  if (Array.isArray(byRegionInput) && byRegionInput.length > 0) {
    // Non-empty by_region is used exclusively; submissions are not a fallback.
    byRegion = sortByRegion(aggregateByRegion(byRegionInput));
  } else {
    byRegion = sortByRegion(aggregateByCountry(submissionList));
  }
  const regions = byRegion.length;

  // photosShared counts photo URLs on counted submissions.
  let photosShared = 0;
  for (const submission of submissionList) {
    if (!isCountedSubmission(submission)) continue;
    photosShared += photoUrls(submission).length;
  }

  const headline = { gardens, countries, regions, seedPacketsMailed, photosShared };
  const stories = selectStories(submissionList);

  const links = {
    map: OKRA_HUB_PATH,
    seedRequest: `${OKRA_HUB_PATH}#request-seeds`,
  };

  const jsonLd = [
    buildBreadcrumbJsonLd(safeSiteUrl, title),
    buildDatasetJsonLd({ siteUrl: safeSiteUrl, title, asOf: safeAsOf, headline, byRegion }),
  ];

  const fallbackHtml = renderFallbackHtml({ title, asOf: safeAsOf, headline, byRegion, stories, links });

  return {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title,
    asOf: safeAsOf,
    headline,
    byRegion,
    stories,
    links,
    jsonLd,
    fallbackHtml,
  };
}

/** Self-contained HTML fallback with headline numbers, as-of date, region
 * rows, selected stories, and map/seed links. All text is HTML-escaped. */
function renderFallbackHtml({ title, asOf, headline, byRegion, stories, links }) {
  const parts = [
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>Real numbers from ${escapeHtml(OKRA_HUB_TITLE)}, the seed-sharing map, as of ${escapeHtml(formatGuideDate(asOf) || asOf)}.</p>`,
    '<ul>',
    `<li><strong>${escapeHtml(String(headline.gardens))}</strong> gardens on the map</li>`,
    `<li><strong>${escapeHtml(String(headline.countries))}</strong> countries and provinces</li>`,
    `<li><strong>${escapeHtml(String(headline.regions))}</strong> regions represented</li>`,
    `<li><strong>${escapeHtml(String(headline.seedPacketsMailed))}</strong> seed packets mailed</li>`,
    `<li><strong>${escapeHtml(String(headline.photosShared))}</strong> photos shared</li>`,
    '</ul>',
  ];

  if (byRegion.length > 0) {
    parts.push(
      '<h2>Gardens by region</h2>',
      '<table>',
      '<thead><tr><th scope="col">Region</th><th scope="col">Country</th><th scope="col">Gardens</th></tr></thead>',
      `<tbody>${byRegion.map((row) => `<tr><td>${escapeHtml(row.region)}</td><td>${escapeHtml(row.country ?? '')}</td><td>${escapeHtml(String(row.count))}</td></tr>`).join('')}</tbody>`,
      '</table>',
    );
  }

  if (stories.length > 0) {
    parts.push('<h2>Grower stories</h2>');
    for (const story of stories) {
      parts.push(
        '<figure>',
        `<img src="${escapeHtml(story.photoUrl)}" alt="${escapeHtml(`Okra growing at ${story.name}'s garden`)}" />`,
        `<figcaption><strong>${escapeHtml(story.name)}</strong>${story.regionLabel ? ` &mdash; ${escapeHtml(story.regionLabel)}` : ''}<br />${escapeHtml(story.story)}</figcaption>`,
        '</figure>',
      );
    }
  }

  parts.push(
    '<h2>Add your garden</h2>',
    `<p>See every pin on the <a href="${escapeHtml(links.map)}">${escapeHtml(OKRA_HUB_TITLE)} map</a>, or <a href="${escapeHtml(links.seedRequest)}">request free okra seeds</a> and add your own garden.</p>`,
  );

  return parts.join('\n');
}
