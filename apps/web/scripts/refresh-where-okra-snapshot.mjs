// Rewrites src/site/where-okra-is-growing-snapshot.mjs from the live public
// Okra API so /okra/where-okra-is-growing prerenders current numbers. Run it
// before a deploy and commit the result:
//
//   node apps/web/scripts/refresh-where-okra-snapshot.mjs
//
// Set OKRA_API_BASE to read from another environment. If either request fails
// or returns an unexpected shape, the existing snapshot is left untouched and
// the script exits non-zero.

import { rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCountedSubmission, redactPrivateDetails } from '../src/site/where-okra-is-growing.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const snapshotPath = join(__dirname, '..', 'src', 'site', 'where-okra-is-growing-snapshot.mjs');
const DEFAULT_API_BASE = 'https://api.oliviasgarden.org/okra';

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { 'X-Correlation-Id': 'where-okra-snapshot-refresh' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GET ${url} returned ${response.status}`);
  }
  return response.json();
}

const redactText = (value) => (typeof value === 'string' ? redactPrivateDetails(value) : null);

// Only what the page needs. Coordinates are deliberately left out so a grower's
// location is never committed to the repository or shipped in the bundle.
function toSnapshotSubmission(pin) {
  return {
    id: pin.id,
    contributor_name: redactText(pin.contributor_name),
    story_text: redactText(pin.story_text),
    country: pin.country ?? null,
    photo_urls: Array.isArray(pin.photo_urls) ? pin.photo_urls : [],
  };
}

export async function refreshSnapshot({
  apiBase = DEFAULT_API_BASE,
  outPath = snapshotPath,
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  const base = apiBase.replace(/\/+$/, '');
  const mapUrl = /\/okra$/i.test(base) ? base : `${base}/okra`;
  const [stats, pins] = await Promise.all([
    fetchJson(`${mapUrl}/stats`, fetchImpl),
    fetchJson(mapUrl, fetchImpl),
  ]);

  const countFields = ['total_pins', 'country_count', 'contributor_count', 'seed_packets_sent'];
  if (!countFields.every((field) => Number.isFinite(stats?.[field]))) {
    throw new Error('Unexpected stats response');
  }
  if (!Array.isArray(pins?.data)) {
    throw new Error('Unexpected pins response');
  }

  const snapshot = {
    asOf: now.toISOString().slice(0, 10),
    stats,
    // Filter before dropping coordinates, so 0,0 pins stay excluded.
    submissions: pins.data.filter(isCountedSubmission).map(toSnapshotSubmission),
  };
  const source = [
    '// Build-time snapshot for /okra/where-okra-is-growing. Regenerate before a',
    '// deploy with: node apps/web/scripts/refresh-where-okra-snapshot.mjs',
    '// Generated file: do not edit by hand.',
    '',
    `export const whereOkraIsGrowingSnapshot = ${JSON.stringify(snapshot, null, 2)};`,
    '',
  ].join('\n');

  // Write beside the target and rename, so a failed write can't truncate it.
  const temporaryPath = `${outPath}.tmp`;
  await writeFile(temporaryPath, source, 'utf8');
  await rename(temporaryPath, outPath);
  return snapshot;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  refreshSnapshot({ apiBase: process.env.OKRA_API_BASE || DEFAULT_API_BASE })
    .then((snapshot) => {
      console.log(`refresh-where-okra-snapshot: ${snapshot.stats.total_pins} gardens as of ${snapshot.asOf}`);
    })
    .catch((error) => {
      console.error('refresh-where-okra-snapshot failed; keeping the existing snapshot:', error);
      process.exit(1);
    });
}
