// Model for the "Where okra is growing" page (/okra/where-okra-is-growing).
//
// Imported by the React page, by the Node build scripts (prerender, sitemap)
// and by the snapshot refresh script, so it must not touch the filesystem, the
// DOM, or import.meta.env. Types live in where-okra-is-growing.d.mts.
//
// Privacy: nothing returned here carries coordinates, raw location text, or
// email addresses. Locations are only ever named by region or country.

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';
export const WHERE_OKRA_IS_GROWING_TITLE = 'Where okra is growing';

const MAP_PATH = '/okra';
// OkraExperience opens the seed request form for this anchor.
const SEED_REQUEST_PATH = '/okra#request-seeds';
const MAX_STORIES = 6;

// Growers write names and stories freely, so strip anything that looks like an
// email address or a coordinate pair before it is shown again.
const EMAIL_PATTERN = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
const COORDINATE_PAIR_PATTERN = /-?\d{1,3}\.\d{3,}°?\s*[NS]?\s*[,/ ]\s*-?\d{1,3}\.\d{3,}°?(\s*[EW]\b)?/g;

export function redactPrivateDetails(text) {
  return text
    .replace(EMAIL_PATTERN, '[email removed]')
    .replace(COORDINATE_PAIR_PATTERN, '[location removed]');
}

/**
 * Whether a public pin counts on the page: approved (or no status, as public
 * pins have none) and not the 0,0 "no location" sentinel. Missing coordinates
 * coerce to NaN, not 0, so those pins still count.
 */
export function isCountedSubmission(submission) {
  if (!submission || typeof submission !== 'object') return false;
  if (submission.status !== undefined && submission.status !== 'approved') return false;
  return !(Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0);
}

function toCount(value) {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function toText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function photoUrlsOf(submission) {
  return Array.isArray(submission.photo_urls)
    ? submission.photo_urls.filter((url) => toText(url) !== '')
    : [];
}

function aggregateRegions(rows) {
  const totals = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.region, row.country]);
    const existing = totals.get(key);
    if (existing) {
      existing.count += row.count;
    } else {
      totals.set(key, { ...row });
    }
  }
  return [...totals.values()].sort(
    (left, right) => right.count - left.count || left.region.localeCompare(right.region, 'en'),
  );
}

function buildByRegion(stats, counted) {
  // A non-empty by_region from the API is used exclusively. Otherwise fall back
  // to counting public pins by country.
  if (Array.isArray(stats?.by_region) && stats.by_region.length > 0) {
    return aggregateRegions(
      stats.by_region
        .map((row) => ({
          region: redactPrivateDetails(toText(row?.region)),
          country: toText(row?.country) ? redactPrivateDetails(toText(row.country)) : null,
          count: toCount(row?.count),
        }))
        .filter((row) => row.region !== '' && row.count > 0),
    );
  }

  return aggregateRegions(
    counted
      .map((submission) => redactPrivateDetails(toText(submission.country)))
      .filter((country) => country !== '')
      .map((country) => ({ region: country, country, count: 1 })),
  );
}

function buildStories(counted) {
  return counted
    .filter((submission) => toText(submission.contributor_name)
      && toText(submission.story_text)
      && photoUrlsOf(submission).length > 0)
    .slice(0, MAX_STORIES)
    .map((submission) => ({
      name: redactPrivateDetails(toText(submission.contributor_name)),
      story: redactPrivateDetails(toText(submission.story_text)),
      photoUrl: photoUrlsOf(submission)[0],
      regionLabel: redactPrivateDetails(toText(submission.country)) || null,
    }));
}

/** "Texas, United States of America", or just the name when they are the same. */
export function formatRegionLabel({ region, country }) {
  return country && country !== region ? `${region}, ${country}` : region;
}

