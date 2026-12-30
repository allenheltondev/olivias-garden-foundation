import assert from 'node:assert/strict';
import {
  getNewsletterOverview,
  getNewsletterSubscriber,
  listNewsletterSubscribers,
  normalizeEngagement,
  normalizeGrowth,
  normalizeHealth,
  normalizeSubscriberDetail
} from '../src/services/newsletter.mjs';
import { createHandler, getApiArnPattern, isPublicRoute, verifyAdminToken } from '../src/auth/authorizer.mjs';
import { extractAuthContext, requireAdmin } from '../src/services/auth.mjs';
import { mapApiError, normalizeRoutePath } from '../src/services/http.mjs';
import { StripeStoreClient, validatePayload } from '../src/services/store.mjs';
import {
  assertImageVariationMatchesAreValid,
  completeStoreProductImageUpload,
  createStoreProductImageUploadIntent,
  normalizeProductImageInputs
} from '../src/services/store-images.mjs';
import {
  buildActivityQueryParams,
  clampLimit,
  decodeCursor,
  encodeCursor,
  toActivityItem
} from '../src/services/activity.mjs';
import {
  aggregateRevenue,
  defaultRange,
  getRevenueSummary,
  parseDateBoundary,
  resolveGranularity
} from '../src/services/finance.mjs';
import {
  replaceImpactMetrics,
  validateImpactMetricsPayload
} from '../src/services/impact.mjs';
import {
  replaceTestimonials,
  validateTestimonialsPayload
} from '../src/services/testimonials.mjs';
import {
  MAX_MESSAGE_LENGTH,
  isAllowedLink,
  saveSiteAnnouncement,
  validateSiteAnnouncementPayload
} from '../src/services/site-announcement.mjs';

async function testAuthorizer() {
  assert.equal(
    getApiArnPattern(
      'arn:aws:execute-api:us-east-1:123456789012:restApiId/api/GET/admin/store/products'
    ),
    'arn:aws:execute-api:us-east-1:123456789012:restApiId/api/*/*'
  );

  assert.equal(
    isPublicRoute({ httpMethod: 'GET', path: '/store/products' }),
    true
  );

  await assert.rejects(
    () =>
      verifyAdminToken('token', {
        userPoolId: 'us-east-1_pool',
        userPoolClientId: 'client-id',
        verifyJwt: async () => ({ sub: 'user-123', 'cognito:groups': ['staff'] })
      }),
    /Missing admin group/
  );

  const handler = createHandler({
    userPoolId: 'us-east-1_pool',
    userPoolClientId: 'client-id',
    verifyJwt: async () => ({
      sub: 'user-123',
      'cognito:groups': ['Admin']
    })
  });

  const response = await handler({
    httpMethod: 'GET',
    path: '/admin/store/products',
    methodArn:
      'arn:aws:execute-api:us-east-1:123456789012:restApiId/api/GET/admin/store/products',
    headers: {
      Authorization: 'Bearer signed.jwt.token'
    }
  });

  assert.equal(response.principalId, 'user-123');
  assert.deepEqual(response.context, {
    userId: 'user-123',
    isAdmin: 'true'
  });
}

function testAuthAndHttpHelpers() {
  const context = extractAuthContext({
    requestContext: {
      authorizer: {
        userId: 'user-123',
        isAdmin: 'true'
      }
    }
  });

  assert.equal(context.userId, 'user-123');
  assert.equal(context.isAdmin, true);
  assert.doesNotThrow(() => requireAdmin(context));
  assert.equal(normalizeRoutePath('/api/admin/store/products'), '/admin/store/products');
  assert.equal(mapApiError(new Error('Store product not found'), 'cid-1').statusCode, 404);
}

async function testStoreHelpers() {
  const payload = {
    slug: 'okra-seed-pack',
    name: 'Okra Seed Pack',
    short_description: 'Starter seeds',
    description: 'A nonprofit seed pack.',
    status: 'draft',
    kind: 'donation',
    fulfillment_type: 'shipping',
    is_public: false,
    is_featured: false,
    currency: 'usd',
    unit_amount_cents: 1200,
    statement_descriptor: 'OGF STORE',
    nonprofit_program: 'Seed outreach',
    impact_summary: 'Funds seed distribution',
    image_url: null,
    images: [],
    metadata: { campaign: 'okra' }
  };

  assert.doesNotThrow(() => validatePayload(payload));
  assert.throws(
    () => validatePayload({ ...payload, metadata: [] }),
    /metadata must be a JSON object/
  );

  // variations is optional but, if provided, must be a well-formed array
  // of { name, values: string[] }. Empty value lists and duplicate names
  // are rejected up-front so we never persist garbage.
  assert.doesNotThrow(() =>
    validatePayload({
      ...payload,
      variations: [
        { name: 'Color', values: ['Red', 'Blue'] },
        { name: 'Ink', values: ['Black'] }
      ]
    })
  );
  assert.throws(
    () => validatePayload({ ...payload, variations: 'nope' }),
    /variations must be an array/
  );
  assert.throws(
    () => validatePayload({ ...payload, variations: [{ name: '', values: ['Red'] }] }),
    /variation name is required/
  );
  assert.throws(
    () => validatePayload({ ...payload, variations: [{ name: 'Color', values: [] }] }),
    /at least one value/
  );
  assert.throws(
    () =>
      validatePayload({
        ...payload,
        variations: [
          { name: 'Color', values: ['Red'] },
          { name: 'color', values: ['Blue'] }
        ]
      }),
    /variation names must be unique/
  );

  const requests = [];
  const stripe = new StripeStoreClient('sk_test_123', async (_url, init) => {
    requests.push(init);
    return {
      ok: true,
      status: 200,
      async json() {
        return { id: requests.length === 1 ? 'prod_123' : 'price_123' };
      }
    };
  });

  const productId = await stripe.createProduct(payload);
  const priceId = await stripe.createPrice(productId, payload.unit_amount_cents, payload.currency);

  assert.equal(productId, 'prod_123');
  assert.equal(priceId, 'price_123');

  await stripe.updateProductImages(productId, [
    'https://assets.example.test/store-products/1/display.webp',
    'https://assets.example.test/store-products/2/display.webp'
  ]);

  const imageBody = requests[2].body;
  assert.equal(imageBody.get('images[0]'), 'https://assets.example.test/store-products/1/display.webp');
  assert.equal(imageBody.get('images[1]'), 'https://assets.example.test/store-products/2/display.webp');
}

