// Pure model for the "Where okra is growing" page (/okra/where-okra-is-growing).
//
// Shared by the React page (client refresh), and by scripts/seo-data.mjs
// (build-time snapshot -> prerendered HTML + JSON-LD), so the numbers crawlers
// see and the numbers users see come from one function.
//
// Privacy: only country / region aggregates are ever emitted. Coordinates, raw
// location text, and email addresses never appear in the output.

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';

const TITLE = 'Where okra is growing';
const MAX_STORIES = 6;
const MAP_PATH = '/okra';
const SEED_REQUEST_PATH = '/okra#seeds';
const EMAIL_PATTERN = /[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/g;

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function safeText(value) {
  return text(value).replace(EMAIL_PATTERN, '').replace(/\s+/g, ' ').trim();
}

function isCounted(submission) {
  if (!submission || typeof submission !== 'object') return false;
  if (submission.status !== undefined && submission.status !== 'approved') return false;
  return !(Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0);
}

function photoUrlsOf(submission) {
  return Array.isArray(submission.photo_urls)
    ? submission.photo_urls.filter((url) => typeof url === 'string' && url.trim() !== '').map((url) => url.trim())
    : [];
}

function sortRows(rows) {
  return rows.sort((a, b) => b.count - a.count || (a.region < b.region ? -1 : a.region > b.region ? 1 : 0));
}

function mergeRows(entries) {
  const merged = new Map();
  for (const { region, country, count: n } of entries) {
    const key = JSON.stringify([region, country]);
    const existing = merged.get(key);
    if (existing) existing.count += n;
    else merged.set(key, { region, country, count: n });
  }
  return sortRows([...merged.values()]);
}

function buildByRegion(byRegion, counted) {
  if (Array.isArray(byRegion) && byRegion.length > 0) {
    const entries = [];
    for (const row of byRegion) {
      const region = text(row?.region);
      const n = Number(row?.count);
      if (!region || !Number.isFinite(n) || n <= 0) continue;
      entries.push({ region, country: text(row?.country), count: n });
    }
    return mergeRows(entries);
  }
  const entries = [];
  for (const submission of counted) {
    const country = text(submission.country);
    if (country) entries.push({ region: country, country, count: 1 });
  }
  return mergeRows(entries);
}

function buildStories(counted) {
  const stories = [];
  for (const submission of counted) {
    if (stories.length >= MAX_STORIES) break;
    const name = safeText(submission.contributor_name);
    const story = safeText(submission.story_text);
    const [photoUrl] = photoUrlsOf(submission);
    if (!name || !story || !photoUrl) continue;
    stories.push({ name, story, photoUrl, regionLabel: text(submission.country) || null });
  }
  return stories;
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

function renderFallbackHtml(model) {
  const { headline, byRegion, stories, links, asOf } = model;
  const rows = byRegion
    .map((row) => `<tr><td>${escapeHtml(row.region)}</td><td>${formatNumber(row.count)}</td></tr>`)
    .join('');
  const storyHtml = stories
    .map((s) => `<li><strong>${escapeHtml(s.name)}</strong>${s.regionLabel ? ` (${escapeHtml(s.regionLabel)})` : ''}: ${escapeHtml(s.story)}</li>`)
    .join('');
  return `
      <h1>${escapeHtml(model.title)}</h1>
      <p>Okra Project numbers as of ${escapeHtml(asOf)}.</p>
      <ul>
        <li>${formatNumber(headline.gardens)} gardens on the map</li>
        <li>${formatNumber(headline.countries)} countries</li>
        <li>${formatNumber(headline.regions)} regions</li>
        <li>${formatNumber(headline.seedPacketsDistributed)} seed packets distributed</li>
        <li>${formatNumber(headline.photosShared)} photos shared</li>
      </ul>
      <h2>Gardens by region</h2>
      <table>
        <thead><tr><th>Region</th><th>Gardens</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <h2>Grower stories</h2>
      <ul>${storyHtml}</ul>
      <p><a href="${escapeHtml(links.map)}">See the full map</a> or <a href="${escapeHtml(links.seedRequest)}">request free okra seeds</a>.</p>
    `;
}

export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl } = {}) {
  const safeStats = stats && typeof stats === 'object' ? stats : {};
  const counted = (Array.isArray(submissions) ? submissions : []).filter(isCounted);
  const byRegion = buildByRegion(safeStats.by_region, counted);
  const asOfDate = text(asOf);
  const base = typeof siteUrl === 'string' ? siteUrl : '';
  const url = `${base}${WHERE_OKRA_IS_GROWING_PATH}`;

  const headline = {
    gardens: count(safeStats.total_pins),
    countries: count(safeStats.country_count),
    regions: byRegion.length,
    seedPacketsDistributed: count(safeStats.seed_packets_sent),
    photosShared: counted.reduce((sum, s) => sum + photoUrlsOf(s).length, 0),
  };
  const links = { map: MAP_PATH, seedRequest: SEED_REQUEST_PATH };

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${base}/` },
        { '@type': 'ListItem', position: 2, name: 'The Okra Project', item: `${base}${MAP_PATH}` },
        { '@type': 'ListItem', position: 3, name: TITLE, item: url },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: "Where okra is growing: Olivia's Garden Okra Project",
      description: `Aggregate counts of gardens, countries, seed packets distributed, and photos shared in the Okra Project, as of ${asOfDate}. Locations are aggregated to country or region level.`,
      url,
      creator: { '@type': 'Organization', name: "Olivia's Garden Foundation" },
      variableMeasured: [
        { '@type': 'PropertyValue', name: 'Gardens on the map', value: headline.gardens },
        { '@type': 'PropertyValue', name: 'Countries', value: headline.countries },
        { '@type': 'PropertyValue', name: 'Regions', value: headline.regions },
        { '@type': 'PropertyValue', name: 'Seed packets distributed', value: headline.seedPacketsDistributed },
        { '@type': 'PropertyValue', name: 'Photos shared', value: headline.photosShared },
      ],
    },
  ];

  const model = {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title: TITLE,
    asOf: asOfDate,
    headline,
    byRegion,
    stories: buildStories(counted),
    links,
    jsonLd,
  };
  return { ...model, fallbackHtml: renderFallbackHtml(model) };
}
