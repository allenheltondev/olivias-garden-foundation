// Refresh src/site/where-okra-is-growing-snapshot.mjs from the live public
// Okra API. Usage: OKRA_API_BASE=https://.../okra node scripts/refresh-where-okra-snapshot.mjs
// On any failure the existing snapshot is left untouched and the script exits 1.

import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const snapshotPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'site', 'where-okra-is-growing-snapshot.mjs');
const base = (process.env.OKRA_API_BASE ?? 'https://oliviasgarden.org/api/okra').replace(/\/+$/, '');

async function getJson(path) {
  const res = await fetch(`${base}${path}`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path} responded ${res.status}`);
  return res.json();
}

// Keep only the public fields the page model reads. The public pins endpoint
// already applies each pin's privacy fuzzing; coordinates are dropped here too.
function toSnapshotSubmission(pin) {
  return {
    id: String(pin.id),
    contributor_name: pin.contributor_name ?? null,
    story_text: pin.story_text ?? null,
    privacy_mode: pin.privacy_mode ?? null,
    display_lat: pin.display_lat ?? null,
    display_lng: pin.display_lng ?? null,
    country: pin.country ?? null,
    photo_urls: Array.isArray(pin.photo_urls) ? pin.photo_urls : [],
  };
}

export async function buildSnapshot(now = new Date()) {
  const [stats, pins] = await Promise.all([getJson('/stats'), getJson('')]);
  if (!stats || typeof stats !== 'object' || !Array.isArray(pins?.data)) {
    throw new Error('Unexpected response shape from Okra API');
  }
  return {
    asOf: now.toISOString().slice(0, 10),
    stats: {
      total_pins: stats.total_pins ?? 0,
      country_count: stats.country_count ?? 0,
      contributor_count: stats.contributor_count ?? 0,
      seed_packets_sent: stats.seed_packets_sent ?? 0,
      by_region: Array.isArray(stats.by_region) ? stats.by_region : [],
    },
    submissions: pins.data.map(toSnapshotSubmission),
  };
}

export function renderSnapshotModule(snapshot) {
  return `// Build-time snapshot for /okra/where-okra-is-growing. Rewritten by
// scripts/refresh-where-okra-snapshot.mjs; refresh before deploying.
export const whereOkraIsGrowingSnapshot = ${JSON.stringify(snapshot, null, 2)};
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const snapshot = await buildSnapshot();
    await writeFile(snapshotPath, renderSnapshotModule(snapshot));
    console.log(`Snapshot refreshed (as of ${snapshot.asOf}).`);
  } catch (err) {
    console.error(`Snapshot refresh failed; keeping existing snapshot: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}
