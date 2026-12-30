import * as defaultDb from './db.mjs';
import {
  requireAdminContext,
  requireUserContext,
  resolveOptionalAuthContext
} from './auth.mjs';
import { loadProductsForCheckout } from './products.mjs';
import { StripeClient } from './stripe.mjs';

const { query, withTransaction } = defaultDb;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const FULFILLMENT_STATUSES = ['unfulfilled', 'fulfilled', 'shipped', 'delivered'];

const ORDER_SELECT_COLUMNS = `
  o.id, o.user_id, o.email, o.customer_name,
  o.stripe_checkout_session_id, o.stripe_payment_intent_id, o.stripe_customer_id,
  o.subtotal_cents, o.shipping_cents, o.tax_cents, o.total_cents, o.currency,
  o.status, o.fulfillment_status, o.shipping_address, o.metadata,
  o.created_at, o.updated_at, o.paid_at
`;

const ORDER_ITEM_SELECT_COLUMNS = `
  i.id, i.order_id, i.product_id, i.product_slug, i.product_name, i.product_kind,
  i.quantity, i.unit_amount_cents, i.total_cents, i.stripe_price_id,
  i.selected_variations
`;

function resolveSelectedVariations(product, selected) {
  const definedVariations = Array.isArray(product.variations) ? product.variations : [];
  const hasSelection = selected && typeof selected === 'object' && Object.keys(selected).length > 0;

  if (definedVariations.length === 0) {
    if (hasSelection) {
      throw new Error(`Product ${product.name} does not accept variations.`);
    }
    return null;
  }

  if (!hasSelection) {
    throw new Error(`Please choose ${definedVariations.map((v) => v.name).join(' and ')} for ${product.name}.`);
  }

  const resolved = {};
  for (const variation of definedVariations) {
    const chosen = selected[variation.name];
    if (typeof chosen !== 'string' || chosen.trim().length === 0) {
      throw new Error(`Please choose a ${variation.name} for ${product.name}.`);
    }
    const match = variation.values.find(
      (value) => value.toLowerCase() === chosen.trim().toLowerCase()
    );
    if (!match) {
      throw new Error(`"${chosen}" is not a valid ${variation.name} for ${product.name}.`);
    }
    resolved[variation.name] = match;
  }
  return resolved;
}

// Stripe Checkout doesn't support per-line metadata when referencing an
// existing Price, so we encode the cart's variation selections into session
// metadata. Keys are namespaced as og_var_<index> with values "<productId>|<json>"
// to keep within Stripe's 500-char-per-value / 50-key limits while preserving
// per-line ordering. recordPaidOrder() reads these back when persisting items.
function buildVariationMetadata(lineItems) {
  const metadata = {};
  lineItems.forEach((line, index) => {
    if (!line.selectedVariations) return;
    metadata[`og_var_${index}`] = `${line.product.id}|${JSON.stringify(line.selectedVariations)}`;
  });
  return metadata;
}

function parseVariationMetadata(sessionMetadata) {
  // Returns a list aligned to the cart's original order: [{ productId, variations }].
  // Falls back to empty when no variation keys are present.
  if (!sessionMetadata) return [];
  const entries = [];
  for (const [key, value] of Object.entries(sessionMetadata)) {
    const match = /^og_var_(\d+)$/.exec(key);
    if (!match || typeof value !== 'string') continue;
    const sep = value.indexOf('|');
    if (sep < 0) continue;
    const productId = value.slice(0, sep);
    try {
      const variations = JSON.parse(value.slice(sep + 1));
      if (variations && typeof variations === 'object' && !Array.isArray(variations)) {
        entries.push({ index: Number(match[1]), productId, variations });
      }
    } catch {
      // Bad metadata — skip rather than failing the order recording.
    }
  }
  return entries.sort((a, b) => a.index - b.index);
}