async function testStoreImageHelpers() {
  process.env.MEDIA_BUCKET_NAME = 'assets-test-bucket';
  const event = {
    headers: {},
    requestContext: {
      authorizer: {
        userId: 'admin-user-1',
        isAdmin: 'true'
      }
    }
  };

  assert.deepEqual(
    normalizeProductImageInputs([{ id: '00000000-0000-4000-8000-000000000001', alt_text: 'Okra seeds' }]),
    [
      {
        id: '00000000-0000-4000-8000-000000000001',
        sort_order: 0,
        alt_text: 'Okra seeds',
        variation_match: {}
      }
    ]
  );

  // variation_match passes through when valid and is rejected up-front when
  // it isn't an object of strings.
  assert.deepEqual(
    normalizeProductImageInputs([
      {
        id: '00000000-0000-4000-8000-000000000002',
        variation_match: { Color: 'Red' }
      }
    ]),
    [
      {
        id: '00000000-0000-4000-8000-000000000002',
        sort_order: 0,
        alt_text: null,
        variation_match: { Color: 'Red' }
      }
    ]
  );
  assert.throws(
    () =>
      normalizeProductImageInputs([
        { id: '00000000-0000-4000-8000-000000000003', variation_match: { Color: 123 } }
      ]),
    /variation_match values must be 1–100 character strings/
  );

  // Cross-validation against a product's variations rejects tags that
  // reference an option or value that doesn't exist.
  const tagged = normalizeProductImageInputs([
    { id: '00000000-0000-4000-8000-000000000004', variation_match: { Color: 'Red' } }
  ]);
  assert.doesNotThrow(() =>
    assertImageVariationMatchesAreValid(tagged, [
      { name: 'Color', values: ['Red', 'Blue'] }
    ])
  );
  assert.throws(
    () =>
      assertImageVariationMatchesAreValid(tagged, [
        { name: 'Color', values: ['Blue'] }
      ]),
    /not a value of "Color"/
  );
  assert.throws(
    () =>
      assertImageVariationMatchesAreValid(tagged, [
        { name: 'Ink', values: ['Black'] }
      ]),
    /variation "Color" that is not defined/
  );

  const queries = [];
  const intent = await createStoreProductImageUploadIntent(
    event,
    { contentType: 'image/jpeg', contentLength: 1234 },
    {
      db: {
        async query(sql, params) {
          queries.push({ sql, params });
          return { rows: [], rowCount: 1 };
        }
      },
      async signUploadUrl(command, expiresIn) {
        assert.equal(command.input.ContentType, 'image/jpeg');
        assert.equal(command.input.ContentLength, 1234);
        assert.equal(expiresIn, 900);
        return 'https://upload.example.test/product-image';
      }
    }
  );

  assert.equal(intent.method, 'PUT');
  assert.equal(intent.uploadUrl, 'https://upload.example.test/product-image');
  assert.equal(queries.length, 1);

  let enqueuedImageId = null;
  const complete = await completeStoreProductImageUpload(
    event,
    '00000000-0000-4000-8000-000000000001',
    {
      db: {
        async query() {
          return { rows: [{ id: '00000000-0000-4000-8000-000000000001' }], rowCount: 1 };
        }
      },
      async enqueue(imageId) {
        enqueuedImageId = imageId;
      }
    }
  );

  assert.equal(complete.status, 'processing');
  assert.equal(enqueuedImageId, '00000000-0000-4000-8000-000000000001');
}

function testActivityHelpers() {
  // clampLimit
  assert.equal(clampLimit(undefined), 25);
  assert.equal(clampLimit(0), 25);
  assert.equal(clampLimit(-5), 25);
  assert.equal(clampLimit('not-a-number'), 25);
  assert.equal(clampLimit(50), 50);
  assert.equal(clampLimit(500), 100);
  assert.equal(clampLimit(1.7), 1);

  // cursor round-trip
  const key = { pk: 'ACTIVITY', sk: '2026-04-27T15:00:00Z#evt-1' };
  const cursor = encodeCursor(key);
  assert.ok(typeof cursor === 'string' && cursor.length > 0);
  assert.deepEqual(decodeCursor(cursor), key);
  assert.equal(encodeCursor(null), null);
  assert.equal(decodeCursor(undefined), undefined);
  assert.equal(decodeCursor('not-base64-json'), undefined);

  // toActivityItem strips internal DDB attributes
  const item = toActivityItem({
    pk: 'ACTIVITY',
    sk: '2026-04-27T15:00:00Z#evt-1',
    eventId: 'evt-1',
    source: 'ogf.donations',
    detailType: 'donation.completed',
    occurredAt: '2026-04-27T15:00:00Z',
    summary: 'One-time donation',
    data: { amountCents: 5000 },
    expiresAt: 1234567890
  });
  assert.deepEqual(item, {
    eventId: 'evt-1',
    source: 'ogf.donations',
    detailType: 'donation.completed',
    occurredAt: '2026-04-27T15:00:00Z',
    summary: 'One-time donation',
    data: { amountCents: 5000 }
  });

  // toActivityItem fills nullable defaults
  const sparse = toActivityItem({ eventId: 'e', source: 's', detailType: 'd', occurredAt: 't' });
  assert.equal(sparse.summary, null);
  assert.deepEqual(sparse.data, {});

  // buildActivityQueryParams shape
  const baseParams = buildActivityQueryParams({ tableName: 'tbl' });
  assert.equal(baseParams.TableName, 'tbl');
  assert.equal(baseParams.KeyConditionExpression, 'pk = :pk');
  assert.deepEqual(baseParams.ExpressionAttributeValues, { ':pk': 'ACTIVITY' });
  assert.equal(baseParams.ScanIndexForward, false);
  assert.equal(baseParams.Limit, 25);
  assert.equal(baseParams.ExclusiveStartKey, undefined);
  assert.equal(baseParams.FilterExpression, undefined);

  // buildActivityQueryParams with cursor + filter
  const filtered = buildActivityQueryParams({
    tableName: 'tbl',
    cursor,
    limit: 10,
    detailType: 'donation.completed'
  });
  assert.deepEqual(filtered.ExclusiveStartKey, key);
  assert.equal(filtered.Limit, 10);
  assert.equal(filtered.FilterExpression, '#dt = :dt');
  assert.deepEqual(filtered.ExpressionAttributeNames, { '#dt': 'detailType' });
  assert.equal(filtered.ExpressionAttributeValues[':dt'], 'donation.completed');

  // Empty/whitespace detailType is ignored
  const noFilter = buildActivityQueryParams({ tableName: 'tbl', detailType: '   ' });
  assert.equal(noFilter.FilterExpression, undefined);
}

