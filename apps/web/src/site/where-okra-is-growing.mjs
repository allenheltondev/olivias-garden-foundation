// The "Where okra is growing" page model (/okra/where-okra-is-growing).
//
// Imported by the React page (first render and live refresh) and by
// scripts/seo-data.mjs (prerender, sitemap), so it must stay pure: no
// filesystem, DOM or import.meta.env. Types live in the .d.mts beside it.
//
// Privacy: nothing returned here holds coordinates, typed location text or
// email addresses. Places are never finer than state or country totals, and a
// grower's story is labelled with their country only.

import { escapeHtml, OKRA_HUB_PATH, OKRA_HUB_TITLE, ORGANIZATION_NAME } from './okra-guides/guide-core.mjs';

export const WHERE_OKRA_IS_GROWING_PATH = '/okra/where-okra-is-growing';
export const WHERE_OKRA_IS_GROWING_TITLE = 'Where okra is growing';
export const WHERE_OKRA_IS_GROWING_DESCRIPTION =
  "See where growers are raising okra from Olivia's Garden: gardens on the map, states and countries, seed packets mailed, and grower photos and stories.";
export const WHERE_OKRA_IS_GROWING_INTRO =
  "Olivia's Garden Foundation mails free okra seeds, and growers add their gardens to the Okra Project map. These are the totals from that project.";
export const SEED_REQUEST_HREF = `${OKRA_HUB_PATH}?seeds=request`;
export const REGION_NOTE = 'A region is a US state or territory where we can tell, otherwise the country.';

const MAX_STORIES = 6;
const EMAIL_PATTERN = /[^\s@<>()",;:]+@[^\s@<>()",;:.]+(?:\.[^\s@<>()",;:.]+)+/g;
const numberFormat = new Intl.NumberFormat('en-US');

/** A finite, positive number, or 0 for anything else. */
function toCount(value) {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function toText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Growers sometimes type an email into a name or story. It is never republished. */
export function redactEmails(text) {
  return text.replace(EMAIL_PATTERN, '[email removed]');
}

/** Approved (or unlabelled, as the public API sends them) and not the 0,0 placeholder. */
export function isCountedSubmission(submission) {
  if (!submission) return false;
  if (submission.status !== undefined && submission.status !== 'approved') return false;
  return !(Number(submission.display_lat) === 0 && Number(submission.display_lng) === 0);
}

function photoUrls(submission) {
  return Array.isArray(submission.photo_urls) ? submission.photo_urls.filter((url) => toText(url)) : [];
}

function aggregateRegions(rows) {
  const totals = new Map();
  for (const row of rows) {
    const region = toText(row?.region);
    const count = toCount(row?.count);
    if (!region || !count) continue;
    const country = toText(row.country) || null;
    const key = JSON.stringify([region, country]);
    const total = totals.get(key) ?? { region, country, count: 0 };
    total.count += count;
    totals.set(key, total);
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || a.region.localeCompare(b.region, 'en'));
}

function selectStories(submissions) {
  const stories = [];
  for (const submission of submissions) {
    const name = toText(submission.contributor_name);
    const story = toText(submission.story_text);
    const [photoUrl] = photoUrls(submission);
    // A name that is an email address (the signed-in fallback) isn't a name.
    if (!name || !story || !photoUrl || redactEmails(name) !== name) continue;
    stories.push({
      name,
      story: redactEmails(story),
      photoUrl,
      regionLabel: toText(submission.country) || null,
    });
    if (stories.length === MAX_STORIES) break;
  }
  return stories;
}

function breadcrumbJsonLd(siteUrl) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: OKRA_HUB_TITLE, item: `${siteUrl}${OKRA_HUB_PATH}` },
      { '@type': 'ListItem', position: 3, name: WHERE_OKRA_IS_GROWING_TITLE, item: `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}` },
    ],
  };
}

function datasetJsonLd(headline, asOf, siteUrl) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'Okra Project gardens: where okra is growing',
    description: `Totals from the Okra Project seed-sharing program, as of ${asOf}: gardens on the map, countries, regions, seed packets mailed and photos shared.`,
    url: `${siteUrl}${WHERE_OKRA_IS_GROWING_PATH}`,
    dateModified: asOf,
    isAccessibleForFree: true,
    creator: { '@type': 'Organization', '@id': `${siteUrl}/#organization`, name: ORGANIZATION_NAME, url: siteUrl },
    variableMeasured: headlineItems(headline).map(({ label, value }) => ({ '@type': 'PropertyValue', name: label, value })),
  };
}

