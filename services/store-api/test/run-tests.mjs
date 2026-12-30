import assert from 'node:assert/strict';
import {
  requireAdminContext,
  requireUserContext,
  resolveOptionalAuthContext
} from '../src/services/auth.mjs';
import { mapApiError, normalizeRoutePath, resolveRoutePath, parseJsonBody, readRawBody } from '../src/services/http.mjs';
import {
  createCheckoutSession,
  getAllowedRedirectOrigins,
  handleStripeEventBridgeEvent,
  recordPaidOrder,
  setOrderFulfillment,
  listAdminOrders
} from '../src/services/orders.mjs';
import { handler } from '../src/handlers/api.mjs';
import { mapProduct } from '../src/services/products.mjs';
import { StripeClient } from '../src/services/stripe.mjs';

const verifyJwtAsUser = async () => ({
  sub: 'user-123',
  email: 'alice@example.com',
  'cognito:groups': ['user']
});
const verifyJwtAsAdmin = async () => ({
  sub: 'admin-1',
  email: 'admin@example.com',
  'cognito:groups': ['Admin']
});
const verifyJwtRejects = async () => {
  throw new Error('jwt verification failed');
};

async function testResolveOptionalAuthContextAnonymous() {
  const ctx = await resolveOptionalAuthContext({});
  assert.equal(ctx, null, 'no headers => null context');
}

async function testResolveOptionalAuthContextUser() {
  const ctx = await resolveOptionalAuthContext(
    { headers: { Authorization: 'Bearer signed.jwt' } },
    { verifyJwt: verifyJwtAsUser }
  );
  assert.equal(ctx.userId, 'user-123');
  assert.equal(ctx.email, 'alice@example.com');
  assert.equal(ctx.isAdmin, false);
}

async function testResolveOptionalAuthContextAdmin() {
  const ctx = await resolveOptionalAuthContext(
    { headers: { Authorization: 'Bearer signed.jwt' } },
    { verifyJwt: verifyJwtAsAdmin }
  );
  assert.equal(ctx.isAdmin, true);
}

async function testResolveOptionalAuthContextRejectsInvalid() {
  await assert.rejects(
    () =>
      resolveOptionalAuthContext(
        { headers: { Authorization: 'Bearer bad.jwt' } },
        { verifyJwt: verifyJwtRejects }
      ),
    /Invalid access token/
  );
}

async function testResolveOptionalAuthContextRejectsMalformedHeader() {
  await assert.rejects(
    () => resolveOptionalAuthContext({ headers: { Authorization: 'NotBearer xxx' } }),
    /authorization header format/
  );
}

async function testRequireUserContextRejectsAnonymous() {
  await assert.rejects(() => requireUserContext({}), /Authentication required/);
}

async function testRequireAdminContextRejectsNonAdmin() {
  await assert.rejects(
    () =>
      requireAdminContext(
        { headers: { Authorization: 'Bearer x' } },
        { verifyJwt: verifyJwtAsUser }
      ),
    /Forbidden/
  );
}

async function testRequireAdminContextAcceptsAdmin() {
  const ctx = await requireAdminContext(
    { headers: { Authorization: 'Bearer x' } },
    { verifyJwt: verifyJwtAsAdmin }
  );
  assert.equal(ctx.isAdmin, true);
  assert.equal(ctx.userId, 'admin-1');
}

async function testAuthorizerContextIsHonoredForDirectInvoke() {
  // The operator MCP server invokes this function directly with the context an
  // authorizer would attach; it must be honored without a bearer token.
  const failVerify = () => {
    throw new Error('JWT must not be verified when an authorizer context is present');
  };
  const admin = await requireAdminContext(
    { requestContext: { authorizer: { userId: 'op-1', isAdmin: 'true', email: 'op@example.com' } } },
    { verifyJwt: failVerify }
  );
  assert.deepEqual(admin, { userId: 'op-1', email: 'op@example.com', isAdmin: true });

  await assert.rejects(
    () => requireAdminContext({ requestContext: { authorizer: { userId: 'u-1', isAdmin: 'false' } } }),
    /Forbidden/
  );

  // An authorizer object without a userId falls back to the bearer token.
  const anonymous = await resolveOptionalAuthContext({ requestContext: { authorizer: {} } });
  assert.equal(anonymous, null);
}