function testFinanceHelpers() {
  // resolveGranularity falls back to month for invalid values
  assert.equal(resolveGranularity('day'), 'day');
  assert.equal(resolveGranularity('week'), 'week');
  assert.equal(resolveGranularity('month'), 'month');
  assert.equal(resolveGranularity('hour'), 'month');
  assert.equal(resolveGranularity(undefined), 'month');

  // parseDateBoundary throws on invalid date strings, returns fallback for empty
  const fallback = new Date('2026-01-01T00:00:00Z');
  assert.equal(parseDateBoundary('', fallback), fallback);
  assert.equal(parseDateBoundary(null, fallback), fallback);
  assert.equal(parseDateBoundary('2026-04-01T00:00:00Z', fallback).toISOString(), '2026-04-01T00:00:00.000Z');
  assert.throws(() => parseDateBoundary('not-a-date', fallback), /Invalid date/);

  // defaultRange spans 6 months ending now
  const now = new Date('2026-04-27T15:00:00Z');
  const range = defaultRange(now);
  assert.equal(range.to.toISOString(), '2026-04-27T15:00:00.000Z');
  assert.equal(range.from.toISOString(), '2025-10-27T00:00:00.000Z');
}

function testAggregateRevenue() {
  // empty inputs produce empty result with zero totals
  const empty = aggregateRevenue();
  assert.deepEqual(empty.totals, {
    totalCents: 0,
    donationOneTimeCents: 0,
    donationRecurringCents: 0,
    donationOfflineCents: 0,
    merchandiseCents: 0
  });
  assert.deepEqual(empty.buckets, []);

  // donation_mode splits one-time vs recurring; merch rows merge into the
  // same bucket as donations on the same period_start; totals roll up.
  const result = aggregateRevenue({
    donationRows: [
      { period_start: '2026-03-01T00:00:00Z', donation_mode: 'one_time', cents: 5000 },
      { period_start: '2026-03-01T00:00:00Z', donation_mode: 'recurring', cents: 1500 },
      { period_start: '2026-04-01T00:00:00Z', donation_mode: 'one_time', cents: 2500 },
      { period_start: '2026-04-01T00:00:00Z', donation_mode: 'recurring', cents: 0 } // skipped
    ],
    merchRows: [
      { period_start: '2026-03-01T00:00:00Z', cents: 4000 },
      { period_start: '2026-05-01T00:00:00Z', cents: 1200 }
    ],
    offlineRows: [
      { period_start: '2026-03-01T00:00:00Z', cents: '700' },
      { period_start: '2026-06-01T00:00:00Z', cents: 300 }
    ]
  });

  assert.deepEqual(result.totals, {
    totalCents: 5000 + 1500 + 2500 + 4000 + 1200 + 700 + 300,
    donationOneTimeCents: 5000 + 2500,
    donationRecurringCents: 1500,
    donationOfflineCents: 700 + 300,
    merchandiseCents: 4000 + 1200
  });

  // Buckets ordered by periodStart ascending
  const periods = result.buckets.map((b) => b.periodStart);
  assert.deepEqual(periods, [
    '2026-03-01T00:00:00.000Z',
    '2026-04-01T00:00:00.000Z',
    '2026-05-01T00:00:00.000Z',
    '2026-06-01T00:00:00.000Z'
  ]);

  // March bucket merges donations + merch on the same date
  const march = result.buckets[0];
  assert.equal(march.donationOneTimeCents, 5000);
  assert.equal(march.donationRecurringCents, 1500);
  assert.equal(march.merchandiseCents, 4000);
  assert.equal(march.donationOfflineCents, 700);
  assert.equal(march.totalCents, 5000 + 1500 + 4000 + 700);

  // May bucket has merch only, no donations
  const may = result.buckets[2];
  assert.equal(may.donationOneTimeCents, 0);
  assert.equal(may.donationRecurringCents, 0);
  assert.equal(may.merchandiseCents, 1200);
  assert.equal(may.totalCents, 1200);
}

