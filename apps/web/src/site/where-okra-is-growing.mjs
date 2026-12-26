// Model for /okra/where-okra-is-growing. Pure and synchronous, so the React
// page, the build-time prerender (scripts/seo-data.mjs) and the snapshot
// refresh script all derive the same numbers from the same inputs.
//
// Privacy: the model never emits coordinates, raw location text or email
// addresses. The finest location it shows is a state (from the stats
// endpoint's by_region) or a country (a grower's story).

import { escapeHtml } from './okra-guides/guide-core.mjs';

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';
export const WHERE_OKRA_IS_GROWING_TITLE = 'Where okra is growing';
export const WHERE_OKRA_IS_GROWING_DESCRIPTION =
  "See where Olivia's okra is growing: gardens on the map by state and country, seed packets mailed, and photos and stories from growers.";

const MAP_PATH = '/okra';
const SEED_REQUEST_PATH = '/okra?request=seeds';
const MAX_STORIES = 6;

// Names and stories are free text, so scrub anything that looks like an email
// address or a typed-in coordinate pair.
const EMAIL_PATTERN = /[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[^\s@<>()[\]",;:]+/g;
const COORDINATES_PATTERN = /-?\d{1,3}\.\d{3,}\s*[,;\s]\s*-?\d{1,3}\.\d{3,}/g;

function publicText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(EMAIL_PATTERN, '[email removed]')
    .replace(COORDINATES_PATTERN, '[location removed]')
    .trim();
}

function toCount(value) {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

/**
 * Approved (or status-less) and not the 0,0 "no location" sentinel. Missing
 * coordinates are not 0, so those submissions still count.
 */
function isCounted(submission) {
  if (!submission || typeof submission !== 'object') return false;
  if (submission.status !== undefined && submission.status !== 'approved') return false;
  return !(Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0);
}

function photoUrls(submission) {
  return Array.isArray(submission.photo_urls)
    ? submission.photo_urls.filter((url) => typeof url === 'string' && url.trim() !== '')
    : [];
}

function toStory(submission) {
  const name = publicText(submission.contributor_name);
  const story = publicText(submission.story_text);
  const [photoUrl] = photoUrls(submission);
  if (!name || !story || !photoUrl) return null;
  return { name, story, photoUrl, regionLabel: publicText(submission.country) || null };
}

function aggregateRegions(rows) {
  const merged = new Map();
  for (const row of rows) {
    const region = publicText(row?.region);
    const count = toCount(row?.count);
    if (!region || !count) continue;
    const country = publicText(row.country) || null;
    const key = JSON.stringify([region, country]);
    const entry = merged.get(key) ?? { region, country, count: 0 };
    entry.count += count;
    merged.set(key, entry);
  }
  return [...merged.values()].sort(
    (a, b) => b.count - a.count || a.region.localeCompare(b.region, 'en')
  );
}

function buildJsonLd({ asOf, headline, byRegion, siteUrl }) {
  const url = `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`;
  const breadcrumbs = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: 'The Okra Project', item: `${siteUrl}${MAP_PATH}` },
      { '@type': 'ListItem', position: 3, name: WHERE_OKRA_IS_GROWING_TITLE, item: url },
    ],
  };

  // An all-zero snapshot is not a dataset worth telling search engines about.
  if (!headline.gardens && !headline.seedPacketsMailed && byRegion.length === 0) {
    return [breadcrumbs];
  }

  const variable = (name, value) => ({ '@type': 'PropertyValue', name, value });
  return [
    breadcrumbs,
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: "Where Olivia's okra is growing",
      description: `Aggregate counts from the Okra Project seed-sharing program as of ${asOf}: gardens on the map, countries, states and regions, seed packets mailed and photos shared.`,
      url,
      dateModified: asOf,
      isAccessibleForFree: true,
      creator: { '@type': 'Organization', name: "Olivia's Garden Foundation", url: siteUrl },
      variableMeasured: [
        variable('Gardens on the map', headline.gardens),
        variable('Countries', headline.countries),
        variable('States and regions', headline.regions),
        variable('Seed packets mailed', headline.seedPacketsMailed),
        variable('Photos shared', headline.photosShared),
      ],
    },
  ];
}

/** The model's JSON-LD with the data-seo-id each block is published under. */
export function whereOkraJsonLdBlocks(jsonLd) {
  return jsonLd.map((data) => ({ id: `where-okra-${String(data['@type']).toLowerCase()}`, data }));
}

export const HEADLINE_LABELS = [
  ['gardens', 'Gardens on the map'],
  ['countries', 'Countries'],
  ['regions', 'States and regions'],
  ['seedPacketsMailed', 'Seed packets mailed'],
  ['photosShared', 'Photos shared'],
];