function testHttpHelpers() {
  assert.equal(normalizeRoutePath('/api/products'), '/products');
  assert.equal(normalizeRoutePath('/store/products'), '/products');
  assert.equal(normalizeRoutePath('/store/orders'), '/orders');
  assert.equal(normalizeRoutePath('/store/admin/orders'), '/admin/orders');
  assert.equal(normalizeRoutePath('/store'), '/');
  assert.equal(normalizeRoutePath('/api'), '/');
  assert.equal(normalizeRoutePath('/products'), '/products');
  assert.equal(normalizeRoutePath('/storefront/products'), '/storefront/products');
  assert.equal(resolveRoutePath({ path: '/store/products', pathParameters: { proxy: 'products' } }), '/products');
  assert.equal(resolveRoutePath({ path: '/api/checkout', pathParameters: { proxy: 'checkout' } }), '/checkout');
  assert.equal(resolveRoutePath({ rawPath: '/store/products/garden-shirt' }), '/products/garden-shirt');
  assert.equal(resolveRoutePath({ path: '/orders', pathParameters: null }), '/orders');
  assert.equal(resolveRoutePath({ path: '/store/products', pathParameters: { proxy: '' } }), '/products');
  assert.equal(resolveRoutePath({}), '/');
  assert.equal(mapApiError(new Error('Product not found'), 'cid').statusCode, 404);
  assert.equal(mapApiError(new Error('Cart is empty'), 'cid').statusCode, 400);
  assert.equal(mapApiError(new Error('Authentication required'), 'cid').statusCode, 401);
  assert.equal(mapApiError(new Error('STRIPE_SECRET_KEY is not configured'), 'cid').statusCode, 503);
}

function testProductMapperExposesMultiImageContract() {
  const product = mapProduct({
    id: 'product-1',
    slug: 'seed-pack',
    name: 'Seed Pack',
    short_description: null,
    description: null,
    status: 'active',
    kind: 'merchandise',
    fulfillment_type: 'shipping',
    is_public: true,
    is_featured: false,
    currency: 'usd',
    unit_amount_cents: 1200,
    statement_descriptor: null,
    nonprofit_program: null,
    impact_summary: null,
    image_url: null,
    images: [{
      id: 'image-1',
      url: 'https://assets.example.test/store-products/seed/display.webp',
      thumbnail_url: 'https://assets.example.test/store-products/seed/thumbnail.webp'
    }],
    metadata: {},
    stripe_product_id: 'prod_1',
    stripe_price_id: 'price_1',
    created_at: '2026-04-27T00:00:00.000Z',
    updated_at: '2026-04-27T00:00:00.000Z'
  });

  assert.equal(product.image_url, 'https://assets.example.test/store-products/seed/display.webp');
  assert.deepEqual(product.image_urls, ['https://assets.example.test/store-products/seed/display.webp']);
  assert.equal(product.images.length, 1);
}

async function testStripeCheckoutSession() {
  const calls = [];
  const stripe = new StripeClient('sk_test_x', async (url, init) => {
    calls.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      async json() {
        return { id: 'cs_test_123', url: 'https://checkout.stripe.com/c/cs_test_123' };
      }
    };
  });

  const session = await stripe.createCheckoutSession({
    items: [
      { priceId: 'price_a', quantity: 2 },
      { priceId: 'price_b', quantity: 1 }
    ],
    successUrl: 'https://store.example.org/order-complete?session_id={CHECKOUT_SESSION_ID}',
    cancelUrl: 'https://store.example.org/cart',
    customerEmail: 'a@b.com',
    requiresShipping: true,
    metadata: { og_kind: 'store', og_user_id: 'user-1' }
  });

  assert.equal(session.id, 'cs_test_123');
  assert.match(session.url, /checkout\.stripe\.com/);
  assert.equal(calls.length, 1);
  const body = String(calls[0].init.body);
  assert.match(body, /mode=payment/);
  assert.match(body, /line_items%5B0%5D%5Bprice%5D=price_a/);
  assert.match(body, /line_items%5B0%5D%5Bquantity%5D=2/);
  assert.match(body, /line_items%5B1%5D%5Bprice%5D=price_b/);
  assert.match(body, /shipping_address_collection/);
  assert.match(body, /customer_email=a%40b.com/);
  assert.match(body, /metadata%5Bog_kind%5D=store/);
  assert.match(body, /metadata%5Bog_user_id%5D=user-1/);
}

