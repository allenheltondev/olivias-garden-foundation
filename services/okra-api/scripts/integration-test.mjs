import crypto from 'node:crypto';
import { createHttpClient } from './integration/http-client.mjs';
import { createReporter } from './integration/reporter.mjs';
import { poll, PollTimeoutError } from './integration/poll.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { createDbClient } from './db-client.mjs';
import { normalizeName } from '../src/services/normalize-text.mjs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Load all fixture images from img/ folder
const CONTENT_TYPE_MAP = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const imgDir = join(__dirname, 'integration', 'img');
const fixtureImages = readdirSync(imgDir)
  .filter((f) => Object.keys(CONTENT_TYPE_MAP).includes(extname(f).toLowerCase()))
  .map((f) => ({
    name: f,
    buffer: readFileSync(join(imgDir, f)),
    contentType: CONTENT_TYPE_MAP[extname(f).toLowerCase()]
  }));

if (fixtureImages.length === 0) {
  console.error('No fixture images found in services/okra-api/scripts/integration/img/');
  process.exit(1);
}

/** Pick a random subset of 1..N images from the fixture pool */
function pickRandomImages() {
  const count = 1 + Math.floor(Math.random() * fixtureImages.length);
  const shuffled = [...fixtureImages].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

function buildQuery(path, params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) {
      query.set(key, String(value));
    }
  }
  const queryString = query.toString();
  return queryString ? `${path}?${queryString}` : path;
}

// --- Environment variable validation ---

const REQUIRED_ENV_VARS = [
  'API_BASE_URL',
  'ADMIN_API_BASE_URL',
  'ADMIN_TOKEN'
];

function validateEnv() {
  const missing = REQUIRED_ENV_VARS.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.error(`Missing required environment variable(s): ${missing.join(', ')}`);
    console.error('All of the following must be set:');
    for (const name of REQUIRED_ENV_VARS) {
      console.error(`  ${name}=${process.env[name] ? '✓ set' : '✗ MISSING'}`);
    }
    process.exit(1);
  }
}

// --- Main runner ---