async function testGetRevenueSummary() {
  // End-to-end: stub queryFn, assert the query is parameterised correctly
  // and the response wraps the aggregated buckets.
  const calls = [];
  const queryFn = async (sql, params) => {
    calls.push({ sql: sql.trim(), params });
    if (/donation_events/.test(sql)) {
      return {
        rows: [
          { period_start: '2026-04-01T00:00:00Z', donation_mode: 'one_time', cents: '5000' }
        ]
      };
    }
    if (/offline_donations/.test(sql)) {
      return { rows: [{ period_start: '2026-04-01T00:00:00Z', cents: '1000' }] };
    }
    return {
      rows: [
        { period_start: '2026-04-01T00:00:00Z', cents: '2500' }
      ]
    };
  };

  const result = await getRevenueSummary({
    from: '2026-04-01T00:00:00Z',
    to: '2026-04-30T00:00:00Z',
    granularity: 'week',
    queryFn
  });

  assert.equal(calls.length, 3);
  // Every query gets the from/to/granularity parameters in slots 1, 2, 3
  for (const { sql, params } of calls) {
    assert.ok(sql.includes("date_trunc($3,") && sql.includes(", 'America/Chicago') as period_start"));
    assert.equal(params[0].toISOString(), '2026-04-01T00:00:00.000Z');
    assert.equal(params[1].toISOString(), '2026-04-30T00:00:00.000Z');
    assert.equal(params[2], 'week');
  }
  assert.equal(result.range.granularity, 'week');
  assert.equal(result.range.from, '2026-04-01T00:00:00.000Z');
  assert.equal(result.range.to, '2026-04-30T00:00:00.000Z');
  assert.equal(result.totals.totalCents, 8500);
  assert.equal(result.totals.donationOfflineCents, 1000);
  assert.equal(result.totals.donationOneTimeCents, 5000);
  assert.equal(result.totals.merchandiseCents, 2500);
  assert.equal(result.buckets.length, 1);
}

function testImpactHelpers() {
  // Valid payload trims fields and normalizes empty captions to null.
  const normalized = validateImpactMetricsPayload({
    metrics: [
      { label: '  Volunteer hours  ', value: ' 2,733 ', caption: ' as of June 2026 ' },
      { label: 'Pounds harvested', value: '36' }
    ]
  });
  assert.deepEqual(normalized, [
    { label: 'Volunteer hours', value: '2,733', caption: 'as of June 2026' },
    { label: 'Pounds harvested', value: '36', caption: null }
  ]);

  // An empty list is allowed (clears all metrics).
  assert.deepEqual(validateImpactMetricsPayload({ metrics: [] }), []);

  assert.throws(() => validateImpactMetricsPayload(null), /Request body is required/);
  assert.throws(() => validateImpactMetricsPayload({}), /metrics must be an array/);
  assert.throws(
    () => validateImpactMetricsPayload({ metrics: [{ value: '1' }] }),
    /metrics\[0\]\.label is required/
  );
  assert.throws(
    () => validateImpactMetricsPayload({ metrics: [{ label: 'Hours' }] }),
    /metrics\[0\]\.value is required/
  );
  assert.throws(
    () => validateImpactMetricsPayload({ metrics: [{ label: 'x'.repeat(81), value: '1' }] }),
    /metrics\[0\]\.label must be at most/
  );
}

async function testReplaceImpactMetricsRequiresAdmin() {
  // requireAdmin runs before any database access, so a non-admin caller is
  // rejected without a DB connection.
  await assert.rejects(
    () =>
      replaceImpactMetrics(
        { requestContext: { authorizer: { userId: 'user-1', isAdmin: 'false' } } },
        { metrics: [] }
      ),
    /Forbidden/
  );
}

function testTestimonialsHelpers() {
  const normalized = validateTestimonialsPayload({
    testimonials: [
      { quote: '  The okra seeds were a hit.  ', attribution: ' Seed recipient ', role: ' McKinney, TX ' },
      { quote: 'A work day taught me a lot.', attribution: 'Volunteer' }
    ]
  });
  assert.deepEqual(normalized, [
    { quote: 'The okra seeds were a hit.', attribution: 'Seed recipient', role: 'McKinney, TX' },
    { quote: 'A work day taught me a lot.', attribution: 'Volunteer', role: null }
  ]);

  assert.deepEqual(validateTestimonialsPayload({ testimonials: [] }), []);

  assert.throws(() => validateTestimonialsPayload(null), /Request body is required/);
  assert.throws(() => validateTestimonialsPayload({}), /testimonials must be an array/);
  assert.throws(
    () => validateTestimonialsPayload({ testimonials: [{ attribution: 'A' }] }),
    /testimonials\[0\]\.quote is required/
  );
  assert.throws(
    () => validateTestimonialsPayload({ testimonials: [{ quote: 'Q' }] }),
    /testimonials\[0\]\.attribution is required/
  );
}

async function testReplaceTestimonialsRequiresAdmin() {
  await assert.rejects(
    () =>
      replaceTestimonials(
        { requestContext: { authorizer: { userId: 'user-1', isAdmin: 'false' } } },
        { testimonials: [] }
      ),
    /Forbidden/
  );
}