function mapOrder(orderRow, items) {
  return {
    id: orderRow.id,
    userId: orderRow.user_id,
    email: orderRow.email,
    customerName: orderRow.customer_name,
    stripeCheckoutSessionId: orderRow.stripe_checkout_session_id,
    stripePaymentIntentId: orderRow.stripe_payment_intent_id,
    stripeCustomerId: orderRow.stripe_customer_id,
    subtotalCents: orderRow.subtotal_cents,
    shippingCents: orderRow.shipping_cents,
    taxCents: orderRow.tax_cents,
    totalCents: orderRow.total_cents,
    currency: orderRow.currency,
    status: orderRow.status,
    fulfillmentStatus: orderRow.fulfillment_status,
    shippingAddress: orderRow.shipping_address ?? null,
    metadata: orderRow.metadata ?? {},
    items: items.map((item) => ({
      id: item.id,
      productId: item.product_id,
      productSlug: item.product_slug,
      productName: item.product_name,
      productKind: item.product_kind,
      quantity: item.quantity,
      unitAmountCents: item.unit_amount_cents,
      totalCents: item.total_cents,
      stripePriceId: item.stripe_price_id,
      selectedVariations: item.selected_variations ?? null
    })),
    createdAt: orderRow.created_at?.toISOString?.() ?? orderRow.created_at,
    updatedAt: orderRow.updated_at?.toISOString?.() ?? orderRow.updated_at,
    paidAt: orderRow.paid_at?.toISOString?.() ?? orderRow.paid_at
  };
}

async function loadOrdersWithItems(rows, run = query) {
  if (rows.length === 0) return [];
  const orderIds = rows.map((row) => row.id);
  const itemsResult = await run(
    `select ${ORDER_ITEM_SELECT_COLUMNS}
       from store_order_items i
      where i.order_id = any($1::uuid[])
      order by i.created_at asc`,
    [orderIds]
  );
  const itemsByOrder = new Map();
  for (const item of itemsResult.rows) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.order_id, list);
  }
  return rows.map((row) => mapOrder(row, itemsByOrder.get(row.id) ?? []));
}