function renderFallbackHtml({ asOf, headline, byRegion, stories, links }) {
  const numbers = HEADLINE_LABELS
    .map(([key, label]) => `        <li>${label}: ${headline[key]}</li>`)
    .join('\n');
  const rows = byRegion
    .map((row) => `          <tr><td>${escapeHtml(row.region)}</td><td>${escapeHtml(row.country ?? '')}</td><td>${row.count}</td></tr>`)
    .join('\n');
  const storyHtml = stories
    .map((story) => `      <h3>${escapeHtml(story.name)}</h3>
      <img src="${escapeHtml(story.photoUrl)}" alt="Okra garden shared by ${escapeHtml(story.name)}" loading="lazy" />
${story.regionLabel ? `      <p>${escapeHtml(story.regionLabel)}</p>\n` : ''}      <p>${escapeHtml(story.story)}</p>`)
    .join('\n');

  // Say so rather than let an empty snapshot read as "nobody grows okra".
  const emptyNote = !headline.gardens && !headline.seedPacketsMailed && byRegion.length === 0
    ? '      <p>Counts are not available in this copy of the page. The map has the current gardens.</p>\n'
    : '';

  return `
      <h1>${WHERE_OKRA_IS_GROWING_TITLE}</h1>
      <p>Numbers from the Okra Project as of <time datetime="${escapeHtml(asOf)}">${escapeHtml(asOf)}</time>.</p>
      <ul>
${numbers}
      </ul>
${emptyNote}      <h2>Gardens by state or region</h2>
      <table>
        <thead>
          <tr><th scope="col">State or region</th><th scope="col">Country</th><th scope="col">Gardens</th></tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>
${stories.length ? `      <h2>From growers</h2>\n${storyHtml}\n` : ''}      <p><a href="${escapeHtml(links.map)}">See the full map</a></p>
      <p><a href="${escapeHtml(links.seedRequest)}">Request free seeds and add your pin</a></p>
    `;
}

export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl }) {
  const counted = (Array.isArray(submissions) ? submissions : []).filter(isCounted);

  // A non-empty by_region is authoritative. Without one (older API, or no
  // rows) group the public pins by country instead.
  const byRegion = aggregateRegions(
    Array.isArray(stats?.by_region) && stats.by_region.length > 0
      ? stats.by_region
      : counted.map((submission) => ({ region: submission.country, country: submission.country, count: 1 }))
  );

  const headline = {
    gardens: toCount(stats?.total_pins),
    countries: toCount(stats?.country_count),
    regions: byRegion.length,
    seedPacketsMailed: toCount(stats?.seed_packets_sent),
    photosShared: counted.reduce((total, submission) => total + photoUrls(submission).length, 0),
  };
  const stories = counted.map(toStory).filter(Boolean).slice(0, MAX_STORIES);
  const links = { map: MAP_PATH, seedRequest: SEED_REQUEST_PATH };

  return {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title: WHERE_OKRA_IS_GROWING_TITLE,
    asOf,
    headline,
    byRegion,
    stories,
    links,
    jsonLd: buildJsonLd({ asOf, headline, byRegion, siteUrl }),
    fallbackHtml: renderFallbackHtml({ asOf, headline, byRegion, stories, links }),
  };
}

/**
 * The model inputs from the live GET /okra/stats and GET /okra bodies, or null
 * when either isn't the expected shape (keep the snapshot in that case).
 */
export function readLivePayload(statsBody, pinsBody) {
  const counts = ['total_pins', 'country_count', 'seed_packets_sent'];
  if (!counts.every((key) => Number.isFinite(statsBody?.[key]))) return null;
  if (!Array.isArray(pinsBody?.data)) return null;
  return { stats: statsBody, submissions: pinsBody.data };
}

/**
 * The smallest copy of the live inputs that builds the same model, for the
 * snapshot that is committed and shipped in the bundle: no coordinates, and
 * names and story text only for the stories the page shows.
 */
export function toSnapshot({ stats, submissions, asOf }) {
  let storiesLeft = MAX_STORIES;
  return {
    asOf,
    stats: {
      total_pins: stats.total_pins,
      country_count: stats.country_count,
      contributor_count: stats.contributor_count,
      seed_packets_sent: stats.seed_packets_sent,
      ...(Array.isArray(stats.by_region)
        ? { by_region: stats.by_region.map(({ region, country, count }) => ({ region, country, count })) }
        : {}),
    },
    submissions: submissions.filter(isCounted).map((submission) => {
      const story = storiesLeft > 0 ? toStory(submission) : null;
      if (story) storiesLeft -= 1;
      return {
        id: submission.id,
        ...(story ? { contributor_name: story.name, story_text: story.story } : {}),
        country: submission.country ?? null,
        photo_urls: photoUrls(submission),
      };
    }),
  };
}
