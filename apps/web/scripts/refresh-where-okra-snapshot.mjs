// Refresh the build-time snapshot for /okra/where-okra-is-growing.
//
// Fetches the live public stats and pins endpoints and rewrites
// src/site/where-okra-is-growing-snapshot.mjs. Run before deploy so the
// prerendered numbers are current. On any failure the existing snapshot file
// is left untouched, so a broken fetch can never wipe the last good numbers.
//
// Usage:
//   node apps/web/scripts/refresh-where-okra-snapshot.mjs
//
// Environment:
//   OKRA_API_BASE  - base URL of the okra API (default https://api.oliviasgarden.org)
//                    The public map endpoints live at <base>/okra and <base>/okra/stats.

import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const snapshotPath = join(__dirname, '..', 'src', 'site', 'where-okra-is-growing-snapshot.mjs');

const apiBase = (process.env.OKRA_API_BASE ?? 'https://api.oliviasgarden.org').replace(/\/+$/, '');
const publicMapPrefix = /\/okra$/i.test(apiBase) ? '' : '/okra';

async function fetchJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`GET ${url} failed: HTTP ${response.status}`);
  }
  return response.json();
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

async function main() {
  const [stats, pins] = await Promise.all([
    fetchJson(`${apiBase}${publicMapPrefix}/stats`),
    fetchJson(`${apiBase}${publicMapPrefix}/`),
  ]);

  const submissions = Array.isArray(pins?.data) ? pins.data : [];
  const snapshot = {
    asOf: todayIso(),
    stats: {
      total_pins: stats?.total_pins ?? 0,
      country_count: stats?.country_count ?? 0,
      contributor_count: stats?.contributor_count ?? 0,
      seed_packets_sent: stats?.seed_packets_sent ?? 0,
      ...(Array.isArray(stats?.by_region) ? { by_region: stats.by_region } : {}),
    },
    submissions: submissions.map((pin) => ({
      id: pin?.id,
      contributor_name: pin?.contributor_name ?? null,
      story_text: pin?.story_text ?? null,
      country: pin?.country ?? null,
      photo_urls: Array.isArray(pin?.photo_urls) ? pin.photo_urls : [],
      status: 'approved',
      // Coordinates are deliberately NOT written to the snapshot (keys
      // omitted, not null): the model never emits them, absent coordinates
      // coerce to NaN so these pins still count, and keeping them out of
      // the repo is one more guard against leaking grower locations.
    })),
  };

  const module = `// Build-time snapshot of the public Okra Project stats and pins that feed
// /okra/where-okra-is-growing. The prerendered HTML and the page's first
// render come from this snapshot; the browser then refreshes against the live
// public endpoints and rebuilds the model (a failed refresh keeps these
// numbers).
//
// Refresh with: node apps/web/scripts/refresh-where-okra-snapshot.mjs
// (run before deploy; the script leaves this file untouched on failure).
// Last refreshed: ${snapshot.asOf}
//
// Shape matches the model inputs in where-okra-is-growing.mjs:
//   stats       - GET /okra/stats shape (plus optional by_region)
//   submissions - public-pin shape from GET /okra
// Types live in where-okra-is-growing-snapshot.d.mts.

export const whereOkraIsGrowingSnapshot = ${JSON.stringify(snapshot, null, 2)};
`;

  await writeFile(snapshotPath, module, 'utf8');
  console.log(`refresh-where-okra-snapshot: wrote ${snapshotPath}`);
  console.log(`  asOf=${snapshot.asOf} pins=${snapshot.stats.total_pins} submissions=${snapshot.submissions.length}`);
}

main().catch((error) => {
  console.error('refresh-where-okra-snapshot failed; existing snapshot left untouched:', error instanceof Error ? error.message : error);
  process.exit(1);
});