// Origins permitted for Stripe Checkout success_url / cancel_url. Anyone can
// hit /checkout (anonymous endpoint), so without this allowlist an attacker
// could create a session that redirects through their own host and harvest
// the CHECKOUT_SESSION_ID (which is then a bearer token to /orders/by-session
// containing customer email + shipping address + line items).
export function getAllowedRedirectOrigins(env = process.env) {
  const explicit = env.ALLOWED_CHECKOUT_REDIRECT_ORIGINS;
  if (explicit) {
    return explicit
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const origins = [];
  if (env.ORIGIN && env.ORIGIN !== '*') {
    origins.push(env.ORIGIN.replace(/\/+$/, ''));
  }
  // Dev fallbacks so localhost still works without explicit configuration.
  origins.push('http://localhost:5177', 'http://localhost:4177');
  return origins;
}

function assertAllowedRedirectUrl(url, fieldName, allowedOrigins) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new Error(`Validation: ${fieldName} is required`);
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Validation: ${fieldName} is not a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Validation: ${fieldName} must use http or https`);
  }
  const origin = parsed.origin;
  if (!allowedOrigins.includes(origin)) {
    throw new Error(`Validation: ${fieldName} origin is not allowed`);
  }
}

function getRequestOrigin(event) {
  const headers = event?.headers ?? {};
  return headers.origin ?? headers.Origin ?? null;
}

function validateCheckoutPayload(payload, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Request body is required');
  }

  const items = payload.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Cart is empty');
  }

  for (const item of items) {
    if (!item || typeof item !== 'object') {
      throw new Error('Validation: each item must be an object');
    }
    if (typeof item.productId !== 'string' || !UUID_PATTERN.test(item.productId)) {
      throw new Error('Validation: productId must be a valid UUID');
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 999) {
      throw new Error('Quantity must be an integer between 1 and 999');
    }
    if (item.selectedVariations !== undefined && item.selectedVariations !== null) {
      if (
        typeof item.selectedVariations !== 'object'
        || Array.isArray(item.selectedVariations)
      ) {
        throw new Error('Validation: selectedVariations must be an object');
      }
      for (const [key, value] of Object.entries(item.selectedVariations)) {
        if (typeof key !== 'string' || key.length === 0 || key.length > 60) {
          throw new Error('Validation: variation name is invalid');
        }
        if (typeof value !== 'string' || value.length === 0 || value.length > 100) {
          throw new Error('Validation: variation value is invalid');
        }
      }
    }
  }

  const allowedOrigins = [...(options.allowedRedirectOrigins ?? getAllowedRedirectOrigins())];
  if (options.requestOrigin && !allowedOrigins.includes(options.requestOrigin)) {
    allowedOrigins.push(options.requestOrigin);
  }
  assertAllowedRedirectUrl(payload.success_url, 'success_url', allowedOrigins);
  assertAllowedRedirectUrl(payload.cancel_url, 'cancel_url', allowedOrigins);
}

export async function createCheckoutSession(event, payload, options = {}) {
  validateCheckoutPayload(payload, {
    allowedRedirectOrigins: options.allowedRedirectOrigins,
    requestOrigin: getRequestOrigin(event)
  });
  const auth = (await resolveOptionalAuthContext(event, options.authOptions)) ?? {
    userId: null,
    email: null,
    isAdmin: false
  };

  const productIds = payload.items.map((item) => item.productId);
  const products = await loadProductsForCheckout(productIds);
  if (products.length !== productIds.length) {
    throw new Error('One or more products in your cart are no longer available.');
  }

  const productById = new Map(products.map((p) => [p.id, p]));
  const lineItems = payload.items.map((item) => {
    const product = productById.get(item.productId);
    if (!product) {
      throw new Error('One or more products in your cart are no longer available.');
    }
    if (product.status !== 'active' || !product.is_public) {
      throw new Error(`Product ${product.name} is no longer available.`);
    }
    const selectedVariations = resolveSelectedVariations(product, item.selectedVariations);
    return { product, quantity: item.quantity, selectedVariations };
  });

  const currencies = new Set(lineItems.map((line) => line.product.currency.toLowerCase()));
  if (currencies.size > 1) {
    throw new Error('Mismatched currencies in cart. Please remove items with different currencies.');
  }

  const requiresShipping = lineItems.some(
    (line) => line.product.fulfillment_type === 'shipping'
  );

  const stripe = options.stripeClient ?? StripeClient.fromEnv();

  const customerEmail =
    typeof payload.customer_email === 'string' && payload.customer_email.trim().length > 0
      ? payload.customer_email.trim()
      : auth.email ?? undefined;

  const variationMetadata = buildVariationMetadata(lineItems);

  const session = await stripe.createCheckoutSession({
    items: lineItems.map((line) => ({
      priceId: line.product.stripe_price_id,
      quantity: line.quantity
    })),
    successUrl: payload.success_url,
    cancelUrl: payload.cancel_url,
    customerEmail,
    requiresShipping,
    metadata: {
      og_kind: 'store',
      og_user_id: auth.userId ?? '',
      og_product_ids: lineItems.map((line) => line.product.id).join(','),
      ...variationMetadata
    }
  });

  return {
    sessionId: session.id,
    url: session.url
  };
}

function extractShippingAddress(stripeSession) {
  const collected = stripeSession?.shipping_details ?? stripeSession?.customer_details;
  const address = collected?.address;
  if (!address) return null;
  return {
    name: collected?.name ?? null,
    line1: address.line1 ?? null,
    line2: address.line2 ?? null,
    city: address.city ?? null,
    state: address.state ?? null,
    postal_code: address.postal_code ?? null,
    country: address.country ?? null
  };
}

async function findUserIdByEmail(email, db) {
  if (!email) return null;
  const result = await db.query(
    `select id from users where email = $1 and deleted_at is null limit 1`,
    [email]
  );
  return result.rows[0]?.id ?? null;
}

export async function recordPaidOrder(stripeSession, options = {}) {
  const db = options.db ?? { query, withTransaction };
  const sessionId = stripeSession.id;
  if (!sessionId) {
    throw new Error('Stripe session is missing id');
  }

  const paymentIntentId =
    typeof stripeSession.payment_intent === 'string'
      ? stripeSession.payment_intent
      : stripeSession.payment_intent?.id ?? null;
  const stripeCustomerId =
    typeof stripeSession.customer === 'string'
      ? stripeSession.customer
      : stripeSession.customer?.id ?? null;

  const email =
    stripeSession.customer_details?.email ??
    stripeSession.customer_email ??
    null;
  if (!email) {
    throw new Error('Stripe session has no customer email; cannot record order');
  }

  const customerName = stripeSession.customer_details?.name ?? null;
  const currency = String(stripeSession.currency ?? 'usd').toLowerCase();

  const totalCents = Number.isInteger(stripeSession.amount_total)
    ? stripeSession.amount_total
    : 0;
  const subtotalCents = Number.isInteger(stripeSession.amount_subtotal)
    ? stripeSession.amount_subtotal
    : totalCents;
  const taxCents = Number.isInteger(stripeSession.total_details?.amount_tax)
    ? stripeSession.total_details.amount_tax
    : 0;
  const shippingCents = Number.isInteger(stripeSession.total_details?.amount_shipping)
    ? stripeSession.total_details.amount_shipping
    : 0;

  const metadataUserId =
    typeof stripeSession.metadata?.og_user_id === 'string' &&
    stripeSession.metadata.og_user_id.length > 0
      ? stripeSession.metadata.og_user_id
      : null;

  const userId = metadataUserId ?? (await findUserIdByEmail(email, db));
  const shippingAddress = extractShippingAddress(stripeSession);

  const lineItems = stripeSession.line_items?.data ?? [];
  const variationEntries = parseVariationMetadata(stripeSession.metadata);
  // Track which entries we've consumed so two cart lines for the same product
  // (different variations) each get their own selection rather than colliding.
  const consumedVariationIndexes = new Set();

  return db.withTransaction(async (client) => {
    const existing = await client.query(
      `select id from store_orders where stripe_checkout_session_id = $1 limit 1`,
      [sessionId]
    );
    if (existing.rows.length > 0) {
      // Idempotent: already recorded.
      return existing.rows[0].id;
    }

    const orderResult = await client.query(
      `insert into store_orders (
         user_id, email, customer_name,
         stripe_checkout_session_id, stripe_payment_intent_id, stripe_customer_id,
         subtotal_cents, shipping_cents, tax_cents, total_cents, currency,
         status, fulfillment_status, shipping_address, paid_at
       )
       values (
         $1, $2, $3,
         $4, $5, $6,
         $7, $8, $9, $10, $11,
         'paid', 'unfulfilled', $12, now()
       )
       returning id`,
      [
        userId,
        email,
        customerName,
        sessionId,
        paymentIntentId,
        stripeCustomerId,
        subtotalCents,
        shippingCents,
        taxCents,
        totalCents,
        currency,
        shippingAddress ? JSON.stringify(shippingAddress) : null
      ]
    );
    const orderId = orderResult.rows[0].id;

    for (const line of lineItems) {
      const stripePriceId = line.price?.id ?? null;
      const productLookup = stripePriceId
        ? await client.query(
            `select id, slug, name, kind::text as kind
               from store_products
              where stripe_price_id = $1
              limit 1`,
            [stripePriceId]
          )
        : { rows: [] };
      const product = productLookup.rows[0];
      const quantity = line.quantity ?? 1;
      const unitAmountCents = line.price?.unit_amount ?? Math.round((line.amount_total ?? 0) / quantity);
      const totalLineCents = line.amount_total ?? unitAmountCents * quantity;

      let selectedVariations = null;
      if (product?.id) {
        const matchIndex = variationEntries.findIndex(
          (entry) => entry.productId === product.id && !consumedVariationIndexes.has(entry.index)
        );
        if (matchIndex >= 0) {
          const entry = variationEntries[matchIndex];
          consumedVariationIndexes.add(entry.index);
          selectedVariations = entry.variations;
        }
      }

      await client.query(
        `insert into store_order_items (
           order_id, product_id, product_slug, product_name, product_kind,
           quantity, unit_amount_cents, total_cents, stripe_price_id,
           selected_variations
         )
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [
          orderId,
          product?.id ?? null,
          product?.slug ?? line.description ?? 'unknown',
          product?.name ?? line.description ?? 'Unknown product',
          product?.kind ?? 'other',
          quantity,
          unitAmountCents,
          totalLineCents,
          stripePriceId,
          selectedVariations ? JSON.stringify(selectedVariations) : null
        ]
      );
    }

    return orderId;
  });
}