function makeFakeDb({ existingOrderId = null, productLookup = {} } = {}) {
  const calls = {
    query: [],
    clientQuery: [],
    transactions: 0,
    inserts: { orders: [], items: [] }
  };
  let storedOrderId = existingOrderId;

  const handleClientQuery = async (sql, params = []) => {
    calls.clientQuery.push({ sql: sql.trim(), params });
    if (/from\s+store_orders\s+where\s+stripe_checkout_session_id/i.test(sql)) {
      return { rows: storedOrderId ? [{ id: storedOrderId }] : [] };
    }
    if (/^insert\s+into\s+store_orders/i.test(sql.trim())) {
      const newId = '00000000-0000-4000-8000-000000000001';
      storedOrderId = newId;
      calls.inserts.orders.push(params);
      return { rows: [{ id: newId }] };
    }
    if (/from\s+store_products\s+where\s+stripe_price_id/i.test(sql)) {
      const priceId = params[0];
      const product = productLookup[priceId];
      return { rows: product ? [product] : [] };
    }
    if (/^insert\s+into\s+store_order_items/i.test(sql.trim())) {
      calls.inserts.items.push(params);
      return { rows: [] };
    }
    throw new Error(`Unexpected client.query: ${sql}`);
  };

  return {
    db: {
      async query(sql, params = []) {
        calls.query.push({ sql: sql.trim(), params });
        if (/from\s+users\s+where\s+email/i.test(sql)) {
          // Return a mapped user when the test wires productLookup.__userByEmail.
          const email = params[0];
          const map = productLookup.__userByEmail ?? {};
          const id = map[email];
          return { rows: id ? [{ id }] : [] };
        }
        throw new Error(`Unexpected db.query: ${sql}`);
      },
      async withTransaction(fn) {
        calls.transactions += 1;
        return fn({ query: handleClientQuery });
      }
    },
    calls
  };
}

const sampleStripeSession = {
  id: 'cs_test_abc',
  payment_intent: 'pi_test_abc',
  customer: 'cus_test_abc',
  customer_email: 'alice@example.com',
  customer_details: {
    email: 'alice@example.com',
    name: 'Alice Adams',
    address: null
  },
  currency: 'usd',
  amount_total: 2900,
  amount_subtotal: 2500,
  total_details: { amount_tax: 0, amount_shipping: 400 },
  metadata: { og_kind: 'store' },
  shipping_details: {
    name: 'Alice Adams',
    address: {
      line1: '1 Main St',
      line2: null,
      city: 'Austin',
      state: 'TX',
      postal_code: '78701',
      country: 'US'
    }
  },
  line_items: {
    data: [
      {
        price: { id: 'price_seed', unit_amount: 2500 },
        quantity: 1,
        amount_total: 2500,
        description: 'Seed pack'
      }
    ]
  }
};

