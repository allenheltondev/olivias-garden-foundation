// Pure model for the "Where okra is growing" page (/okra/where-okra-is-growing).
//
// Shared by the React page (client) and scripts/seo-data.mjs (prerender), so
// the numbers in the prerendered HTML and the hydrated page come from one
// code path. No I/O here.
//
// Privacy: only country-level labels and aggregate counts leave this module.
// Coordinates, privacy_mode, ids and raw location text are never emitted.

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';

const PAGE_TITLE = 'Where okra is growing';
const MAX_STORIES = 6;
const MAP_LINK = '/okra';
const SEED_REQUEST_LINK = '/okra#request-seeds';
const EMAIL_PATTERN = /[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/g;

function count(value) {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isCounted(submission) {
  if (!submission || typeof submission !== 'object') return false;
  if (submission.status !== undefined && submission.status !== 'approved') return false;
  return !(Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0);
}

function safePhotoUrls(submission) {
  const urls = Array.isArray(submission.photo_urls) ? submission.photo_urls : [];
  return urls.filter((url) => typeof url === 'string' && /^(https?:\/\/|\/)/.test(url.trim())).map((url) => url.trim());
}

function sortRows(map) {
  return [...map.values()].sort((a, b) => b.count - a.count || a.region.localeCompare(b.region));
}

function aggregateRegions(stats, counted) {
  const rows = new Map();
  const add = (region, country, n) => {
    const key = `${region}\u0000${country ?? ''}`;
    const existing = rows.get(key);
    if (existing) existing.count += n;
    else rows.set(key, { region, country, count: n });
  };

  if (Array.isArray(stats?.by_region) && stats.by_region.length > 0) {
    for (const row of stats.by_region) {
      const region = text(row?.region);
      const n = count(row?.count);
      if (!region || n <= 0) continue;
      add(region, text(row?.country) || null, n);
    }
    return sortRows(rows);
  }

  for (const submission of counted) {
    const country = text(submission.country);
    if (country) add(country, country, 1);
  }
  return sortRows(rows);
}

function buildStories(counted) {
  const stories = [];
  for (const submission of counted) {
    if (stories.length >= MAX_STORIES) break;
    const name = text(submission.contributor_name);
    const story = text(submission.story_text).replace(EMAIL_PATTERN, '').replace(/\s{2,}/g, ' ').trim();
    const [photoUrl] = safePhotoUrls(submission);
    if (!name || !story || !photoUrl) continue;
    stories.push({ name, story, photoUrl, regionLabel: text(submission.country) || null });
  }
  return stories;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderFallbackHtml({ asOf, headline, byRegion, stories, links }) {
  const rows = byRegion
    .map((row) => `<tr><td>${escapeHtml(row.region)}</td><td>${row.count}</td></tr>`)
    .join('');
  const storyHtml = stories
    .map((story) => `<li><img src="${escapeHtml(story.photoUrl)}" alt="${escapeHtml(`Okra garden shared by ${story.name}`)}" width="320" loading="lazy"><p><strong>${escapeHtml(story.name)}</strong>${story.regionLabel ? ` (${escapeHtml(story.regionLabel)})` : ''}</p><p>${escapeHtml(story.story)}</p></li>`)
    .join('');
  return `
      <h1>${escapeHtml(PAGE_TITLE)}</h1>
      <p>Numbers from the Okra Project, a free seed-sharing project from Olivia's Garden Foundation. As of ${escapeHtml(asOf)}.</p>
      <ul>
        <li>${headline.gardens} gardens on the map</li>
        <li>${headline.countries} countries</li>
        <li>${headline.regions} regions</li>
        <li>${headline.seedPacketsMailed} seed packets mailed</li>
        <li>${headline.photosShared} photos shared</li>
      </ul>
      <h2>Gardens by region</h2>
      <table>
        <thead><tr><th>Region</th><th>Gardens</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <h2>Grower stories</h2>
      <ul>${storyHtml}</ul>
      <p><a href="${escapeHtml(links.map)}">Explore the full map</a> or <a href="${escapeHtml(links.seedRequest)}">request free okra seeds</a> and add your garden.</p>
    `;
}

export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl } = {}) {
  const base = typeof siteUrl === 'string' ? siteUrl.replace(/\/+$/, '') : '';
  const asOfText = typeof asOf === 'string' ? asOf : '';
  const counted = (Array.isArray(submissions) ? submissions : []).filter(isCounted);

  const byRegion = aggregateRegions(stats, counted);
  const headline = {
    gardens: count(stats?.total_pins),
    countries: count(stats?.country_count),
    regions: byRegion.length,
    seedPacketsMailed: count(stats?.seed_packets_sent),
    photosShared: counted.reduce((sum, submission) => sum + safePhotoUrls(submission).length, 0),
  };
  const stories = buildStories(counted);
  const links = { map: MAP_LINK, seedRequest: SEED_REQUEST_LINK };
  const url = `${base}${WHERE_OKRA_IS_GROWING_PATH}`;

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${base}/` },
        { '@type': 'ListItem', position: 2, name: 'The Okra Project', item: `${base}/okra` },
        { '@type': 'ListItem', position: 3, name: PAGE_TITLE, item: url },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Where okra is growing: Okra Project gardens',
      description: `Aggregate counts of gardens, countries, seed packets mailed, and photos shared by the Okra Project, as of ${asOfText}.`,
      url,
      creator: { '@type': 'Organization', name: "Olivia's Garden Foundation" },
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'Gardens on the map', value: headline.gardens },
        { '@type': 'PropertyValue', name: 'Countries', value: headline.countries },
        { '@type': 'PropertyValue', name: 'Seed packets mailed', value: headline.seedPacketsMailed },
        { '@type': 'PropertyValue', name: 'Photos shared', value: headline.photosShared },
      ],
    },
  ];

  return {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title: PAGE_TITLE,
    asOf: asOfText,
    headline,
    byRegion,
    stories,
    links,
    jsonLd,
    fallbackHtml: renderFallbackHtml({ asOf: asOfText, headline, byRegion, stories, links }),
  };
}