function testSiteAnnouncementValidation() {
  assert.deepEqual(
    validateSiteAnnouncementPayload({ enabled: true, message: '  We are behind on seed requests.  ' }),
    { enabled: true, message: 'We are behind on seed requests.', linkUrl: null, linkLabel: null }
  );
  // Switched off, the text may be empty or kept for next time.
  assert.deepEqual(
    validateSiteAnnouncementPayload({ enabled: false, message: '' }),
    { enabled: false, message: '', linkUrl: null, linkLabel: null }
  );
  assert.deepEqual(
    validateSiteAnnouncementPayload({ enabled: true, message: 'Hi', link_url: '/okra', link_label: 'Learn more' }),
    { enabled: true, message: 'Hi', linkUrl: '/okra', linkLabel: 'Learn more' }
  );
  assert.equal(
    validateSiteAnnouncementPayload({ enabled: true, message: 'Hi', link_url: 'https://example.org/x', link_label: 'Read' }).linkUrl,
    'https://example.org/x'
  );

  assert.throws(() => validateSiteAnnouncementPayload(null), /Request body is required/);
  assert.throws(() => validateSiteAnnouncementPayload({ message: 'Hi' }), /announcement\.enabled must be true or false/);
  assert.throws(() => validateSiteAnnouncementPayload({ enabled: 'yes', message: 'Hi' }), /announcement\.enabled/);
  assert.throws(() => validateSiteAnnouncementPayload({ enabled: true, message: '   ' }), /announcement\.message is required/);
  assert.throws(
    () => validateSiteAnnouncementPayload({ enabled: true, message: 'x'.repeat(MAX_MESSAGE_LENGTH + 1) }),
    /announcement\.message must be at most/
  );
  for (const link_url of [
    'javascript:alert(1)', 'http://example.org', '//evil.example', 'data:text/html,hi', 'okra', '/\\evil',
    // Browsers drop tabs and newlines while parsing, turning these into "//evil.example".
    '/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/okra\u0000',
    'https://user:pass@example.org/',
    // Dot segments that normalize to "//example.org".
    '/a/..//example.org', '/a/%2e%2e//example.org', '/.//example.org', '/okra/..//x',
    'https://exa\tmple.org/'
  ]) {
    assert.throws(
      () => validateSiteAnnouncementPayload({ enabled: true, message: 'Hi', link_url, link_label: 'Go' }),
      /announcement\.link_url must be a path on the site/,
      link_url
    );
  }
  // Paths that stay on the site are kept as written, encoded characters included.
  for (const link_url of ['/okra', '/okra?from=banner#request', '/%09/evil.example', '/donate/']) {
    assert.ok(isAllowedLink(link_url), link_url);
  }
  assert.ok(isAllowedLink('https://example.org/path?x=1'));
  // Untrimmed input is refused by the check itself; saving trims first.
  assert.equal(isAllowedLink(' /okra'), false);
  assert.equal(validateSiteAnnouncementPayload({ enabled: true, message: 'Hi', link_url: ' /okra ', link_label: 'Go' }).linkUrl, '/okra');

  assert.throws(
    () => validateSiteAnnouncementPayload({ enabled: true, message: 'Hi', link_url: '/okra' }),
    /announcement\.link_label is required/
  );
  assert.throws(
    () => validateSiteAnnouncementPayload({ enabled: true, message: 'Hi', link_label: 'Go' }),
    /announcement\.link_url is required/
  );
  assert.equal(mapApiError(new Error('announcement.message is required to show the announcement'), 'c-1').statusCode, 400);
}

async function testSaveSiteAnnouncementRequiresAdmin() {
  await assert.rejects(
    () =>
      saveSiteAnnouncement(
        { requestContext: { authorizer: { userId: 'user-1', isAdmin: 'false' } } },
        { enabled: true, message: 'Hi' }
      ),
    /Forbidden/
  );
}

const adminEvent = { requestContext: { authorizer: { userId: 'admin-1', isAdmin: 'true' } } };
const nonAdminEvent = { requestContext: { authorizer: { userId: 'user-1', isAdmin: 'false' } } };

function jsonReply(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function withNewsletterEnv(fn) {
  return async () => {
    const previous = {
      url: process.env.NEWSLETTER_DASHBOARD_API_URL,
      key: process.env.NEWSLETTER_API_KEY
    };
    process.env.NEWSLETTER_DASHBOARD_API_URL = 'https://newsletter.example.com/';
    process.env.NEWSLETTER_API_KEY = 'nl-key';
    try {
      await fn();
    } finally {
      if (previous.url === undefined) delete process.env.NEWSLETTER_DASHBOARD_API_URL;
      else process.env.NEWSLETTER_DASHBOARD_API_URL = previous.url;
      if (previous.key === undefined) delete process.env.NEWSLETTER_API_KEY;
      else process.env.NEWSLETTER_API_KEY = previous.key;
    }
  };
}

function testNewsletterNormalizers() {
  const growth = normalizeGrowth({
    points: [
      { issueNumber: 3, subscribers: 40, publishedAt: '2026-11-01T00:00:00Z' },
      { issueNumber: 1, subscribers: 25 },
      { issueNumber: null, subscribers: 10 }
    ]
  });
  assert.deepEqual(growth.points.map((p) => p.issueNumber), [1, 3]);
  assert.equal(growth.netChange, 15);
  assert.deepEqual(normalizeGrowth({}), { points: [], netChange: 0 });

  const engagement = normalizeEngagement({
    issues: [
      { id: '7', metrics: { openRate: 52.5, clickRate: 8, delivered: 40, opens: 21, clicks: 3, subscribes: 2 } },
      { id: 'not-a-number', metrics: {} }
    ],
    aggregates: { avgOpenRate: 52.5, avgClickRate: 8, totalDelivered: 40, issueCount: 1 }
  });
  assert.equal(engagement.issues.length, 1);
  assert.equal(engagement.issues[0].issueNumber, 7);
  assert.equal(engagement.issues[0].newSubscribers, 2);
  assert.equal(engagement.avgOpenRate, 52.5);

  assert.deepEqual(normalizeHealth({ bootstrap: true }), { bootstrap: true });
  assert.equal(normalizeHealth({}), null);
  assert.equal(
    normalizeHealth({ cohorts: { highlyEngaged: { count: 5, percentage: 50 }, occasional: { count: 3, percentage: 30 }, dormant: { count: 2, percentage: 20 }, total: 10 } }).highlyEngaged.count,
    5
  );

  const detail = normalizeSubscriberDetail({
    email: 'a@example.com',
    interestScores: { garden: { score: 2 }, okra: { score: 5, lastScoredAt: '2026-12-01T00:00:00Z' }, none: { score: 0 } },
    recentActivity: [
      { type: 'click', issue: 3, ts: '2026-12-01T00:00:00Z', url: 'https://oliviasgarden.org/okra' },
      { type: 'open', issue: 3, ts: '2026-11-30T00:00:00Z', url: 'https://ignored.example' },
      { type: 'bounce', issue: 3 }
    ]
  });
  assert.deepEqual(detail.interests.map((i) => i.topic), ['okra', 'garden']);
  assert.equal(detail.recentActivity.length, 2);
  assert.equal(detail.recentActivity[1].url, null);
  assert.equal(detail.engagementCount, 0);
}

async function testNewsletterRequiresAdminAndConfig() {
  await assert.rejects(() => listNewsletterSubscribers(nonAdminEvent, { fetchImpl: async () => jsonReply(200, {}) }), /Forbidden/);
  delete process.env.NEWSLETTER_DASHBOARD_API_URL;
  await assert.rejects(() => getNewsletterOverview(adminEvent), /NEWSLETTER_DASHBOARD_API_URL is not configured/);
  assert.equal(mapApiError(new Error('NEWSLETTER_API_KEY is not configured'), 'c-1').statusCode, 503);
}

const testNewsletterListAndDetail = withNewsletterEnv(async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/subscribers')) {
      return jsonReply(200, {
        subscribers: [
          { email: 'old@example.com', addedAt: '2026-01-01T00:00:00Z', engagementCount: 4 },
          { email: 'new@example.com', addedAt: '2026-12-01T00:00:00Z', suspectedBot: true }
        ],
        total: 2
      });
    }
    return jsonReply(404, { message: 'Subscriber not found' });
  };

  const list = await listNewsletterSubscribers(adminEvent, { fetchImpl, correlationId: 'corr-1' });
  assert.equal(calls[0].url, 'https://newsletter.example.com/subscribers');
  assert.equal(calls[0].init.headers.authorization, 'nl-key');
  assert.equal(calls[0].init.headers['x-correlation-id'], 'corr-1');
  assert.equal(list.total, 2);
  assert.deepEqual(list.subscribers.map((s) => s.email), ['new@example.com', 'old@example.com']);
  assert.equal(list.subscribers[0].suspectedBot, true);

  await assert.rejects(() => getNewsletterSubscriber(adminEvent, 'not-an-email', { fetchImpl }), /email must be a valid email address/);
  await assert.rejects(() => getNewsletterSubscriber(adminEvent, 'a+b@example.com', { fetchImpl }), /Newsletter subscriber not found/);
  assert.equal(calls.at(-1).url, 'https://newsletter.example.com/subscribers/a%2Bb%40example.com');
  assert.equal(mapApiError(new Error('Newsletter subscriber not found'), 'c-1').statusCode, 404);
  assert.equal(mapApiError(new Error('email must be a valid email address'), 'c-1').statusCode, 400);
  assert.equal(mapApiError(new Error('Newsletter service request failed (500)'), 'c-1').statusCode, 502);
});