async function run() {
  // 1. Validate env vars
  validateEnv();

  // 2. Generate Run_Prefix and print it
  const runPrefix = `ci-${crypto.randomUUID().slice(0, 8)}`;
  console.log(`\nRun_Prefix: ${runPrefix}\n`);
  // The API title-cases names on write ("[ci-ab12cd34]" becomes "[ci-Ab12cd34]"), so
  // every name this script sends or looks for uses the normalized form. (It
  // still starts with "[ci-", which is what the cleanup scans match on.)
  const namePrefix = normalizeName(`[${runPrefix}]`);

  // 3. Use pre-generated admin token
  const adminToken = process.env.ADMIN_TOKEN;
  console.log('=== Admin Token ===');
  console.log('  ✓ Using pre-generated admin token from ADMIN_TOKEN env var');

  // 4. Create HTTP clients
  const publicApi = createHttpClient(process.env.API_BASE_URL);
  const adminApi = createHttpClient(process.env.ADMIN_API_BASE_URL, {
    Authorization: `Bearer ${adminToken}`
  });

  // 5. Create reporter
  const reporter = createReporter(runPrefix);

  // Track scenario artifacts for admin listing checks
  let approvalSubmissionId = null;
  let denialSubmissionId = null;
  // Track all created photo IDs for cleanup
  const createdPhotoIds = [];

  async function findAdminSubmission({ status, submissionId, requirePhotos = false, maxPages = 20 }) {
    let cursor = null;
    let pages = 0;
    let lastResult = null;

    do {
      pages += 1;
      const res = await adminApi.request(buildQuery('/submissions', {
        status,
        limit: 100,
        cursor
      }));
      lastResult = res;

      if (!Array.isArray(res.json?.data)) {
        return { status: res.status, json: res.json, found: false, pages };
      }

      const found = res.json.data.some(
        (s) => s.id === submissionId && (!requirePhotos || s.has_photos === true)
      );
      if (found) {
        return { status: res.status, json: res.json, found: true, pages };
      }

      cursor = res.json.cursor ?? null;
    } while (cursor && pages < maxPages);

    return { status: lastResult?.status, json: lastResult?.json, found: false, pages };
  }

  /**
   * Clean up test data.
   *
   * The admin submissions listing is paginated at 100 items; once stale
   * CI submissions pile up past that limit the polling checks time out
   * before the new submission ever shows up. We run against a dedicated
   * staging environment with no human traffic, so the safe fix is to
   * vacuum every row this test suite could have created — both the current
   * run (by runPrefix) and any historical CI runs (by the shared
   * `[ci-*]` contributor_name prefix or the `@okra-test.local` email
   * domain this script uses exclusively).
   */
  async function cleanup() {
    if (!process.env.DATABASE_URL) {
      console.log('\n=== Cleanup skipped (no DATABASE_URL) ===');
      return;
    }
    console.log('\n=== Cleanup ===');
    const db = await createDbClient();
    await db.connect();
    try {
      const subRes = await db.query(
        `SELECT id FROM submissions
          WHERE contributor_name LIKE '[ci-%]%'
             OR contributor_email LIKE '%@okra-test.local'`
      );
      const subIds = subRes.rows.map((r) => r.id);

      if (subIds.length > 0) {
        // Delete reviews, photos, then submissions (FK order)
        await db.query(`DELETE FROM submission_reviews WHERE submission_id = ANY($1)`, [subIds]);
        await db.query(`DELETE FROM submission_photos WHERE submission_id = ANY($1)`, [subIds]);
        await db.query(`DELETE FROM submissions WHERE id = ANY($1)`, [subIds]);
        console.log(`  ✓ Deleted ${subIds.length} submission(s) and associated records (current + historical CI runs)`);
      }

      // Clean up any orphaned photo staging rows from this run
      if (createdPhotoIds.length > 0) {
        const photoRes = await db.query(
          `DELETE FROM submission_photos WHERE id = ANY($1) RETURNING id`,
          [createdPhotoIds]
        );
        if (photoRes.rowCount > 0) {
          console.log(`  ✓ Deleted ${photoRes.rowCount} orphaned photo(s)`);
        }
      }

      if (subIds.length === 0 && createdPhotoIds.length === 0) {
        console.log('  ✓ Nothing to clean up');
      }
    } catch (err) {
      console.error(`  ✗ Cleanup failed: ${err.message}`);
    } finally {
      await db.end();
    }

    // Seed request cleanup (DynamoDB) — remove every CI-origin row we can
    // identify by the shared `[ci-*]` name prefix or the dedicated
    // `@okra-test.local` email domain, not just rows tagged with the
    // current runPrefix. Paginates through the whole table.
    const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
    if (!tableName) {
      return;
    }
    try {
      const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
      let deleted = 0;
      let ExclusiveStartKey;
      do {
        const scanRes = await ddb.send(new ScanCommand({
          TableName: tableName,
          FilterExpression: 'begins_with(#name, :ciPrefix) OR contains(#email, :emailDomain)',
          ExpressionAttributeNames: { '#name': 'name', '#email': 'email' },
          ExpressionAttributeValues: {
            ':ciPrefix': '[ci-',
            ':emailDomain': '@okra-test.local'
          },
          ExclusiveStartKey
        }));
        for (const item of scanRes.Items ?? []) {
          await ddb.send(new DeleteCommand({ TableName: tableName, Key: { requestId: item.requestId } }));
          deleted += 1;
        }
        ExclusiveStartKey = scanRes.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      if (deleted > 0) {
        console.log(`  ✓ Deleted ${deleted} seed request(s) from DynamoDB (current + historical CI runs)`);
      }
    } catch (err) {
      console.error(`  ✗ Seed request cleanup failed: ${err.message}`);
    }
  }

  // Pre-run cleanup so this invocation isn't blocked by accumulated CI data
  // from prior runs (admin queue listings are capped at 100 items — stale
  // pending_review rows starve out the new submission the test creates).
  await cleanup();

  // --- Public endpoint checks (Task 3.2) ---
  console.log('\n=== Public Endpoint Checks ===');
  {
    const res = await publicApi.request('/okra');
    reporter.assert('public', res.status === 200, `GET /okra returns 200 (got ${res.status})`, res.json);
    reporter.assert('public', res.json?.total_count !== undefined, 'GET /okra has total_count', res.json);
    reporter.assert('public', res.json?.data !== undefined, 'GET /okra has data', res.json);
  }
  {
    const res = await publicApi.request('/okra/stats');
    reporter.assert('public', res.status === 200, `GET /okra/stats returns 200 (got ${res.status})`, res.json);
    reporter.assert('public', res.json?.total_pins !== undefined, 'GET /okra/stats has total_pins', res.json);
    reporter.assert('public', res.json?.country_count !== undefined, 'GET /okra/stats has country_count', res.json);
    reporter.assert('public', res.json?.contributor_count !== undefined, 'GET /okra/stats has contributor_count', res.json);
  }

  // --- Auth boundary checks (Task 3.3) ---
  console.log('\n=== Auth Boundary Checks ===');
  {
    const noAuthAdmin = createHttpClient(process.env.ADMIN_API_BASE_URL);
    const badTokenAdmin = createHttpClient(process.env.ADMIN_API_BASE_URL, {
      Authorization: 'Bearer invalid-token-value'
    });
    const dummyId = '00000000-0000-0000-0000-000000000000';

    // No auth → 401
    {
      const res = await noAuthAdmin.request('/submissions');
      reporter.assert('auth-boundary', res.status === 401, `GET /admin/submissions without auth returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await noAuthAdmin.request(`/submissions/${dummyId}/statuses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'approved' }) });
      reporter.assert('auth-boundary', res.status === 401, `POST /admin/submissions/:id/statuses without auth returns 401 (got ${res.status})`, res.json);
    }

    // Invalid token → 401
    {
      const res = await badTokenAdmin.request('/submissions');
      reporter.assert('auth-boundary', res.status === 401, `GET /admin/submissions with invalid token returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await badTokenAdmin.request(`/submissions/${dummyId}/statuses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'approved' }) });
      reporter.assert('auth-boundary', res.status === 401, `POST /admin/submissions/:id/statuses with invalid token returns 401 (got ${res.status})`, res.json);
    }

    // Admin-only seed-request and stats routes require auth too.
    {
      const res = await noAuthAdmin.request('/stats');
      reporter.assert('auth-boundary', res.status === 401, `GET /admin/stats without auth returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await badTokenAdmin.request('/stats');
      reporter.assert('auth-boundary', res.status === 401, `GET /admin/stats with invalid token returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await noAuthAdmin.request('/requests?status=open');
      reporter.assert('auth-boundary', res.status === 401, `GET /admin/requests without auth returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await badTokenAdmin.request('/requests?status=open');
      reporter.assert('auth-boundary', res.status === 401, `GET /admin/requests with invalid token returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await noAuthAdmin.request(`/requests/${dummyId}/statuses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'handled' }) });
      reporter.assert('auth-boundary', res.status === 401, `POST /admin/requests/:id/statuses without auth returns 401 (got ${res.status})`, res.json);
    }
    {
      const res = await noAuthAdmin.request(`/requests/${dummyId}/map-pin`, { method: 'DELETE' });
      reporter.assert('auth-boundary', res.status === 401, `DELETE /admin/requests/:id/map-pin without auth returns 401 (got ${res.status})`, res.json);
    }
  }

  // --- Approval Scenario (Task 3.4) ---
  console.log('\n=== Approval Scenario ===');
  try {
    // Step 1 & 2: Upload a random selection of fixture images
    const approvalImages = pickRandomImages();
    console.log(`  Using ${approvalImages.length} image(s): ${approvalImages.map((i) => i.name).join(', ')}`);
    const approvalPhotoIds = [];

    for (const img of approvalImages) {
      const photoRes = await publicApi.request('/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentType: img.contentType, fileName: img.name })
      });
      reporter.assert('approval', photoRes.status === 201, `POST /photos returns 201 for ${img.name} (got ${photoRes.status})`, photoRes.json);
      const { photoId, uploadUrl } = photoRes.json ?? {};
      reporter.assert('approval', !!photoId, `POST /photos returns photoId for ${img.name}`, photoRes.json);
      reporter.assert('approval', !!uploadUrl, `POST /photos returns uploadUrl for ${img.name}`, photoRes.json);

      const uploadRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': img.contentType },
        body: img.buffer
      });
      reporter.assert('approval', uploadRes.status >= 200 && uploadRes.status < 300, `PUT upload ${img.name} returns 2xx (got ${uploadRes.status})`);
      approvalPhotoIds.push(photoId);
      createdPhotoIds.push(photoId);
    }

    // Step 3: Create submission
    const subRes = await publicApi.request('/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        photoIds: approvalPhotoIds,
        contributorName: `${namePrefix} Approval Test Grower`,
        contributorEmail: 'approval-test@okra-test.local',
        rawLocationText: 'Integration Test Location',
        displayLat: 33.749,
        displayLng: -84.388,
        storyText: 'Integration test approval scenario',
        privacyMode: 'exact'
      })
    });
    reporter.assert('approval', subRes.status === 201, `POST /submissions returns 201 (got ${subRes.status})`, subRes.json);
    approvalSubmissionId = subRes.json?.submissionId ?? null;
    reporter.assert('approval', !!approvalSubmissionId, 'POST /submissions returns submissionId', subRes.json);
    reporter.assert('approval', subRes.json?.status === 'pending_review', `POST /submissions status is pending_review (got ${subRes.json?.status})`, subRes.json);

    // Step 4: Poll pending_review listing until submission appears with has_photos: true
    console.log('  Polling pending_review listing for approval submission...');
    const queueResult = await poll({
      fn: () => findAdminSubmission({
        status: 'pending_review',
        submissionId: approvalSubmissionId,
        requirePhotos: true
      }),
      until: (res) => res.found,
      intervalMs: 2000,
      timeoutMs: 60000,
      label: `pending_review listing for approval submission ${approvalSubmissionId}`
    });
    reporter.pass('approval', `Submission ${approvalSubmissionId} appeared in pending_review listing with has_photos: true (${queueResult.result.pages} page(s), ${queueResult.attempts} attempts, ${queueResult.elapsedMs}ms)`);

    // Step 5: Approve the submission
    const approveRes = await adminApi.request(`/submissions/${approvalSubmissionId}/statuses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' })
    });
    reporter.assert('approval', approveRes.json?.status === 'approved', `POST approve returns status=approved (got ${approveRes.json?.status})`, approveRes.json);
    reporter.assert('approval', approveRes.json?.reviewed_at != null, `POST approve returns non-null reviewed_at (got ${approveRes.json?.reviewed_at})`, approveRes.json);

    // Step 6: Poll /okra until approved submission appears in public map data
    console.log('  Polling /okra for approved submission...');
    const okraResult = await poll({
      fn: () => publicApi.request('/okra'),
      until: (res) => {
        if (!Array.isArray(res.json?.data)) return false;
        return res.json.data.some(
          (pin) => pin.id === approvalSubmissionId || (pin.contributor_name && pin.contributor_name.includes(runPrefix))
        );
      },
      intervalMs: 2000,
      timeoutMs: 60000,
      label: `okra map for approved submission ${approvalSubmissionId}`
    });
    reporter.pass('approval', `Approved submission ${approvalSubmissionId} appeared in /okra (${okraResult.attempts} attempts, ${okraResult.elapsedMs}ms)`);
  } catch (err) {
    if (err instanceof PollTimeoutError) {
      reporter.fail('approval', `Poll timeout: ${err.message}`, err.lastResult?.json ?? err.lastResult);
    } else {
      reporter.fail('approval', `Approval scenario error: ${err.message}`);
    }
    console.error('Approval scenario failed:', err.message);
  }

  // --- Denial Scenario (Task 3.5) ---
  console.log('\n=== Denial Scenario ===');
  try {
    // Step 1 & 2: Upload a random selection of fixture images
    const denialImages = pickRandomImages();
    console.log(`  Using ${denialImages.length} image(s): ${denialImages.map((i) => i.name).join(', ')}`);
    const denialPhotoIds = [];

    for (const img of denialImages) {
      const photoRes = await publicApi.request('/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentType: img.contentType, fileName: img.name })
      });
      reporter.assert('denial', photoRes.status === 201, `POST /photos returns 201 for ${img.name} (got ${photoRes.status})`, photoRes.json);
      const { photoId, uploadUrl } = photoRes.json ?? {};
      reporter.assert('denial', !!photoId, `POST /photos returns photoId for ${img.name}`, photoRes.json);
      reporter.assert('denial', !!uploadUrl, `POST /photos returns uploadUrl for ${img.name}`, photoRes.json);

      const uploadRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': img.contentType },
        body: img.buffer
      });
      reporter.assert('denial', uploadRes.status >= 200 && uploadRes.status < 300, `PUT upload ${img.name} returns 2xx (got ${uploadRes.status})`);
      denialPhotoIds.push(photoId);
      createdPhotoIds.push(photoId);
    }

    // Step 3: Create submission
    const subRes = await publicApi.request('/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        photoIds: denialPhotoIds,
        contributorName: `${namePrefix} Denial Test Grower`,
        contributorEmail: 'denial-test@okra-test.local',
        rawLocationText: 'Integration Test Location',
        displayLat: 34.052,
        displayLng: -118.244,
        storyText: 'Integration test denial scenario',
        privacyMode: 'exact'
      })
    });
    reporter.assert('denial', subRes.status === 201, `POST /submissions returns 201 (got ${subRes.status})`, subRes.json);
    denialSubmissionId = subRes.json?.submissionId ?? null;
    reporter.assert('denial', !!denialSubmissionId, 'POST /submissions returns submissionId', subRes.json);

    // Step 4: Poll pending_review listing until submission appears with has_photos: true
    console.log('  Polling pending_review listing for denial submission...');
    const queueResult = await poll({
      fn: () => findAdminSubmission({
        status: 'pending_review',
        submissionId: denialSubmissionId,
        requirePhotos: true
      }),
      until: (res) => res.found,
      intervalMs: 2000,
      timeoutMs: 60000,
      label: `pending_review listing for denial submission ${denialSubmissionId}`
    });
    reporter.pass('denial', `Submission ${denialSubmissionId} appeared in pending_review listing with has_photos: true (${queueResult.result.pages} page(s), ${queueResult.attempts} attempts, ${queueResult.elapsedMs}ms)`);

    // Step 5: Deny the submission
    const denyRes = await adminApi.request(`/submissions/${denialSubmissionId}/statuses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'denied', reason: 'spam' })
    });
    reporter.assert('denial', denyRes.json?.status === 'denied', `POST deny returns status=denied (got ${denyRes.json?.status})`, denyRes.json);
    reporter.assert('denial', denyRes.json?.reviewed_at != null, `POST deny returns non-null reviewed_at (got ${denyRes.json?.reviewed_at})`, denyRes.json);

    // Step 6: Poll /okra until denied submission is confirmed absent from public map data
    console.log('  Polling /okra to confirm denied submission is absent...');
    const okraResult = await poll({
      fn: () => publicApi.request('/okra'),
      until: (res) => {
        if (!Array.isArray(res.json?.data)) return false;
        return !res.json.data.some(
          (pin) => pin.id === denialSubmissionId || (pin.contributor_name && pin.contributor_name.includes(runPrefix) && pin.contributor_name.includes('Denial'))
        );
      },
      intervalMs: 2000,
      timeoutMs: 60000,
      label: `okra map for denied submission ${denialSubmissionId}`
    });
    reporter.pass('denial', `Denied submission ${denialSubmissionId} confirmed absent from /okra (${okraResult.attempts} attempts, ${okraResult.elapsedMs}ms)`);
  } catch (err) {
    if (err instanceof PollTimeoutError) {
      reporter.fail('denial', `Poll timeout: ${err.message}`, err.lastResult?.json ?? err.lastResult);
    } else {
      reporter.fail('denial', `Denial scenario error: ${err.message}`);
    }
    console.error('Denial scenario failed:', err.message);
  }

  // --- Seed Request Scenario ---
  console.log('\n=== Seed Request Scenario ===');
  try {
    const idempotencyKey = crypto.randomUUID();
    const mailPayload = {
      name: `${namePrefix} Seed Request Tester`,
      email: `seed-request+${runPrefix}@okra-test.local`,
      fulfillmentMethod: 'mail',
      shippingAddress: {
        line1: '100 Garden Lane',
        city: 'Austin',
        region: 'TX',
        postalCode: '73301',
        country: 'US'
      }
    };

    // The CI identity may have consumed the offer on an earlier run.
    {
      const path = '/me/first-garden/seed-offer';
      const claim = (key, suffix = '') => publicApi.request(path + suffix, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + adminToken, 'Idempotency-Key': key, 'X-Correlation-Id': key }
      });
      // A new GSI can still be backfilling after CloudFormation finishes.
      const { result: first } = await poll({
        fn: () => claim(idempotencyKey), until: res => res.status !== 503,
        intervalMs: 5000, timeoutMs: 120000, label: 'Seed offer index readiness'
      });
      const retry = await claim(idempotencyKey);
      if (first.json?.decision !== 'hidden') {
        const receipt = await claim(idempotencyKey, '/presented');
        reporter.assert('seed-request', receipt.status === 200 && receipt.json?.decision === 'hidden',
          'Presentation receipt consumes the invitation');
      }
      const resumed = await claim(crypto.randomUUID());
      reporter.assert('seed-request', first.status === 200 && Object.keys(first.json ?? {}).length === 1 &&
        ['offer', 'requested', 'hidden'].includes(first.json?.decision) &&
        first.headers.get('x-correlation-id') === idempotencyKey, 'Seed offer returns only a correlated decision');
      reporter.assert('seed-request', retry.status === 200 && (retry.json?.decision === first.json?.decision ||
        (first.json?.decision === 'offer' && retry.json?.decision === 'requested')),
        'Seed offer retry refreshes request history');
      reporter.assert('seed-request', resumed.status === 200 && resumed.json?.decision === 'hidden',
        'A new turn never repeats the seed invitation');
    }

    // 1. Missing Idempotency-Key → 400
    {
      const res = await publicApi.request('/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mailPayload)
      });
      reporter.assert('seed-request', res.status === 400, `POST /requests without Idempotency-Key returns 400 (got ${res.status})`, res.json);
      reporter.assert('seed-request', res.json?.error === 'MissingIdempotencyKey', 'error code is MissingIdempotencyKey', res.json);
    }

    // 2. Unsupported country → 422
    {
      const badCountry = { ...mailPayload, shippingAddress: { ...mailPayload.shippingAddress, country: 'GB' } };
      const res = await publicApi.request('/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(badCountry)
      });
      reporter.assert('seed-request', res.status === 422, `POST /requests with unsupported country returns 422 (got ${res.status})`, res.json);
    }

    // 3. Happy path — US mail request → 201
    const firstRes = await publicApi.request('/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(mailPayload)
    });
    reporter.assert('seed-request', firstRes.status === 201, `POST /requests returns 201 (got ${firstRes.status})`, firstRes.json);
    const firstRequestId = firstRes.json?.requestId ?? null;
    reporter.assert('seed-request', !!firstRequestId, 'POST /requests returns requestId', firstRes.json);

    // 4. Replaying same Idempotency-Key → same requestId (cached by Powertools)
    const replayRes = await publicApi.request('/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(mailPayload)
    });
    reporter.assert('seed-request', replayRes.status === 201, `Replay returns 201 (got ${replayRes.status})`, replayRes.json);
    reporter.assert('seed-request', replayRes.json?.requestId === firstRequestId, `Replay returns cached requestId (got ${replayRes.json?.requestId}, expected ${firstRequestId})`, replayRes.json);

    // 5. In-person exchange → 422 (local pickup is unavailable)
    {
      const inPersonPayload = {
        name: `${namePrefix} In-Person Tester`,
        email: `seed-request-inperson+${runPrefix}@okra-test.local`,
        fulfillmentMethod: 'in_person',
        visitDetails: { approximateDate: 'next spring', notes: 'Integration run' }
      };
      const res = await publicApi.request('/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(inPersonPayload)
      });
      reporter.assert('seed-request', res.status === 422, `In-person POST /requests returns 422 (got ${res.status})`, res.json);
      reporter.assert('seed-request', res.json?.message?.includes('Local pickup is unavailable'), 'In-person rejection says pickup is unavailable', res.json);
    }
  } catch (err) {
    reporter.fail('seed-request', `Seed request scenario error: ${err.message}`);
    console.error('Seed request scenario failed:', err.message);
  }

  // --- Admin Stats Check ---
  // Exercises GET /admin/stats contract. The underlying counts depend on the
  // test environment's data, so we validate shape and types rather than exact
  // numbers — userCount and pendingOkraCount may be null when Cognito or
  // postgres are unavailable, openSeedRequestCount should always be a number.
  console.log('\n=== Admin Stats Check ===');
  try {
    const res = await adminApi.request('/stats');
    reporter.assert('admin-stats', res.status === 200, `GET /admin/stats returns 200 (got ${res.status})`, res.json);
    const body = res.json ?? {};

    reporter.assert('admin-stats', 'userCount' in body, 'GET /admin/stats has userCount key', body);
    reporter.assert('admin-stats',
      body.userCount === null || typeof body.userCount === 'number',
      `userCount is number or null (got ${typeof body.userCount})`, body);

    reporter.assert('admin-stats', 'openSeedRequestCount' in body, 'GET /admin/stats has openSeedRequestCount key', body);
    reporter.assert('admin-stats',
      typeof body.openSeedRequestCount === 'number' && body.openSeedRequestCount >= 0,
      `openSeedRequestCount is a non-negative number (got ${body.openSeedRequestCount})`, body);

    reporter.assert('admin-stats', 'pendingOkraCount' in body, 'GET /admin/stats has pendingOkraCount key', body);
    reporter.assert('admin-stats',
      body.pendingOkraCount === null || (typeof body.pendingOkraCount === 'number' && body.pendingOkraCount >= 0),
      `pendingOkraCount is a non-negative number or null (got ${body.pendingOkraCount})`, body);
  } catch (err) {
    reporter.fail('admin-stats', `Admin stats check error: ${err.message}`);
    console.error('Admin stats check failed:', err.message);
  }

  // --- Admin Seed Request Scenario ---
  // Creates a tagged seed request via the public API, then drives the admin
  // seed-request endpoints through the full lifecycle: list → mark handled →
  // confirm disappearance → replay guard.
  console.log('\n=== Admin Seed Request Scenario ===');
  try {
    const adminSeedKey = crypto.randomUUID();
    const taggedName = `${namePrefix} Admin Queue Tester`;
    const createRes = await publicApi.request('/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': adminSeedKey },
      body: JSON.stringify({
        name: taggedName,
        email: `admin-queue+${runPrefix}@okra-test.local`,
        fulfillmentMethod: 'mail',
        shippingAddress: { line1: '1 Integration Way', city: 'McKinney', region: 'TX', postalCode: '75069', country: 'US' }
      })
    });
    reporter.assert('admin-seed-request', createRes.status === 201, `POST /requests returns 201 (got ${createRes.status})`, createRes.json);
    const adminSeedRequestId = createRes.json?.requestId ?? null;
    reporter.assert('admin-seed-request', !!adminSeedRequestId, 'POST /requests returns requestId', createRes.json);

    if (adminSeedRequestId) {
      // Poll admin review queue until the seed request appears.
      console.log('  Polling /admin/requests?status=open for new seed request...');
      let matchedItem = null;
      const queueResult = await poll({
        fn: () => adminApi.request('/requests?status=open'),
        until: (res) => {
          if (!Array.isArray(res.json?.data)) return false;
          matchedItem = res.json.data.find((item) => item.id === adminSeedRequestId);
          return !!matchedItem;
        },
        intervalMs: 2000,
        timeoutMs: 30000,
        label: `admin review queue for seed request ${adminSeedRequestId}`
      });
      reporter.pass('admin-seed-request', `Seed request ${adminSeedRequestId} appeared in admin review queue (${queueResult.attempts} attempts, ${queueResult.elapsedMs}ms)`);

      // Shape checks on the listed item.
      reporter.assert('admin-seed-request', matchedItem?.id === adminSeedRequestId, 'listed item id matches created requestId', matchedItem);
      reporter.assert('admin-seed-request', matchedItem?.name === taggedName, `listed item name equals "${taggedName}" (got "${matchedItem?.name}")`, matchedItem);
      reporter.assert('admin-seed-request', matchedItem?.fulfillmentMethod === 'mail', `listed item fulfillmentMethod is mail (got ${matchedItem?.fulfillmentMethod})`, matchedItem);
      reporter.assert('admin-seed-request',
        matchedItem?.requestStatus === 'open' || matchedItem?.requestStatus === undefined,
        `listed item requestStatus is open or unset (got ${matchedItem?.requestStatus})`, matchedItem);
      reporter.assert('admin-seed-request',
        typeof matchedItem?.createdAt === 'string' && matchedItem.createdAt.length > 0,
        `listed item has a non-empty createdAt string (got ${matchedItem?.createdAt})`, matchedItem);

      // Invalid status rejected with 400.
      const invalidStatusRes = await adminApi.request(`/requests/${adminSeedRequestId}/statuses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'approved' })
      });
      reporter.assert('admin-seed-request', invalidStatusRes.status === 400, `POST /admin/requests/:id/statuses with status=approved returns 400 (got ${invalidStatusRes.status})`, invalidStatusRes.json);

      // Happy path: mark as handled.
      const handleRes = await adminApi.request(`/requests/${adminSeedRequestId}/statuses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'handled', review_notes: 'integration-handled' })
      });
      reporter.assert('admin-seed-request', handleRes.status === 200, `POST /admin/requests/:id/statuses returns 200 (got ${handleRes.status})`, handleRes.json);
      reporter.assert('admin-seed-request', handleRes.json?.id === adminSeedRequestId, 'mark-handled response id matches requestId', handleRes.json);
      reporter.assert('admin-seed-request', handleRes.json?.requestStatus === 'handled', `mark-handled response requestStatus=handled (got ${handleRes.json?.requestStatus})`, handleRes.json);
      reporter.assert('admin-seed-request', typeof handleRes.json?.handledAt === 'string' && handleRes.json.handledAt.length > 0, 'mark-handled response has handledAt timestamp', handleRes.json);
      reporter.assert('admin-seed-request', typeof handleRes.json?.handledByCognitoSub === 'string' && handleRes.json.handledByCognitoSub.length > 0, 'mark-handled response has handledByCognitoSub', handleRes.json);

      // Replay should be rejected — the conditional update guards against it.
      const replayRes = await adminApi.request(`/requests/${adminSeedRequestId}/statuses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'handled' })
      });
      reporter.assert('admin-seed-request', replayRes.status === 409 || replayRes.status === 404,
        `replay POST /admin/requests/:id/statuses returns 409 or 404 (got ${replayRes.status})`, replayRes.json);

      // Poll until the request disappears from the review queue.
      console.log('  Polling /admin/requests?status=open until handled request is gone...');
      const goneResult = await poll({
        fn: () => adminApi.request('/requests?status=open'),
        until: (res) => {
          if (!Array.isArray(res.json?.data)) return false;
          return !res.json.data.some((item) => item.id === adminSeedRequestId);
        },
        intervalMs: 2000,
        timeoutMs: 30000,
        label: `admin review queue clearing seed request ${adminSeedRequestId}`
      });
      reporter.pass('admin-seed-request', `Handled seed request ${adminSeedRequestId} no longer in review queue (${goneResult.attempts} attempts, ${goneResult.elapsedMs}ms)`);

      // --- Lifecycle: done list → undo → cancel → reopen → cancel ---
      // Ends cancelled so integration runs don't inflate the packets-sent count.
      const transition = (body) => adminApi.request(`/requests/${adminSeedRequestId}/statuses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const waitForListing = (status) => poll({
        fn: () => adminApi.request(`/requests?status=${status}&limit=100`),
        until: (res) => Array.isArray(res.json?.data) && res.json.data.some((item) => item.id === adminSeedRequestId),
        intervalMs: 2000,
        timeoutMs: 30000,
        label: `seed request ${adminSeedRequestId} in ${status} listing`
      });

      const doneListing = await waitForListing('handled');
      const doneItem = doneListing.result.json.data.find((item) => item.id === adminSeedRequestId);
      reporter.assert('admin-seed-request', doneItem?.requestStatus === 'handled', 'handled request appears in status=handled listing', doneItem);
      reporter.assert('admin-seed-request', doneItem?.mapPin === null, `in-person handled request has mapPin=null (got ${JSON.stringify(doneItem?.mapPin)})`, doneItem);

      const undoRes = await transition({ status: 'open' });
      reporter.assert('admin-seed-request', undoRes.status === 200, `undo (status=open) returns 200 (got ${undoRes.status})`, undoRes.json);
      reporter.assert('admin-seed-request', undoRes.json?.previousStatus === 'handled', `undo reports previousStatus=handled (got ${undoRes.json?.previousStatus})`, undoRes.json);
      reporter.assert('admin-seed-request', undoRes.json?.mapPinRemoved === false, `undo of in-person request reports mapPinRemoved=false (got ${undoRes.json?.mapPinRemoved})`, undoRes.json);

      const reopenAgainRes = await transition({ status: 'open' });
      reporter.assert('admin-seed-request', reopenAgainRes.status === 409, `reopening an open request returns 409 (got ${reopenAgainRes.status})`, reopenAgainRes.json);

      const cancelRes = await transition({ status: 'cancelled', review_notes: 'integration-cancelled' });
      reporter.assert('admin-seed-request', cancelRes.status === 200, `cancel returns 200 (got ${cancelRes.status})`, cancelRes.json);
      reporter.assert('admin-seed-request', cancelRes.json?.requestStatus === 'cancelled', `cancel response requestStatus=cancelled (got ${cancelRes.json?.requestStatus})`, cancelRes.json);

      const handleCancelledRes = await transition({ status: 'handled' });
      reporter.assert('admin-seed-request', handleCancelledRes.status === 409, `marking a cancelled request handled returns 409 (got ${handleCancelledRes.status})`, handleCancelledRes.json);

      await waitForListing('cancelled');
      reporter.pass('admin-seed-request', 'cancelled request appears in status=cancelled listing');

      const reopenRes = await transition({ status: 'open' });
      reporter.assert('admin-seed-request', reopenRes.status === 200 && reopenRes.json?.previousStatus === 'cancelled',
        `reopen of cancelled request returns 200 with previousStatus=cancelled (got ${reopenRes.status}, ${reopenRes.json?.previousStatus})`, reopenRes.json);

      const finalCancelRes = await transition({ status: 'cancelled', review_notes: 'integration-cleanup' });
      reporter.assert('admin-seed-request', finalCancelRes.status === 200, `final cancel returns 200 (got ${finalCancelRes.status})`, finalCancelRes.json);

      const pinDeleteRes = await adminApi.request(`/requests/${adminSeedRequestId}/map-pin`, { method: 'DELETE' });
      reporter.assert('admin-seed-request', pinDeleteRes.status === 200 && pinDeleteRes.json?.mapPinRemoved === false,
        `DELETE /admin/requests/:id/map-pin is idempotent when there is no pin (got ${pinDeleteRes.status}, ${pinDeleteRes.json?.mapPinRemoved})`, pinDeleteRes.json);
    }
  } catch (err) {
    if (err instanceof PollTimeoutError) {
      reporter.fail('admin-seed-request', `Poll timeout: ${err.message}`, err.lastResult?.json ?? err.lastResult);
    } else {
      reporter.fail('admin-seed-request', `Admin seed request scenario error: ${err.message}`);
    }
    console.error('Admin seed request scenario failed:', err.message);
  }

  // --- Seed map pin scenario: consent + versioned projection end to end ---
  // A mailed, opted-in request: done -> pin is public -> undo -> pin gone.
  // Ends cancelled so the packets-sent count is unchanged.
  console.log('\n=== Seed Map Pin Scenario ===');
  try {
    const pinKey = crypto.randomUUID();
    const pinRes = await publicApi.request('/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pinKey },
      body: JSON.stringify({
        name: `Pintest ${namePrefix} Grower`,
        email: `seed-pin+${runPrefix}@okra-test.local`,
        fulfillmentMethod: 'mail',
        shippingAddress: { line1: '1 Integration Way', city: 'McKinney', region: 'TX', postalCode: '75069', country: 'US' },
        showOnMap: true
      })
    });
    reporter.assert('seed-map-pin', pinRes.status === 201, `opted-in mail POST /requests returns 201 (got ${pinRes.status})`, pinRes.json);
    const pinRequestId = pinRes.json?.requestId;

    if (pinRequestId) {
      const publicPinId = `seeds-${crypto.createHash('sha256').update(String(pinRequestId)).digest('hex').slice(0, 16)}`;
      const pinVisible = async () => {
        const res = await publicApi.request('/okra/seed-shipments');
        return Array.isArray(res.json?.data) ? res.json.data.find((p) => p.id === publicPinId) ?? null : null;
      };
      const transition = (body) => adminApi.request(`/requests/${pinRequestId}/statuses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      const doneRes = await transition({ status: 'handled', map_location: { lat: 33.1972, lng: -96.6398 } });
      reporter.assert('seed-map-pin', doneRes.status === 200 && doneRes.json?.mapPin?.locality === 'McKinney, TX',
        `done returns mapPin locality McKinney, TX (got ${doneRes.status}, ${JSON.stringify(doneRes.json?.mapPin)})`, doneRes.json);

      // Poll briefly in case anything in front of the API caches the response.
      const shown = await poll({ fn: pinVisible, until: (pin) => !!pin, intervalMs: 2000, timeoutMs: 30000, label: 'seed pin visible' });
      const pin = shown.result;
      reporter.assert('seed-map-pin', pin?.first_name === 'Pintest',
        `public pin shows only a first name (got ${pin?.first_name})`, pin);
      reporter.assert('seed-map-pin', pin && !JSON.stringify(pin).includes('Integration Way') && !JSON.stringify(pin).includes('75069') && !JSON.stringify(pin).includes(pinRequestId),
        'public pin carries no street, postal code, or internal id', pin);

      const undoRes = await transition({ status: 'open' });
      reporter.assert('seed-map-pin', undoRes.status === 200 && undoRes.json?.mapPinRemoved === true,
        `undo hides the pin (got ${undoRes.status}, mapPinRemoved=${undoRes.json?.mapPinRemoved})`, undoRes.json);
      await poll({ fn: pinVisible, until: (p) => p === null, intervalMs: 2000, timeoutMs: 30000, label: 'seed pin hidden after undo' });
      reporter.pass('seed-map-pin', 'pin no longer public after undo');

      const cleanup = await transition({ status: 'cancelled', review_notes: 'integration-cleanup' });
      reporter.assert('seed-map-pin', cleanup.status === 200, `cleanup cancel returns 200 (got ${cleanup.status})`, cleanup.json);
    }
  } catch (err) {
    if (err instanceof PollTimeoutError) {
      reporter.fail('seed-map-pin', `Poll timeout: ${err.message}`, err.lastResult);
    } else {
      reporter.fail('seed-map-pin', `Seed map pin scenario error: ${err.message}`);
    }
  }

  // --- Anonymous pin + "Add to map" scenario ---
  // A mailed request that did NOT opt in to showing a name: marked done with
  // no location (like a legacy request), then added via POST /map-pin. The
  // public pin must carry no name; undo must remove it. Ends cancelled.
  console.log('\n=== Anonymous Seed Pin Scenario ===');
  try {
    const anonRes = await publicApi.request('/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        name: `Anonpin ${namePrefix} Grower`,
        email: `seed-anon+${runPrefix}@okra-test.local`,
        fulfillmentMethod: 'mail',
        shippingAddress: { line1: '2 Integration Way', city: 'McKinney', region: 'TX', postalCode: '75069', country: 'US' }
      })
    });
    reporter.assert('seed-anon-pin', anonRes.status === 201, `mail POST /requests without opt-in returns 201 (got ${anonRes.status})`, anonRes.json);
    const anonId = anonRes.json?.requestId;

    if (anonId) {
      const publicPinId = `seeds-${crypto.createHash('sha256').update(String(anonId)).digest('hex').slice(0, 16)}`;
      const findPin = async () => {
        const res = await publicApi.request('/okra/seed-shipments');
        return Array.isArray(res.json?.data) ? res.json.data.find((p) => p.id === publicPinId) ?? null : null;
      };
      const transition = (body) => adminApi.request(`/requests/${anonId}/statuses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      const doneRes = await transition({ status: 'handled' });
      reporter.assert('seed-anon-pin', doneRes.status === 200 && doneRes.json?.mapPin === null,
        `done without a location creates no pin (got ${doneRes.status}, ${JSON.stringify(doneRes.json?.mapPin)})`, doneRes.json);

      const addRes = await adminApi.request(`/requests/${anonId}/map-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ map_location: { lat: 33.1972, lng: -96.6398 } })
      });
      reporter.assert('seed-anon-pin', addRes.status === 200 && addRes.json?.mapPin?.locality === 'McKinney, TX',
        `POST /admin/requests/:id/map-pin adds the pin (got ${addRes.status}, ${JSON.stringify(addRes.json?.mapPin)})`, addRes.json);

      const shown = await poll({ fn: findPin, until: (pin) => !!pin, intervalMs: 2000, timeoutMs: 30000, label: 'anonymous seed pin visible' });
      reporter.assert('seed-anon-pin', shown.result?.first_name === null,
        `anonymous pin has no first name (got ${shown.result?.first_name})`, shown.result);
      reporter.assert('seed-anon-pin', !JSON.stringify(shown.result).includes('Anonpin') && !JSON.stringify(shown.result).includes('Integration Way'),
        'anonymous pin carries no name or street', shown.result);

      const undoRes = await transition({ status: 'open' });
      reporter.assert('seed-anon-pin', undoRes.status === 200 && undoRes.json?.mapPinRemoved === true,
        `undo hides the anonymous pin (got ${undoRes.status}, ${undoRes.json?.mapPinRemoved})`, undoRes.json);
      await poll({ fn: findPin, until: (p) => p === null, intervalMs: 2000, timeoutMs: 30000, label: 'anonymous pin hidden after undo' });
      reporter.pass('seed-anon-pin', 'anonymous pin no longer public after undo');

      await transition({ status: 'cancelled', review_notes: 'integration-cleanup' });
    }
  } catch (err) {
    if (err instanceof PollTimeoutError) {
      reporter.fail('seed-anon-pin', `Poll timeout: ${err.message}`, err.lastResult);
    } else {
      reporter.fail('seed-anon-pin', `Anonymous seed pin scenario error: ${err.message}`);
    }
  }

  // --- Admin listing checks (Task 3.6) ---
  console.log('\n=== Admin Listing Checks ===');
  {
    // pending_review listing
    const pendingRes = await adminApi.request('/submissions?status=pending_review&limit=100');
    reporter.assert('admin-listing', Array.isArray(pendingRes.json?.data), 'GET /admin/submissions?status=pending_review has data array', pendingRes.json);
    reporter.assert('admin-listing', pendingRes.json?.cursor !== undefined, 'GET /admin/submissions?status=pending_review has cursor field', pendingRes.json);

    // approved listing
    const approvedRes = await adminApi.request('/submissions?status=approved&limit=100');
    reporter.assert('admin-listing', Array.isArray(approvedRes.json?.data), 'GET /admin/submissions?status=approved has data array', approvedRes.json);
    reporter.assert('admin-listing', approvedRes.json?.cursor !== undefined, 'GET /admin/submissions?status=approved has cursor field', approvedRes.json);
    if (approvalSubmissionId) {
      const found = await findAdminSubmission({ status: 'approved', submissionId: approvalSubmissionId });
      reporter.assert('admin-listing', found.found, `Approval submission ${approvalSubmissionId} appears in approved listing`, found.json);
    }

    // denied listing
    const deniedRes = await adminApi.request('/submissions?status=denied&limit=100');
    reporter.assert('admin-listing', Array.isArray(deniedRes.json?.data), 'GET /admin/submissions?status=denied has data array', deniedRes.json);
    reporter.assert('admin-listing', deniedRes.json?.cursor !== undefined, 'GET /admin/submissions?status=denied has cursor field', deniedRes.json);
    if (denialSubmissionId) {
      const found = await findAdminSubmission({ status: 'denied', submissionId: denialSubmissionId });
      reporter.assert('admin-listing', found.found, `Denial submission ${denialSubmissionId} appears in denied listing`, found.json);
    }
  }

  // --- Summary and exit (Task 3.7) ---
  const exitCode = reporter.summary();
  await cleanup();
  process.exit(exitCode);
}

run().catch(async (err) => {
  console.error('Fatal error in integration test runner:', err.message);
  process.exit(1);
});
