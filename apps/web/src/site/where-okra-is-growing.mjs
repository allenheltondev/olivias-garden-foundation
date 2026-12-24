// Pure model for the /okra/where-okra-is-growing page (#425).
//
// Runs in the browser (Vite) and in Node build scripts (prerender), so it must
// stay dependency-free. Privacy: output never carries coordinates, raw
// location text or email. Locations are only ever a country or the
// state/region aggregates from the stats endpoint. Types: .d.mts.

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';

const TITLE = 'Where okra is growing';
const MAX_STORIES = 6;
const MAP_LINK = '/okra';
const SEED_REQUEST_LINK = '/okra#seeds';

function count(value) {
  const n = Number(value);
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

function photosOf(submission) {
  return Array.isArray(submission.photo_urls)
    ? submission.photo_urls.filter((url) => typeof url === 'string' && url.trim() !== '')
    : [];
}

function aggregate(rows) {
  const merged = new Map();
  for (const row of rows) {
    const key = `${row.region}\u0000${row.country ?? ''}`;
    const existing = merged.get(key);
    if (existing) existing.count += row.count;
    else merged.set(key, { ...row });
  }
  return [...merged.values()].sort((a, b) => b.count - a.count || (a.region < b.region ? -1 : a.region > b.region ? 1 : 0));
}

function buildByRegion(stats, counted) {
  if (Array.isArray(stats?.by_region) && stats.by_region.length > 0) {
    const rows = [];
    for (const row of stats.by_region) {
      const region = text(row?.region);
      const n = typeof row?.count === 'number' ? count(row.count) : 0;
      if (!region || n <= 0) continue;
      rows.push({ region, country: text(row.country), count: n });
    }
    return aggregate(rows);
  }
  const rows = [];
  for (const submission of counted) {
    const country = text(submission.country);
    if (country) rows.push({ region: country, country, count: 1 });
  }
  return aggregate(rows);
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(n) {
  return n.toLocaleString('en-US');
}

function renderFallbackHtml({ title, asOf, headline, byRegion, stories, links }) {
  const stat = (label, value) => `<li><strong>${escapeHtml(formatNumber(value))}</strong> ${escapeHtml(label)}</li>`;
  const rows = byRegion
    .map((row) => `<tr><td>${escapeHtml(row.region)}</td><td>${escapeHtml(row.country)}</td><td>${escapeHtml(formatNumber(row.count))}</td></tr>`)
    .join('');
  const storyHtml = stories
    .map((story) => `<li><h3>${escapeHtml(story.name)}${story.regionLabel ? ` (${escapeHtml(story.regionLabel)})` : ''}</h3><p>${escapeHtml(story.story)}</p></li>`)
    .join('');
  return `<h1>${escapeHtml(title)}</h1>
<p>Real numbers from the Okra Project, as of ${escapeHtml(asOf)}.</p>
<ul>${stat('gardens on the map', headline.gardens)}${stat('countries', headline.countries)}${stat('states and regions', headline.regions)}${stat('seed packets mailed', headline.seedPacketsMailed)}${stat('photos shared', headline.photosShared)}</ul>
<h2>By state or region</h2>
<table><thead><tr><th>Region</th><th>Country</th><th>Count</th></tr></thead><tbody>${rows}</tbody></table>
<h2>Grower stories</h2>
<ul>${storyHtml}</ul>
<p><a href="${escapeHtml(links.map)}">See the full interactive map</a> or <a href="${escapeHtml(links.seedRequest)}">request free okra seeds</a>.</p>`;
}

export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl } = {}) {
  const list = Array.isArray(submissions) ? submissions : [];
  const counted = list.filter(isCounted);
  const byRegion = buildByRegion(stats, counted);
  const url = `${siteUrl ?? ''}${WHERE_OKRA_IS_GROWING_PATH}`;
  const asOfText = typeof asOf === 'string' ? asOf : '';

  const headline = {
    gardens: count(stats?.total_pins),
    countries: count(stats?.country_count),
    regions: byRegion.length,
    seedPacketsMailed: count(stats?.seed_packets_sent),
    photosShared: counted.reduce((sum, submission) => sum + photosOf(submission).length, 0),
  };

  const stories = [];
  for (const submission of counted) {
    if (stories.length >= MAX_STORIES) break;
    const name = text(submission.contributor_name);
    const story = text(submission.story_text);
    const photos = photosOf(submission);
    if (!name || !story || photos.length === 0) continue;
    stories.push({ name, story, photoUrl: photos[0], regionLabel: text(submission.country) || null });
  }

  const links = { map: MAP_LINK, seedRequest: SEED_REQUEST_LINK };
  const description = `How many gardens, countries, states and regions the Okra Project reaches, with seed packets mailed and photos shared, as of ${asOfText}.`;

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'The Okra Project', item: `${siteUrl ?? ''}${MAP_LINK}` },
        { '@type': 'ListItem', position: 2, name: TITLE, item: url },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Where okra is growing: Okra Project gardens and seed packets',
      description,
      url,
      dateModified: asOfText,
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'Gardens on the map', value: headline.gardens },
        { '@type': 'PropertyValue', name: 'Countries', value: headline.countries },
        { '@type': 'PropertyValue', name: 'States and regions', value: headline.regions },
        { '@type': 'PropertyValue', name: 'Seed packets mailed', value: headline.seedPacketsMailed },
        { '@type': 'PropertyValue', name: 'Photos shared', value: headline.photosShared },
      ],
    },
  ];

  const model = { path: WHERE_OKRA_IS_GROWING_PATH, title: TITLE, asOf: asOfText, headline, byRegion, stories, links, jsonLd };
  return { ...model, description, fallbackHtml: renderFallbackHtml({ ...model, asOf: asOfText }) };
}