async function testRecordPaidOrderInfersUserFromEmail() {
  const fake = makeFakeDb({
    productLookup: {
      price_seed: {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        slug: 'okra-seed-pack',
        name: 'Okra Seed Pack',
        kind: 'merchandise'
      },
      __userByEmail: { 'alice@example.com': 'user-alice' }
    }
  });

  const orderId = await recordPaidOrder(sampleStripeSession, { db: fake.db });
  assert.equal(orderId, '00000000-0000-4000-8000-000000000001');
  assert.equal(fake.calls.transactions, 1);
  assert.equal(fake.calls.inserts.orders.length, 1);
  assert.equal(fake.calls.inserts.items.length, 1);

  const orderParams = fake.calls.inserts.orders[0];
  assert.equal(orderParams[0], 'user-alice', 'user_id should be inferred from email');
  assert.equal(orderParams[1], 'alice@example.com');
  assert.equal(orderParams[2], 'Alice Adams');
  assert.equal(orderParams[3], 'cs_test_abc');
  assert.equal(orderParams[4], 'pi_test_abc');
  assert.equal(orderParams[5], 'cus_test_abc');
  assert.equal(orderParams[6], 2500);
  assert.equal(orderParams[7], 400);
  assert.equal(orderParams[8], 0);
  assert.equal(orderParams[9], 2900);
  assert.equal(orderParams[10], 'usd');
  const shippingAddress = JSON.parse(orderParams[11]);
  assert.equal(shippingAddress.line1, '1 Main St');
  assert.equal(shippingAddress.country, 'US');

  const itemParams = fake.calls.inserts.items[0];
  assert.equal(itemParams[1], 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(itemParams[2], 'okra-seed-pack');
  assert.equal(itemParams[3], 'Okra Seed Pack');
  assert.equal(itemParams[4], 'merchandise');
  assert.equal(itemParams[5], 1);
  assert.equal(itemParams[6], 2500);
  assert.equal(itemParams[7], 2500);
  assert.equal(itemParams[8], 'price_seed');
}

async function testRecordPaidOrderUsesMetadataUserId() {
  const fake = makeFakeDb({
    productLookup: {
      price_seed: { id: 'p1', slug: 's', name: 'n', kind: 'donation' },
      __userByEmail: { 'alice@example.com': 'should-not-be-used' }
    }
  });

  const session = {
    ...sampleStripeSession,
    metadata: { og_kind: 'store', og_user_id: 'user-from-metadata' }
  };

  await recordPaidOrder(session, { db: fake.db });
  assert.equal(fake.calls.query.length, 0, 'should not query users when metadata user id present');

  const orderParams = fake.calls.inserts.orders[0];
  assert.equal(orderParams[0], 'user-from-metadata');
}

async function testRecordPaidOrderIsIdempotent() {
  const fake = makeFakeDb({
    existingOrderId: 'existing-order-id',
    productLookup: {
      price_seed: { id: 'p1', slug: 's', name: 'n', kind: 'donation' }
    }
  });

  const orderId = await recordPaidOrder(sampleStripeSession, { db: fake.db });
  assert.equal(orderId, 'existing-order-id');
  assert.equal(fake.calls.inserts.orders.length, 0);
  assert.equal(fake.calls.inserts.items.length, 0);
}

async function testRecordPaidOrderGuestKeepsUserNull() {
  const fake = makeFakeDb({
    productLookup: {
      price_seed: { id: 'p1', slug: 's', name: 'n', kind: 'donation' }
    }
  });

  await recordPaidOrder(sampleStripeSession, { db: fake.db });
  const orderParams = fake.calls.inserts.orders[0];
  assert.equal(orderParams[0], null, 'guest orders should leave user_id null');
  assert.equal(orderParams[1], 'alice@example.com', 'email is still recorded');
}

async function testRecordPaidOrderRequiresEmail() {
  const fake = makeFakeDb();
  const session = { ...sampleStripeSession, customer_email: null, customer_details: {} };
  await assert.rejects(() => recordPaidOrder(session, { db: fake.db }), /no customer email/);
}

function makeEventBridgeEvent({ id = 'cs_test_abc', type = 'checkout.session.completed', metadata = { og_kind: 'store' }, paymentStatus = 'paid' } = {}) {
  return {
    id: 'eb-evt-1',
    'detail-type': type,
    detail: {
      id: 'evt_1',
      type,
      data: {
        object: {
          id,
          metadata,
          payment_status: paymentStatus
        }
      }
    }
  };
}

async function testEventBridgeHappyPath() {
  let getSessionCalledWith = null;
  const stripeClient = {
    async getCheckoutSession(id) {
      getSessionCalledWith = id;
      return sampleStripeSession;
    }
  };
  const fake = makeFakeDb({
    productLookup: {
      price_seed: { id: 'p1', slug: 's', name: 'n', kind: 'donation' }
    }
  });

  const result = await handleStripeEventBridgeEvent(makeEventBridgeEvent(), {
    stripeClient,
    db: fake.db
  });

  assert.equal(result.handled, true);
  assert.equal(getSessionCalledWith, 'cs_test_abc');
  assert.equal(fake.calls.inserts.orders.length, 1);
}

async function testEventBridgeHandlesAsyncSucceeded() {
  const stripeClient = {
    async getCheckoutSession() {
      return sampleStripeSession;
    }
  };
  const fake = makeFakeDb({
    productLookup: {
      price_seed: { id: 'p1', slug: 's', name: 'n', kind: 'donation' }
    }
  });

  const result = await handleStripeEventBridgeEvent(
    makeEventBridgeEvent({ type: 'checkout.session.async_payment_succeeded' }),
    { stripeClient, db: fake.db }
  );

  assert.equal(result.handled, true);
  assert.equal(fake.calls.inserts.orders.length, 1);
}

async function testEventBridgeIgnoresDonationEvents() {
  // Donation checkouts come through the same partner bus. They have
  // metadata.donation_mode set and (importantly) lack og_kind=store, so the
  // store consumer must skip them so it doesn't insert spurious order rows.
  const stripeClient = {
    async getCheckoutSession() {
      throw new Error('should not be called for donation events');
    }
  };
  const fake = makeFakeDb();

  const result = await handleStripeEventBridgeEvent(
    makeEventBridgeEvent({ metadata: { donation_mode: 'one_time' } }),
    { stripeClient, db: fake.db }
  );

  assert.equal(result.handled, false);
  assert.match(result.reason, /not a store checkout session/);
  assert.equal(fake.calls.inserts.orders.length, 0);
}

async function testEventBridgeIgnoresUnpaidSessions() {
  const stripeClient = {
    async getCheckoutSession() {
      throw new Error('should not be called for unpaid sessions');
    }
  };

  const result = await handleStripeEventBridgeEvent(
    makeEventBridgeEvent({ paymentStatus: 'unpaid' }),
    { stripeClient }
  );

  assert.equal(result.handled, false);
  assert.match(result.reason, /payment_status=unpaid/);
}

async function testEventBridgeIgnoresUnsupportedDetailType() {
  const result = await handleStripeEventBridgeEvent(
    makeEventBridgeEvent({ type: 'charge.refunded' }),
    { stripeClient: { async getCheckoutSession() { throw new Error('nope'); } } }
  );

  assert.equal(result.handled, false);
  assert.match(result.reason, /unsupported detail-type/);
}

function testReadRawBodyDecodesBase64() {
  const payload = JSON.stringify({ items: [{ productId: 'x', quantity: 1 }] });
  const event = {
    body: Buffer.from(payload, 'utf8').toString('base64'),
    isBase64Encoded: true
  };
  assert.equal(readRawBody(event), payload);
}

function testParseJsonBodyDecodesBase64() {
  const payload = JSON.stringify({ items: ['hello'] });
  const event = {
    body: Buffer.from(payload, 'utf8').toString('base64'),
    isBase64Encoded: true
  };
  const parsed = parseJsonBody(event);
  assert.deepEqual(parsed, { items: ['hello'] });
}

function testParseJsonBodyHandlesPlainString() {
  const event = { body: '{"hello":"world"}' };
  assert.deepEqual(parseJsonBody(event), { hello: 'world' });
}

function testGetAllowedRedirectOriginsFromEnvList() {
  const origins = getAllowedRedirectOrigins({
    ALLOWED_CHECKOUT_REDIRECT_ORIGINS: 'https://store.example.org , https://admin.example.org'
  });
  assert.deepEqual(origins, ['https://store.example.org', 'https://admin.example.org']);
}

function testGetAllowedRedirectOriginsFromOrigin() {
  const origins = getAllowedRedirectOrigins({ ORIGIN: 'https://store.example.org/' });
  assert.deepEqual(origins, [
    'https://store.example.org',
    'http://localhost:5177',
    'http://localhost:4177'
  ]);
}

function testGetAllowedRedirectOriginsIgnoresWildcardOrigin() {
  const origins = getAllowedRedirectOrigins({ ORIGIN: '*' });
  assert.deepEqual(origins, ['http://localhost:5177', 'http://localhost:4177']);
}

const validCheckoutPayload = {
  items: [
    {
      productId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quantity: 1
    }
  ],
  success_url: 'https://store.example.org/order-complete?session_id={CHECKOUT_SESSION_ID}',
  cancel_url: 'https://store.example.org/cart'
};

async function testCheckoutRejectsAttackerControlledSuccessUrl() {
  const event = {};
  await assert.rejects(
    () =>
      createCheckoutSession(
        event,
        { ...validCheckoutPayload, success_url: 'https://evil.example/steal?session_id={CHECKOUT_SESSION_ID}' },
        { allowedRedirectOrigins: ['https://store.example.org'] }
      ),
    /success_url origin is not allowed/
  );
}

async function testCheckoutRejectsAttackerControlledCancelUrl() {
  const event = {};
  await assert.rejects(
    () =>
      createCheckoutSession(
        event,
        { ...validCheckoutPayload, cancel_url: 'https://evil.example/cart' },
        { allowedRedirectOrigins: ['https://store.example.org'] }
      ),
    /cancel_url origin is not allowed/
  );
}

async function testCheckoutRejectsMalformedRedirectUrl() {
  const event = {};
  await assert.rejects(
    () =>
      createCheckoutSession(
        event,
        { ...validCheckoutPayload, success_url: 'not-a-real-url' },
        { allowedRedirectOrigins: ['https://store.example.org'] }
      ),
    /success_url is not a valid URL|success_url origin is not allowed/
  );
}

async function testCheckoutRejectsNonHttpScheme() {
  const event = {};
  await assert.rejects(
    () =>
      createCheckoutSession(
        event,
        { ...validCheckoutPayload, success_url: 'javascript:alert(1)' },
        { allowedRedirectOrigins: ['https://store.example.org'] }
      ),
    /success_url/
  );
}

async function testRecordPaidOrderCapturesVariations() {
  // Two cart lines for the same product but different variations should
  // each get their own selection captured on the order item.
  const fake = makeFakeDb({
    productLookup: {
      price_shirt: {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        slug: 'tee',
        name: 'Tee',
        kind: 'merchandise'
      },
      __userByEmail: { 'alice@example.com': 'user-alice' }
    }
  });

  const session = {
    ...sampleStripeSession,
    metadata: {
      og_kind: 'store',
      og_var_0: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb|{"Color":"Red","Ink":"Black"}',
      og_var_1: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb|{"Color":"Blue","Ink":"White"}'
    },
    line_items: {
      data: [
        { price: { id: 'price_shirt', unit_amount: 2500 }, quantity: 1, amount_total: 2500 },
        { price: { id: 'price_shirt', unit_amount: 2500 }, quantity: 1, amount_total: 2500 }
      ]
    }
  };

  await recordPaidOrder(session, { db: fake.db });
  assert.equal(fake.calls.inserts.items.length, 2);
  const firstSelection = JSON.parse(fake.calls.inserts.items[0][9]);
  const secondSelection = JSON.parse(fake.calls.inserts.items[1][9]);
  assert.deepEqual(firstSelection, { Color: 'Red', Ink: 'Black' });
  assert.deepEqual(secondSelection, { Color: 'Blue', Ink: 'White' });
}

async function testRecordPaidOrderHandlesMissingVariationMetadata() {
  // Backwards-compat: existing sessions without og_var_* keys still record
  // cleanly, with selected_variations stored as null.
  const fake = makeFakeDb({
    productLookup: {
      price_seed: {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        slug: 'okra-seed-pack',
        name: 'Okra Seed Pack',
        kind: 'merchandise'
      },
      __userByEmail: { 'alice@example.com': 'user-alice' }
    }
  });

  await recordPaidOrder(sampleStripeSession, { db: fake.db });
  const itemParams = fake.calls.inserts.items[0];
  assert.equal(itemParams[9], null);
}

const FULFILL_ORDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeFulfillmentDb(order) {
  const state = { order: order ? { ...order } : null, updates: 0 };
  const client = {
    async query(sql, params) {
      if (sql.includes('update store_orders')) {
        state.updates += 1;
        state.order.fulfillment_status = params[1];
        return { rows: [{ ...state.order }] };
      }
      return { rows: state.order && params[0] === state.order.id ? [{ ...state.order }] : [] };
    }
  };
  const db = {
    async query() {
      return { rows: [] };
    },
    async withTransaction(fn) {
      return fn(client);
    }
  };
  return { db, state };
}

const paidOrderRow = {
  id: FULFILL_ORDER_ID,
  email: 'alice@example.com',
  status: 'paid',
  fulfillment_status: 'unfulfilled'
};

function setFulfillment(db, fulfillmentStatus, { id = FULFILL_ORDER_ID, verifyJwt = verifyJwtAsAdmin } = {}) {
  return setOrderFulfillment(
    { headers: { Authorization: 'Bearer signed.jwt' } },
    id,
    { fulfillmentStatus },
    { db, authOptions: { verifyJwt } }
  );
}

async function testSetOrderFulfillmentUpdatesAndIsIdempotent() {
  const { db, state } = makeFulfillmentDb(paidOrderRow);
  const first = await setFulfillment(db, 'shipped');
  assert.equal(first.id, FULFILL_ORDER_ID);
  assert.equal(first.fulfillmentStatus, 'shipped');
  assert.deepEqual(first.items, []);
  const second = await setFulfillment(db, 'shipped');
  assert.deepEqual(second, first);
  assert.equal(state.updates, 1);
}

async function testSetOrderFulfillmentUnknownOrder() {
  const { db } = makeFulfillmentDb(null);
  await assert.rejects(() => setFulfillment(db, 'shipped'), (error) => {
    assert.equal(mapApiError(error, 'c').statusCode, 404);
    return true;
  });
}

async function testSetOrderFulfillmentRefusesUnpaid() {
  for (const status of ['pending', 'failed', 'cancelled', 'refunded']) {
    const { db, state } = makeFulfillmentDb({ ...paidOrderRow, status });
    await assert.rejects(() => setFulfillment(db, 'fulfilled'), (error) => {
      assert.equal(mapApiError(error, 'c').statusCode, 409);
      return true;
    });
    assert.equal(state.updates, 0);
    // Repeating the status it already has is not a change, so it succeeds.
    assert.equal((await setFulfillment(db, 'unfulfilled')).fulfillmentStatus, 'unfulfilled');
  }
}

async function testSetOrderFulfillmentValidates() {
  const { db, state } = makeFulfillmentDb(paidOrderRow);
  await assert.rejects(() => setFulfillment(db, 'lost'), /fulfillmentStatus must be one of/);
  await assert.rejects(() => setFulfillment(db, undefined), /fulfillmentStatus must be one of/);
  await assert.rejects(() => setFulfillment(db, 'shipped', { id: 'nope' }), /valid UUID/);
  assert.equal(state.updates, 0);
}

async function testSetOrderFulfillmentRequiresAdmin() {
  const { db, state } = makeFulfillmentDb(paidOrderRow);
  await assert.rejects(
    () => setFulfillment(db, 'shipped', { verifyJwt: verifyJwtAsUser }),
    /Forbidden:/
  );
  assert.equal(state.updates, 0);
}

async function testSetOrderFulfillmentRoute() {
  const call = (isAdmin, body) => handler({
    httpMethod: 'PUT',
    path: `/admin/orders/${FULFILL_ORDER_ID}/fulfillment`,
    requestContext: { authorizer: { userId: 'u-1', isAdmin } },
    body: JSON.stringify(body)
  });
  assert.equal((await call('false', { fulfillmentStatus: 'shipped' })).statusCode, 403);
  assert.equal((await call('true', { fulfillmentStatus: 'lost' })).statusCode, 400);
}

// A fake orders table that applies the filters, order and limit in the SQL it is given.
function makeOrdersTable(rows) {
  return {
    async query(sql, params = []) {
      if (!sql.includes('from store_orders')) return { rows: [] };
      const filters = [...sql.matchAll(/o\.(status|fulfillment_status) = \$(\d+)/g)];
      const matching = rows.filter((row) => filters.every(([, column, n]) => row[column] === params[Number(n) - 1]));
      if (sql.includes('count(*)')) return { rows: [{ total: matching.length }] };
      const limit = Number(sql.match(/limit (\d+)/)[1]);
      return { rows: [...matching].sort((a, b) => b.created_at - a.created_at).slice(0, limit) };
    }
  };
}

function listOrders(db, queryStringParameters, verifyJwt = verifyJwtAsAdmin) {
  return listAdminOrders(
    { headers: { Authorization: 'Bearer signed.jwt' }, queryStringParameters },
    { db, authOptions: { verifyJwt } }
  );
}

async function testAdminOrdersFindOutstandingOrderBehind500() {
  const done = Array.from({ length: 500 }, (_, i) => ({
    id: `done-${i}`, status: 'paid', fulfillment_status: 'delivered', created_at: 1000 + i
  }));
  const waiting = { id: 'waiting', status: 'paid', fulfillment_status: 'unfulfilled', created_at: 1 };
  const db = makeOrdersTable([...done, waiting]);

  const everything = await listOrders(db);
  assert.equal(everything.items.length, 500);
  assert.equal(everything.total, 501);
  assert.ok(!everything.items.some((order) => order.id === 'waiting'));

  const toFulfill = await listOrders(db, { status: 'paid', fulfillmentStatus: 'unfulfilled' });
  assert.deepEqual(toFulfill.items.map((order) => order.id), ['waiting']);
  assert.equal(toFulfill.total, 1);
}

async function testAdminOrdersValidateFiltersAndAdmin() {
  const db = makeOrdersTable([]);
  await assert.rejects(() => listOrders(db, { status: 'lost' }), /status must be one of/);
  await assert.rejects(() => listOrders(db, { fulfillmentStatus: "x' or 1=1" }), /fulfillmentStatus must be one of/);
  await assert.rejects(() => listOrders(db, undefined, verifyJwtAsUser), /Forbidden:/);
  assert.deepEqual(await listOrders(db, { status: '' }), { items: [], total: 0 });
}

await testAdminOrdersFindOutstandingOrderBehind500();
await testAdminOrdersValidateFiltersAndAdmin();
await testSetOrderFulfillmentRoute();
await testSetOrderFulfillmentUpdatesAndIsIdempotent();
await testSetOrderFulfillmentUnknownOrder();
await testSetOrderFulfillmentRefusesUnpaid();
await testSetOrderFulfillmentValidates();
await testSetOrderFulfillmentRequiresAdmin();

await testResolveOptionalAuthContextAnonymous();
await testResolveOptionalAuthContextUser();
await testResolveOptionalAuthContextAdmin();
await testResolveOptionalAuthContextRejectsInvalid();
await testResolveOptionalAuthContextRejectsMalformedHeader();
await testRequireUserContextRejectsAnonymous();
await testRequireAdminContextRejectsNonAdmin();
await testRequireAdminContextAcceptsAdmin();
await testAuthorizerContextIsHonoredForDirectInvoke();
testHttpHelpers();
testProductMapperExposesMultiImageContract();
await testStripeCheckoutSession();
await testRecordPaidOrderInfersUserFromEmail();
await testRecordPaidOrderUsesMetadataUserId();
await testRecordPaidOrderIsIdempotent();
await testRecordPaidOrderGuestKeepsUserNull();
await testRecordPaidOrderRequiresEmail();
await testEventBridgeHappyPath();
await testEventBridgeHandlesAsyncSucceeded();
await testEventBridgeIgnoresDonationEvents();
await testEventBridgeIgnoresUnpaidSessions();
await testEventBridgeIgnoresUnsupportedDetailType();
testReadRawBodyDecodesBase64();
testParseJsonBodyDecodesBase64();
testParseJsonBodyHandlesPlainString();
testGetAllowedRedirectOriginsFromEnvList();
testGetAllowedRedirectOriginsFromOrigin();
testGetAllowedRedirectOriginsIgnoresWildcardOrigin();
await testCheckoutRejectsAttackerControlledSuccessUrl();
await testCheckoutRejectsAttackerControlledCancelUrl();
await testCheckoutRejectsMalformedRedirectUrl();
await testCheckoutRejectsNonHttpScheme();
await testRecordPaidOrderCapturesVariations();
await testRecordPaidOrderHandlesMissingVariationMetadata();
console.log('store api tests passed');
