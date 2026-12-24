// Refreshes src/site/where-okra-is-growing-snapshot.mjs from the live public
// Okra Project endpoints. Run before deploying:
//   OKRA_API_BASE=https://<api-host> node scripts/refresh-where-okra-snapshot.mjs
// If either request fails or returns an unexpected shape, the existing
// snapshot is left untouched and the script exits non-zero.

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const snapshotPath = fileURLToPath(new URL('../src/site/where-okra-is-growing-snapshot.mjs', import.meta.url));

async function fetchJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`${url} responded ${response.status}`);
  }
  return response.json();
}

// Keep only what the page model needs. Coordinates are deliberately dropped:
// the page never shows them, so the committed snapshot should not carry them.
export function toSnapshotSubmission(pin) {
  return {
    id: String(pin.id),
    contributor_name: pin.contributor_name ?? null,
    story_text: pin.story_text ?? null,
    country: pin.country ?? null,
    photo_urls: Array.isArray(pin.photo_urls) ? pin.photo_urls : [],
  };
}

export function renderSnapshotModule(snapshot) {
  return `// Build-time snapshot of public Okra Project numbers. Rewritten by
// scripts/refresh-where-okra-snapshot.mjs; refresh before deploying.
// Coordinates are intentionally not stored.

export const whereOkraIsGrowingSnapshot = ${JSON.stringify(snapshot, null, 2)};
`;
}

export async function refreshSnapshot({ apiBase, now = new Date() }) {
  const base = apiBase.replace(/\/+$/, '');
  const [stats, pins] = await Promise.all([fetchJson(`${base}/okra/stats`), fetchJson(`${base}/okra`)]);
  if (!stats || typeof stats.total_pins !== 'number' || !Array.isArray(pins?.data)) {
    throw new Error('Unexpected response shape from the Okra API');
  }
  return {
    asOf: now.toISOString().slice(0, 10),
    stats,
    submissions: pins.data.map(toSnapshotSubmission),
  };
}

async function main() {
  const apiBase = process.env.OKRA_API_BASE;
  if (!apiBase) {
    console.error('refresh-where-okra-snapshot: set OKRA_API_BASE to the public API origin. Snapshot unchanged.');
    process.exitCode = 1;
    return;
  }
  try {
    const snapshot = await refreshSnapshot({ apiBase });
    await writeFile(snapshotPath, renderSnapshotModule(snapshot), 'utf8');
    console.log(`refresh-where-okra-snapshot: wrote snapshot as of ${snapshot.asOf}.`);
  } catch (error) {
    console.error(`refresh-where-okra-snapshot: ${error instanceof Error ? error.message : error}. Snapshot unchanged.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