const testNewsletterOverview = withNewsletterEnv(async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.includes('/subscribers/count')) return jsonReply(200, { totalSubscribers: 42 });
    if (url.includes('/subscribers/trends')) {
      return jsonReply(200, { points: [{ issueNumber: 4, subscribers: 30 }, { issueNumber: 5, subscribers: 41 }], summary: {} });
    }
    if (url.includes('/issues/trends')) return jsonReply(500, {});
    if (url.includes('/subscribers/health')) {
      return jsonReply(200, { cohorts: { highlyEngaged: { count: 10, percentage: 25 }, occasional: { count: 20, percentage: 50 }, dormant: { count: 10, percentage: 25 }, total: 40 } });
    }
    throw new Error(`unexpected url ${url}`);
  };

  const overview = await getNewsletterOverview(adminEvent, { fetchImpl });
  assert.equal(overview.totalSubscribers, 42);
  assert.equal(overview.latestIssueNumber, 5);
  assert.equal(overview.growth.netChange, 11);
  assert.equal(overview.engagement, null);
  assert.deepEqual(overview.unavailable, ['engagement']);
  assert.equal(overview.health.total, 40);
  assert.ok(urls.some((url) => url.endsWith('/subscribers/health?latestIssueNumber=5')));

  // No issues sent yet: health is skipped rather than asked with a bogus issue number.
  const empty = await getNewsletterOverview(adminEvent, {
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/count')) return jsonReply(200, { totalSubscribers: 3 });
      if (url.includes('/subscribers/trends')) return jsonReply(200, { points: [] });
      if (url.includes('/issues/trends')) return jsonReply(200, { issues: [], aggregates: { issueCount: 0 } });
      throw new Error(`unexpected url ${url}`);
    }
  });
  assert.equal(empty.latestIssueNumber, null);
  assert.equal(empty.health, null);
  assert.deepEqual(empty.unavailable, []);

  await assert.rejects(
    () => getNewsletterOverview(adminEvent, { fetchImpl: async () => { throw new Error('network down'); } }),
    /Newsletter service request failed/
  );
});

const testNewsletterDeadlinesAndSanitizedErrors = withNewsletterEnv(async () => {
  const stalled = () => new Promise(() => {});
  const warnings = [];
  const logger = { warn: (msg, data) => warnings.push({ msg, data }) };

  // One stalled section does not hold up the rest.
  const started = Date.now();
  const partial = await getNewsletterOverview(adminEvent, {
    timeoutMs: 50,
    logger,
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/count')) return stalled();
      if (url.includes('/subscribers/trends')) return jsonReply(200, { points: [{ issueNumber: 2, subscribers: 9 }] });
      if (url.includes('/issues/trends')) return jsonReply(200, { issues: [{ id: '2', metrics: {} }], aggregates: {} });
      if (url.includes('/subscribers/health')) return jsonReply(200, { bootstrap: true });
      throw new Error(`unexpected url ${url}`);
    }
  });
  assert.ok(Date.now() - started < 1000, 'stalled request must be cut off by its deadline');
  assert.equal(partial.totalSubscribers, null);
  assert.deepEqual(partial.unavailable, ['totalSubscribers']);
  assert.deepEqual(partial.health, { bootstrap: true });
  assert.equal(warnings[0].data.error, 'Newsletter service request failed (timeout)');

  // Health has its own deadline.
  const slowHealth = await getNewsletterOverview(adminEvent, {
    timeoutMs: 50,
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/count')) return jsonReply(200, { totalSubscribers: 9 });
      if (url.includes('/subscribers/trends')) return jsonReply(200, { points: [{ issueNumber: 2, subscribers: 9 }] });
      if (url.includes('/issues/trends')) return jsonReply(200, { issues: [], aggregates: {} });
      return stalled();
    }
  });
  assert.deepEqual(slowHealth.unavailable, ['health']);
  assert.equal(slowHealth.totalSubscribers, 9);

  // A spent overview budget skips health instead of risking the Lambda deadline.
  let clock = 0;
  const healthCalls = [];
  const overBudget = await getNewsletterOverview(adminEvent, {
    now: () => clock,
    budgetMs: 8000,
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/health')) healthCalls.push(url);
      clock = 7800;
      if (url.includes('/subscribers/count')) return jsonReply(200, { totalSubscribers: 9 });
      if (url.includes('/subscribers/trends')) return jsonReply(200, { points: [{ issueNumber: 2, subscribers: 9 }] });
      return jsonReply(200, { issues: [], aggregates: {} });
    }
  });
  assert.equal(healthCalls.length, 0);
  assert.deepEqual(overBudget.unavailable, ['health']);

  // When the issue queries fail, health is unknown rather than empty.
  const noIssueData = await getNewsletterOverview(adminEvent, {
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/count')) return jsonReply(200, { totalSubscribers: 9 });
      return jsonReply(500, {});
    }
  });
  assert.deepEqual(noIssueData.unavailable, ['growth', 'engagement', 'health']);
  assert.equal(noIssueData.health, null);

  // Network and parse failures are reported without upstream detail.
  const secretEmail = 'private.person@example.com';
  await assert.rejects(
    () => getNewsletterSubscriber(adminEvent, secretEmail, {
      fetchImpl: async (url) => { throw new Error(`connect ECONNREFUSED while fetching ${url}`); }
    }),
    (error) => error.message === 'Newsletter service request failed (network error)' && !error.message.includes(secretEmail)
  );
  await assert.rejects(
    () => listNewsletterSubscribers(adminEvent, {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } })
    }),
    /Newsletter service request failed \(invalid response\)/
  );
  await assert.rejects(
    () => listNewsletterSubscribers(adminEvent, { timeoutMs: 50, fetchImpl: stalled }),
    /Newsletter service request failed \(timeout\)/
  );
  assert.equal(mapApiError(new Error('Newsletter service request failed (timeout)'), 'c-1').statusCode, 502);
});

