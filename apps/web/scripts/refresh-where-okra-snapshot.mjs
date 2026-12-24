// Rewrites src/site/where-okra-is-growing-snapshot.mjs from the live public
// Okra API (stats + approved pins). On any failure the existing snapshot is
// left untouched and the script exits non-zero.
//
// Usage: OKRA_API_BASE=https://<api>/okra node scripts/refresh-where-okra-snapshot.mjs
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const snapshotPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'site', 'where-okra-is-growing-snapshot.mjs');

async function getJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`${url} responded ${response.status}`);
  return response.json();
}

// Only the fields the page model needs; no email, raw location or ids.
function publicSubmission(pin) {
  return {
    id: String(pin.id ?? ''),
    contributor_name: pin.contributor_name ?? null,
    story_text: pin.story_text ?? null,
    privacy_mode: pin.privacy_mode ?? 'city',
    display_lat: pin.display_lat ?? null,
    display_lng: pin.display_lng ?? null,
    country: pin.country ?? null,
    photo_urls: Array.isArray(pin.photo_urls) ? pin.photo_urls : [],
  };
}

async function main() {
  const base = (process.env.OKRA_API_BASE ?? '').replace(/\/+$/, '');
  if (!base) throw new Error('Set OKRA_API_BASE to the public okra API base URL (ending in /okra)');
  const [stats, pins] = await Promise.all([getJson(`${base}/stats`), getJson(base)]);
  if (!stats || typeof stats.total_pins !== 'number') throw new Error('Unexpected stats response');
  const submissions = (Array.isArray(pins?.data) ? pins.data : []).map(publicSubmission);
  const snapshot = { asOf: new Date().toISOString().slice(0, 10), stats, submissions };
  const source = `// Build-time snapshot for /okra/where-okra-is-growing. Prerendered HTML uses
// these numbers; the page refreshes them in the browser.
// Regenerate before deploy: node scripts/refresh-where-okra-snapshot.mjs
export const whereOkraIsGrowingSnapshot = ${JSON.stringify(snapshot, null, 2)};
`;
  await writeFile(snapshotPath, source);
  console.log(`Snapshot updated: ${stats.total_pins} gardens, ${submissions.length} pins, as of ${snapshot.asOf}`);
}

main().catch((error) => {
  console.error(`Snapshot not updated (existing snapshot kept): ${error.message}`);
  process.exitCode = 1;
});
