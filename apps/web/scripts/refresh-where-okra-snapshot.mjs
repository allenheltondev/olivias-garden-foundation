// Rewrites src/site/where-okra-is-growing-snapshot.mjs from the live public
// endpoints, so the prerendered page carries current numbers.
//
//   npm run snapshot:where-okra -- https://<okra-api-base>
//
// The API base can also come from VITE_OKRA_API_BASE, as in deploy builds.
// `npm run build` runs this with --best-effort: with no absolute API base, or
// if anything fails, the existing snapshot is kept and the build carries on.

import { rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCountedSubmission, redactEmails } from '../src/site/where-okra-is-growing.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const snapshotPath = join(__dirname, '..', 'src', 'site', 'where-okra-is-growing-snapshot.mjs');
const TIMEOUT_MS = 15000;

/** Same /okra prefix rule as okraMapUrl in src/okra/api.ts. */
export function publicMapBase(apiBase) {
  const base = apiBase.replace(/\/+$/, '');
  return /\/okra$/i.test(base) ? base : `${base}/okra`;
}

async function fetchJson(fetchImpl, url) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return response.json();
}

/**
 * Only what the page reads is kept, since this file is committed and bundled:
 * no coordinates (the 0,0 placeholders are dropped here) and no email addresses.
 */
export function buildSnapshot(stats, pins, asOf) {
  const counts = ['total_pins', 'country_count', 'contributor_count', 'seed_packets_sent'];
  if (!counts.every((key) => Number.isFinite(stats?.[key]))) {
    throw new Error('Unexpected stats response');
  }
  if (!Array.isArray(pins?.data)) {
    throw new Error('Unexpected pins response');
  }
  const clean = (text) => (typeof text === 'string' ? redactEmails(text) : null);
  return {
    asOf,
    stats: {
      ...Object.fromEntries(counts.map((key) => [key, stats[key]])),
      by_region: (Array.isArray(stats.by_region) ? stats.by_region : [])
        .map((row) => ({ region: row.region, country: row.country, count: row.count })),
    },
    submissions: pins.data.filter(isCountedSubmission).map((pin) => ({
      id: pin.id,
      // An email used as a name is dropped, not redacted, so no story is credited to it.
      contributor_name: clean(pin.contributor_name) === pin.contributor_name ? pin.contributor_name : null,
      story_text: clean(pin.story_text),
      country: pin.country ?? null,
      photo_urls: Array.isArray(pin.photo_urls) ? pin.photo_urls : [],
    })),
  };
}

export function renderSnapshotModule(snapshot) {
  return [
    '// Build-time snapshot for /okra/where-okra-is-growing.',
    '// Rewritten by scripts/refresh-where-okra-snapshot.mjs; do not edit by hand.',
    '',
    `export const whereOkraIsGrowingSnapshot = ${JSON.stringify(snapshot, null, 2)};`,
    '',
  ].join('\n');
}

/** Fetches both endpoints, then replaces the file. Throws without touching it. */
export async function refreshSnapshot({ apiBase, outPath = snapshotPath, fetchImpl = fetch, asOf = new Date().toISOString().slice(0, 10) }) {
  const base = publicMapBase(apiBase);
  const [stats, pins] = await Promise.all([fetchJson(fetchImpl, `${base}/stats`), fetchJson(fetchImpl, base)]);
  const snapshot = buildSnapshot(stats, pins, asOf);
  await writeFile(`${outPath}.tmp`, renderSnapshotModule(snapshot), 'utf8');
  await rename(`${outPath}.tmp`, outPath);
  return snapshot;
}

async function main() {
  const args = process.argv.slice(2);
  const bestEffort = args.includes('--best-effort');
  const apiBase = args.find((arg) => !arg.startsWith('--')) ?? process.env.VITE_OKRA_API_BASE ?? '';
  try {
    if (!/^https?:\/\//i.test(apiBase)) {
      throw new Error('no absolute API base (pass one, or set VITE_OKRA_API_BASE)');
    }
    const snapshot = await refreshSnapshot({ apiBase });
    console.log(`refresh-where-okra-snapshot: ${snapshot.stats.total_pins} gardens as of ${snapshot.asOf}`);
  } catch (error) {
    console.warn(`refresh-where-okra-snapshot: kept the existing snapshot: ${error.message}`);
    if (!bestEffort) process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