export function whereOkraHeadlineItems(headline) {
  return [
    { key: 'gardens', label: 'Gardens on the map', value: headline.gardens },
    { key: 'countries', label: 'Countries', value: headline.countries },
    { key: 'regions', label: 'States and regions', value: headline.regions },
    { key: 'seedPacketsMailed', label: 'Seed packets mailed', value: headline.seedPacketsMailed },
    { key: 'photosShared', label: 'Photos shared', value: headline.photosShared },
  ];
}

/** Id for each JSON-LD script, shared by the prerendered HTML and the page. */
export function whereOkraJsonLdId(data) {
  return `where-okra-${String(data['@type']).toLowerCase()}`;
}

function buildJsonLd({ headline, asOf, siteUrl }) {
  const url = `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`;
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
        { '@type': 'ListItem', position: 2, name: 'The Okra Project', item: `${siteUrl}${MAP_PATH}` },
        { '@type': 'ListItem', position: 3, name: WHERE_OKRA_IS_GROWING_TITLE, item: url },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Where Okra Project gardens are growing',
      description: `Okra Project gardens, countries, states and regions, seed packets mailed, and grower photos, as of ${asOf}. Locations are aggregated to state or country level.`,
      url,
      dateModified: asOf,
      creator: { '@id': `${siteUrl}/#organization` },
      variableMeasured: whereOkraHeadlineItems(headline).map(({ label, value }) => ({
        '@type': 'PropertyValue',
        name: label,
        value,
      })),
    },
  ];
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderFallbackHtml({ title, asOf, headline, byRegion, stories, links }) {
  const lines = [
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>Okra Project numbers as of <time datetime="${escapeHtml(asOf)}">${escapeHtml(asOf)}</time>.</p>`,
    '<ul>',
    ...whereOkraHeadlineItems(headline).map(({ label, value }) => `  <li>${escapeHtml(label)}: ${escapeHtml(value)}</li>`),
    '</ul>',
    '<h2>Gardens by state or region</h2>',
    '<table>',
    '  <thead><tr><th scope="col">State or region</th><th scope="col">Gardens</th></tr></thead>',
    '  <tbody>',
    ...byRegion.map((row) => `    <tr><td>${escapeHtml(formatRegionLabel(row))}</td><td>${escapeHtml(row.count)}</td></tr>`),
    '  </tbody>',
    '</table>',
  ];

  if (stories.length > 0) {
    lines.push('<h2>From growers</h2>');
    for (const story of stories) {
      lines.push(
        '<figure>',
        `  <img src="${escapeHtml(story.photoUrl)}" alt="Okra garden shared by ${escapeHtml(story.name)}" />`,
        `  <blockquote>${escapeHtml(story.story)}</blockquote>`,
        `  <figcaption>${escapeHtml(story.name)}${story.regionLabel ? `, ${escapeHtml(story.regionLabel)}` : ''}</figcaption>`,
        '</figure>',
      );
    }
  }

  lines.push(
    `<p><a href="${escapeHtml(links.map)}">Explore the full okra map</a></p>`,
    `<p><a href="${escapeHtml(links.seedRequest)}">Request free seeds and add your pin</a></p>`,
  );

  return lines.join('\n');
}

export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl }) {
  const counted = (Array.isArray(submissions) ? submissions : []).filter(isCountedSubmission);
  const byRegion = buildByRegion(stats, counted);
  const headline = {
    gardens: toCount(stats?.total_pins),
    countries: toCount(stats?.country_count),
    regions: byRegion.length,
    seedPacketsMailed: toCount(stats?.seed_packets_sent),
    photosShared: counted.reduce((total, submission) => total + photoUrlsOf(submission).length, 0),
  };
  const model = {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title: WHERE_OKRA_IS_GROWING_TITLE,
    asOf,
    headline,
    byRegion,
    stories: buildStories(counted),
    links: { map: MAP_PATH, seedRequest: SEED_REQUEST_PATH },
    jsonLd: buildJsonLd({ headline, asOf, siteUrl }),
  };

  return { ...model, fallbackHtml: renderFallbackHtml(model) };
}