async function testNewsletterRoutesAreNotCached() {
  const { handler } = await import('../src/handlers/api.mjs');
  delete process.env.NEWSLETTER_DASHBOARD_API_URL;
  delete process.env.NEWSLETTER_API_KEY;
  for (const path of ['/admin/newsletter/overview', '/admin/newsletter/subscribers', '/admin/newsletter/subscriber']) {
    const query = path.endsWith('/subscriber') ? { email: 'a@example.com' } : null;
    const response = await handler({
      resource: '/{proxy+}',
      httpMethod: 'GET',
      path,
      headers: {},
      multiValueHeaders: {},
      queryStringParameters: query,
      multiValueQueryStringParameters: query ? { email: [query.email] } : null,
      pathParameters: { proxy: path.slice(1) },
      stageVariables: null,
      body: null,
      isBase64Encoded: false,
      requestContext: {
        accountId: '123456789012',
        apiId: 'api',
        stage: 'api',
        requestId: 'req-1',
        httpMethod: 'GET',
        path,
        resourcePath: '/{proxy+}',
        identity: { sourceIp: '127.0.0.1' },
        authorizer: { userId: 'admin-1', isAdmin: 'true' }
      }
    }, {});
    assert.equal(response.statusCode, 503, path);
    assert.equal(response.headers['cache-control'], 'no-store', path);
  }
}

const testNewsletterRejectsUnexpectedShapes = withNewsletterEnv(async () => {
  const unexpected = /Newsletter service request failed \(unexpected response\)/;

  // List: a valid empty array is an empty list; an absent array is an error.
  const emptyList = await listNewsletterSubscribers(adminEvent, { fetchImpl: async () => jsonReply(200, { subscribers: [], total: 0 }) });
  assert.deepEqual(emptyList, { subscribers: [], total: 0 });
  for (const body of [{}, { items: [] }, { subscribers: null }, [], null]) {
    await assert.rejects(() => listNewsletterSubscribers(adminEvent, { fetchImpl: async () => jsonReply(200, body) }), unexpected);
  }
  assert.equal(mapApiError(new Error('Newsletter service request failed (unexpected response)'), 'c-1').statusCode, 502);

  // Detail: a 200 without an email is malformed, not "not found".
  await assert.rejects(
    () => getNewsletterSubscriber(adminEvent, 'a@example.com', { fetchImpl: async () => jsonReply(200, { firstName: 'A' }) }),
    unexpected
  );

  const overviewWith = (bodies) => getNewsletterOverview(adminEvent, {
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/count')) return jsonReply(200, bodies.count ?? { totalSubscribers: 5 });
      if (url.includes('/subscribers/trends')) return jsonReply(200, bodies.growth ?? { points: [{ issueNumber: 3, subscribers: 5 }] });
      if (url.includes('/issues/trends')) return jsonReply(200, bodies.engagement ?? { issues: [], aggregates: {} });
      if (url.includes('/subscribers/health')) return jsonReply(200, bodies.health ?? { bootstrap: true });
      throw new Error(`unexpected url ${url}`);
    }
  });

  // Absent arrays mark the section unavailable rather than an empty history.
  const badGrowth = await overviewWith({ growth: { summary: {} } });
  assert.equal(badGrowth.growth, null);
  assert.ok(badGrowth.unavailable.includes('growth'));

  const badEngagement = await overviewWith({ engagement: { aggregates: {} } });
  assert.equal(badEngagement.engagement, null);
  assert.ok(badEngagement.unavailable.includes('engagement'));

  // Both issue shapes broken: latest issue is unknown, so health is unavailable too.
  const bothBad = await overviewWith({ growth: {}, engagement: {} });
  assert.deepEqual(bothBad.unavailable, ['growth', 'engagement', 'health']);
  assert.equal(bothBad.totalSubscribers, 5);

  const badCount = await overviewWith({ count: { total: 5 } });
  assert.equal(badCount.totalSubscribers, null);
  assert.deepEqual(badCount.unavailable, ['totalSubscribers']);

  // Health: a successful response without cohorts or bootstrap is unavailable, not empty.
  for (const health of [{}, { cohorts: {} }, { cohorts: { highlyEngaged: { count: 1 } } }, { bootstrap: false }]) {
    const result = await overviewWith({ health });
    assert.equal(result.health, null);
    assert.deepEqual(result.unavailable, ['health']);
  }
  const validHealth = await overviewWith({
    health: { cohorts: { highlyEngaged: { count: 1, percentage: 50 }, occasional: { count: 1, percentage: 50 }, dormant: { count: 0, percentage: 0 }, total: 2 } }
  });
  assert.equal(validHealth.health.total, 2);
  assert.deepEqual(validHealth.unavailable, []);

  // Every section malformed is the same as every section failing.
  await assert.rejects(() => overviewWith({ count: {}, growth: {}, engagement: {} }), /Newsletter service request failed/);
});

