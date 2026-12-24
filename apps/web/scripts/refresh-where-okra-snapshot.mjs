// Refreshes the build-time snapshot for /okra/where-okra-is-growing (#425)
// from the live public Okra Project endpoints, then rewrites
// src/site/where-okra-is-growing-snapshot.mjs so the next build prerenders
// current numbers.
//
// Usage:
//   node apps/web/scripts/refresh-where-okra-snapshot.mjs
//
// Environment:
//   OKRA_API_BASE (or VITE_OKRA_API_BASE) - API origin, e.g.
//     https://api.oliviasgarden.org. Defaults to the production origin.
//     A base already ending in /okra is used as-is (custom-domain style).
//
// Failure handling: both endpoints must respond with the expected shapes
// before anything is written. The new snapshot is written to a temp file and
// renamed into place, so a failed or interrupted run leaves the existing
// snapshot untouched.

import { rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const snapshotPath = join(__dirname, '..', 'src', 'site', 'where-okra-is-growing-snapshot.mjs');

const DEFAULT_API_BASE = 'https://api.oliviasgarden.org';

function okraMapUrl(base, path) {
  const trimmed = base.replace(/\/+$/, '');
  const prefix = /\/okra$/i.test(trimmed) ? '' : '/okra';
  return `${trimmed}${prefix}${path}`;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { 'x-correlation-id': `refresh-where-okra-snapshot-${Date.now()}` },
  });
  if (!response.ok) {
    throw new Error(`GET ${url} returned ${response.status}`);
  }
  return response.json();
}

function buildSnapshotModule({ asOf, stats, submissions }) {
  return `// Build-time snapshot of the public Okra Project numbers for
// /okra/where-okra-is-growing (#425).
//
// GENERATED FILE — do not edit by hand. Regenerate with:
//
//   node apps/web/scripts/refresh-where-okra-snapshot.mjs
//
// The prerendered HTML and the page's first render are built from this
// snapshot so crawlers and no-JS readers see real numbers; the browser then
// refreshes from the live public endpoints and keeps these numbers when the
// refresh fails. Types live in where-okra-is-growing-snapshot.d.mts.

export const whereOkraIsGrowingSnapshot = ${JSON.stringify({ asOf, stats, submissions }, null, 2)};
`;
}

async function main() {
  const base = (process.env.OKRA_API_BASE ?? process.env.VITE_OKRA_API_BASE ?? DEFAULT_API_BASE).trim();
  if (!base) {
    throw new Error('OKRA_API_BASE is empty');
  }

  const [stats, pins] = await Promise.all([
    fetchJson(okraMapUrl(base, '/stats')),
    fetchJson(okraMapUrl(base, '')),
  ]);

  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) {
    throw new Error('GET /okra/stats did not return an object');
  }
  const submissions = Array.isArray(pins?.data) ? pins.data : null;
  if (!submissions) {
    throw new Error('GET /okra did not return a data array');
  }

  const asOf = new Date().toISOString().slice(0, 10);
  const snapshot = {
    asOf,
    stats: {
      total_pins: stats.total_pins ?? 0,
      country_count: stats.country_count ?? 0,
      contributor_count: stats.contributor_count ?? 0,
      seed_packets_sent: stats.seed_packets_sent ?? 0,
      ...(Array.isArray(stats.by_region) ? { by_region: stats.by_region } : {}),
    },
    // Keep only the public-pin fields the page model reads. Coordinates are
    // retained solely for the zero-sentinel test; the model never emits them.
    submissions: submissions.map((pin) => ({
      id: pin.id,
      contributor_name: pin.contributor_name ?? null,
      story_text: pin.story_text ?? null,
      privacy_mode: pin.privacy_mode,
      display_lat: pin.display_lat,
      display_lng: pin.display_lng,
      country: pin.country ?? null,
      photo_urls: Array.isArray(pin.photo_urls) ? pin.photo_urls : [],
      ...(pin.status !== undefined ? { status: pin.status } : {}),
    })),
  };

  const tempPath = `${snapshotPath}.tmp`;
  await writeFile(tempPath, buildSnapshotModule(snapshot), 'utf8');
  await rename(tempPath, snapshotPath);

  console.log(
    `refresh-where-okra-snapshot: wrote ${snapshotPath} (as of ${asOf}, ` +
      `${snapshot.stats.total_pins} pins, ${submissions.length} public submissions)`,
  );
}

main().catch((error) => {
  console.error('refresh-where-okra-snapshot failed; existing snapshot left untouched:', error.message);
  process.exit(1);
});