// Events the Stripe partner integration delivers to our EventBridge bus
// that this consumer recognises. checkout.session.completed covers
// synchronous payment methods; checkout.session.async_payment_succeeded
// covers ACH and other delayed methods that complete later.
const SUPPORTED_DETAIL_TYPES = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]);

export async function handleStripeEventBridgeEvent(event, options = {}) {
  const detail = event?.detail ?? event;
  const detailType = event?.['detail-type'] ?? detail?.type ?? '';

  if (!SUPPORTED_DETAIL_TYPES.has(detailType)) {
    return { handled: false, reason: `unsupported detail-type=${detailType}` };
  }

  const sessionPreview = detail?.data?.object;
  if (!sessionPreview?.id) {
    throw new Error('Stripe event missing data.object.id');
  }

  // Donations and store checkouts share the same Stripe account and the
  // same partner event bus, so multiple consumers see every event. We
  // identify the store's own sessions via metadata.og_kind and ignore the
  // rest (donation webhooks set metadata.donation_mode instead).
  if (sessionPreview?.metadata?.og_kind !== 'store') {
    return { handled: false, reason: 'not a store checkout session' };
  }

  const paymentStatus = sessionPreview.payment_status;
  if (paymentStatus && paymentStatus !== 'paid' && paymentStatus !== 'no_payment_required') {
    return { handled: false, reason: `payment_status=${paymentStatus}` };
  }

  // The EventBridge payload may not include line_items / shipping_details,
  // so always re-fetch the session with the necessary expansions.
  const stripe = options.stripeClient ?? StripeClient.fromEnv();
  const fullSession = await stripe.getCheckoutSession(sessionPreview.id);
  const orderId = await recordPaidOrder(fullSession, { db: options.db });

  return { handled: true, orderId };
}