const testNewsletterRejectsMalformedRowsAndScopes404 = withNewsletterEnv(async () => {
  const unexpected = /Newsletter service request failed \(unexpected response\)/;
  const reply = (body) => async () => jsonReply(200, body);

  // A nonempty array of malformed rows is an error, never an empty list.
  for (const subscribers of [[{}], [{ email: '' }], [{ email: 'a@example.com' }, { firstName: 'No email' }], [null], ['a@example.com']]) {
    await assert.rejects(() => listNewsletterSubscribers(adminEvent, { fetchImpl: reply({ subscribers }) }), unexpected);
  }

  const overviewWith = (bodies) => getNewsletterOverview(adminEvent, {
    fetchImpl: async (url) => {
      if (url.includes('/subscribers/count')) return jsonReply(200, bodies.count ?? { totalSubscribers: 5 });
      if (url.includes('/subscribers/trends')) return jsonReply(200, bodies.growth ?? { points: [{ issueNumber: 3, subscribers: 5 }] });
      if (url.includes('/issues/trends')) return jsonReply(200, bodies.engagement ?? { issues: [{ id: '3', metrics: {} }], aggregates: {} });
      if (url.includes('/subscribers/health')) return jsonReply(200, bodies.health ?? { bootstrap: true });
      throw new Error(`unexpected url ${url}`);
    }
  });

  for (const points of [[{}], [{ issueNumber: 3 }], [{ issueNumber: '3', subscribers: 5 }], [{ issueNumber: 3, subscribers: null }]]) {
    const result = await overviewWith({ growth: { points } });
    assert.equal(result.growth, null);
    assert.ok(result.unavailable.includes('growth'), JSON.stringify(points));
  }

  for (const issues of [[{}], [{ id: 3, metrics: {} }], [{ id: 'abc', metrics: {} }], [{ id: '3' }]]) {
    const result = await overviewWith({ engagement: { issues, aggregates: {} } });
    assert.equal(result.engagement, null);
    assert.ok(result.unavailable.includes('engagement'), JSON.stringify(issues));
  }

  // Counts must be real numbers, not strings or nulls that coerce.
  for (const count of [{ totalSubscribers: '5' }, { totalSubscribers: null }, { totalSubscribers: -1 }, { totalSubscribers: 2.5 }]) {
    const result = await overviewWith({ count });
    assert.equal(result.totalSubscribers, null);
    assert.deepEqual(result.unavailable, ['totalSubscribers'], JSON.stringify(count));
  }

  const cohort = { count: 1, percentage: 50 };
  for (const cohorts of [
    { highlyEngaged: cohort, occasional: cohort, dormant: { count: '0', percentage: 0 }, total: 2 },
    { highlyEngaged: cohort, occasional: cohort, dormant: { count: 0 }, total: 2 },
    { highlyEngaged: cohort, occasional: cohort, dormant: { count: 0, percentage: 0 } }
  ]) {
    const result = await overviewWith({ health: { cohorts } });
    assert.equal(result.health, null);
    assert.deepEqual(result.unavailable, ['health'], JSON.stringify(cohorts));
  }

  // Valid nonempty rows still normalize.
  const valid = await overviewWith({});
  assert.deepEqual(valid.unavailable, []);
  assert.equal(valid.engagement.issues[0].issueNumber, 3);

  // A 404 means "no such subscriber" only on the detail lookup.
  const notFound = async () => jsonReply(404, { message: 'Not Found' });
  await assert.rejects(() => getNewsletterSubscriber(adminEvent, 'a@example.com', { fetchImpl: notFound }), /Newsletter subscriber not found/);
  await assert.rejects(
    () => listNewsletterSubscribers(adminEvent, { fetchImpl: notFound }),
    (error) => error.message === 'Newsletter service request failed (404)' && error.status === 502
  );
  assert.equal(mapApiError(new Error('Newsletter service request failed (404)'), 'c-1').statusCode, 502);
  const overview404 = await getNewsletterOverview(adminEvent, {
    fetchImpl: async (url) => (url.includes('/subscribers/count') ? jsonReply(200, { totalSubscribers: 5 }) : notFound())
  });
  assert.deepEqual(overview404.unavailable, ['growth', 'engagement', 'health']);
});

await testAuthorizer();
testNewsletterNormalizers();
await testNewsletterRequiresAdminAndConfig();
await testNewsletterListAndDetail();
await testNewsletterOverview();
await testNewsletterDeadlinesAndSanitizedErrors();
await testNewsletterRoutesAreNotCached();
await testNewsletterRejectsUnexpectedShapes();
await testNewsletterRejectsMalformedRowsAndScopes404();
testSiteAnnouncementValidation();
await testSaveSiteAnnouncementRequiresAdmin();
testImpactHelpers();
await testReplaceImpactMetricsRequiresAdmin();
testTestimonialsHelpers();
await testReplaceTestimonialsRequiresAdmin();
testAuthAndHttpHelpers();
testActivityHelpers();
testFinanceHelpers();
testAggregateRevenue();
await testGetRevenueSummary();
await testStoreHelpers();
await testStoreImageHelpers();
console.log('admin api tests passed');
await import('./ledger.mjs');
await import('./in-kind.mjs');
await import('./offline-donations.mjs');
await import('./partners.mjs');
await import('./partners-db.mjs');