/** The headline numbers with their labels, in display order. */
export function headlineItems(headline) {
  return [
    { label: 'Gardens on the map', value: headline.gardens },
    { label: 'Countries', value: headline.countries },
    { label: 'Regions', value: headline.regions },
    { label: 'Seed packets mailed', value: headline.seedPacketsMailed },
    { label: 'Photos shared', value: headline.photosShared },
  ];
}

export function formatCount(value) {
  return numberFormat.format(value);
}

/** JSON-LD blocks keyed by the data-seo-id shared by the prerender and the live page. */
export function whereOkraJsonLdBlocks(model) {
  return model.jsonLd.map((data) => ({ id: `where-okra-${data['@type'].toLowerCase()}`, data }));
}

function renderFallbackHtml({ asOf, headline, byRegion, stories, links }) {
  return [
    `<h1>${escapeHtml(WHERE_OKRA_IS_GROWING_TITLE)}</h1>`,
    `<p>${escapeHtml(WHERE_OKRA_IS_GROWING_INTRO)}</p>`,
    `<p>Numbers as of <time datetime="${escapeHtml(asOf)}">${escapeHtml(asOf)}</time>.</p>`,
    `<ul>${headlineItems(headline).map(({ label, value }) => `<li>${escapeHtml(label)}: ${escapeHtml(formatCount(value))}</li>`).join('')}</ul>`,
    '<h2>Gardens by region</h2>',
    `<p>${escapeHtml(REGION_NOTE)}</p>`,
    '<table>',
    '<thead><tr><th scope="col">Region</th><th scope="col">Country</th><th scope="col">Gardens</th></tr></thead>',
    `<tbody>${byRegion.map((row) => `<tr><td>${escapeHtml(row.region)}</td><td>${escapeHtml(row.country ?? '')}</td><td>${escapeHtml(formatCount(row.count))}</td></tr>`).join('')}</tbody>`,
    '</table>',
    stories.length > 0 ? '<h2>From our growers</h2>' : '',
    ...stories.map((story) => [
      '<figure>',
      `<img src="${escapeHtml(story.photoUrl)}" alt="${escapeHtml(`Okra garden shared by ${story.name}`)}" loading="lazy" />`,
      `<blockquote>${escapeHtml(story.story)}</blockquote>`,
      `<figcaption>${escapeHtml(story.regionLabel ? `${story.name}, ${story.regionLabel}` : story.name)}</figcaption>`,
      '</figure>',
    ].join('')),
    `<p><a href="${escapeHtml(links.map)}">See the full map and add your garden</a></p>`,
    `<p><a href="${escapeHtml(links.seedRequest)}">Request free okra seeds</a></p>`,
  ].filter(Boolean).map((part) => `      ${part}`).join('\n');
}

export function buildWhereOkraIsGrowing({ stats, submissions, asOf, siteUrl }) {
  const counted = (Array.isArray(submissions) ? submissions : []).filter(isCountedSubmission);

  // The API's breakdown wins whenever it has rows. Without one (an older API),
  // count the public pins by country.
  const byRegion = aggregateRegions(
    Array.isArray(stats?.by_region) && stats.by_region.length > 0
      ? stats.by_region
      : counted.map((submission) => ({ region: submission.country, country: submission.country, count: 1 })),
  );

  const headline = {
    gardens: toCount(stats?.total_pins),
    countries: toCount(stats?.country_count),
    regions: byRegion.length,
    seedPacketsMailed: toCount(stats?.seed_packets_sent),
    photosShared: counted.reduce((total, submission) => total + photoUrls(submission).length, 0),
  };

  const links = { map: OKRA_HUB_PATH, seedRequest: SEED_REQUEST_HREF };
  const stories = selectStories(counted);
  // No Dataset until there is something to describe.
  const hasData = headlineItems(headline).some((item) => item.value > 0);

  const model = {
    path: WHERE_OKRA_IS_GROWING_PATH,
    title: WHERE_OKRA_IS_GROWING_TITLE,
    asOf,
    headline,
    byRegion,
    stories,
    links,
    jsonLd: [breadcrumbJsonLd(siteUrl), ...(hasData ? [datasetJsonLd(headline, asOf, siteUrl)] : [])],
  };

  return { ...model, fallbackHtml: renderFallbackHtml(model) };
}