export async function getOrderByStripeSession(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new Error('Validation: sessionId is required');
  }
  const result = await query(
    `select ${ORDER_SELECT_COLUMNS}
       from store_orders o
      where o.stripe_checkout_session_id = $1
      limit 1`,
    [sessionId.trim()]
  );
  if (result.rows.length === 0) {
    throw new Error('Order not found');
  }
  const [order] = await loadOrdersWithItems(result.rows);
  return order;
}

export async function listMyOrders(event, options = {}) {
  const auth = await requireUserContext(event, options.authOptions);

  const result = await query(
    `select ${ORDER_SELECT_COLUMNS}
       from store_orders o
      where o.user_id = $1
      order by o.created_at desc
      limit 200`,
    [auth.userId]
  );
  return { items: await loadOrdersWithItems(result.rows) };
}

const ORDER_STATUSES = ['pending', 'paid', 'failed', 'cancelled', 'refunded'];
const ADMIN_ORDER_LIMIT = 500;

// Filters apply before the limit, so an old order still waiting to be fulfilled
// is never hidden behind newer finished ones. `total` counts every match.
export async function listAdminOrders(event, options = {}) {
  await requireAdminContext(event, options.authOptions);

  const params = event?.queryStringParameters ?? {};
  const filters = [
    ['status', 'o.status', 'store_order_status', ORDER_STATUSES],
    ['fulfillmentStatus', 'o.fulfillment_status', 'store_order_fulfillment_status', FULFILLMENT_STATUSES]
  ];
  const where = [];
  const values = [];
  for (const [name, column, type, allowed] of filters) {
    const value = params[name];
    if (value === undefined || value === null || value === '') continue;
    if (!allowed.includes(value)) {
      throw new Error(`Validation: ${name} must be one of ${allowed.join(', ')}`);
    }
    values.push(value);
    where.push(`${column} = $${values.length}::${type}`);
  }
  const condition = where.length ? `where ${where.join(' and ')}` : '';

  const run = options.db?.query ?? query;
  const [result, count] = await Promise.all([
    run(
      `select ${ORDER_SELECT_COLUMNS}
         from store_orders o
        ${condition}
        order by o.created_at desc
        limit ${ADMIN_ORDER_LIMIT}`,
      values
    ),
    run(`select count(*)::int as total from store_orders o ${condition}`, values)
  ]);
  return {
    items: await loadOrdersWithItems(result.rows, run),
    total: count.rows[0]?.total ?? result.rows.length
  };
}

// Sets where a paid order is in fulfillment. Any status can follow any other so
// mistakes can be corrected; repeating the current status changes nothing.
export async function setOrderFulfillment(event, orderId, payload, options = {}) {
  await requireAdminContext(event, options.authOptions);

  if (!UUID_PATTERN.test(orderId ?? '')) {
    throw new Error('Validation: order id must be a valid UUID');
  }
  const fulfillmentStatus = payload?.fulfillmentStatus;
  if (!FULFILLMENT_STATUSES.includes(fulfillmentStatus)) {
    throw new Error(
      `Validation: fulfillmentStatus must be one of ${FULFILLMENT_STATUSES.join(', ')}`
    );
  }

  const db = options.db ?? { query, withTransaction };
  const row = await db.withTransaction(async (client) => {
    const existing = await client.query(
      `select ${ORDER_SELECT_COLUMNS}
         from store_orders o
        where o.id = $1
          for update`,
      [orderId]
    );
    const current = existing.rows[0];
    if (!current) {
      throw new Error('Order not found');
    }
    if (current.fulfillment_status === fulfillmentStatus) {
      return current;
    }
    if (fulfillmentStatus !== 'unfulfilled' && current.status !== 'paid') {
      throw new Error(
        `Conflict: only paid orders can be fulfilled (this order is ${current.status})`
      );
    }
    const updated = await client.query(
      `update store_orders as o
          set fulfillment_status = $2::store_order_fulfillment_status,
              updated_at = now()
        where o.id = $1
        returning ${ORDER_SELECT_COLUMNS}`,
      [orderId, fulfillmentStatus]
    );
    return updated.rows[0];
  });

  const [order] = await loadOrdersWithItems([row], db.query);
  return order;
}
