import { Router } from '@aws-lambda-powertools/event-handler/http';
import { Logger } from '@aws-lambda-powertools/logger';
import {
  errorResponse,
  getCorrelationId,
  jsonResponse,
  mapApiError,
  normalizeRoutePath,
  parseJsonBody
} from '../services/http.mjs';
import {
  archiveStoreProduct,
  createStoreProduct,
  listAdminProducts,
  listPublicProducts,
  updateStoreProduct
} from '../services/store.mjs';
import {
  completeStoreProductImageUpload,
  createStoreProductImageUploadIntent
} from '../services/store-images.mjs';
import { listActivity } from '../services/activity.mjs';
import { LedgerError, readEntries, saveEntry } from '../services/ledger.mjs';
import { readContributions, saveContribution } from '../services/in-kind.mjs';
import { readDonations, saveDonation } from '../services/offline-donations.mjs';
import { getRevenueSummary } from '../services/finance.mjs';
import {
  getNewsletterOverview,
  getNewsletterSubscriber,
  listNewsletterSubscribers
} from '../services/newsletter.mjs';
import {
  listImpactMetrics,
  replaceImpactMetrics
} from '../services/impact.mjs';
import {
  listTestimonials,
  replaceTestimonials
} from '../services/testimonials.mjs';
import { getSiteAnnouncement, saveSiteAnnouncement } from '../services/site-announcement.mjs';
import {
  createWorkshop,
  createWorkshopImageUploadIntent,
  deleteWorkshop,
  getAdminWorkshop,
  listAdminWorkshops,
  listWorkshopSignups,
  updateWorkshop
} from '../services/workshops.mjs';
import { handlePartnerRequest, isPartnerPath } from './partner-routes.mjs';

const app = new Router();
const logger = new Logger({ serviceName: 'admin-api', logLevel: 'DEBUG' });

function logRouteHit(route, event) {
  logger.info('Route matched', {
    route,
    correlationId: getCorrelationId(event),
    method: event?.requestContext?.http?.method ?? event?.httpMethod,
    path: event?.rawPath ?? event?.path,
    authorizer: event?.requestContext?.authorizer
  });
}

app.get('/store/products', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /store/products', event);

  try {
    const result = await listPublicProducts();
    logger.debug('GET /store/products result', { itemCount: result?.items?.length });
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /store/products failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.get('/admin/store/products', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/store/products', event);

  try {
    const result = await listAdminProducts(event);
    logger.debug('GET /admin/store/products result', { itemCount: result?.items?.length });
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/store/products failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.post('/admin/store/products', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('POST /admin/store/products', event);

  try {
    const payload = parseJsonBody(event);
    const result = await createStoreProduct(event, payload);
    return jsonResponse(201, result, correlationId);
  } catch (error) {
    logger.error('POST /admin/store/products failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.post('/admin/store/product-images', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('POST /admin/store/product-images', event);

  try {
    const payload = parseJsonBody(event);
    const result = await createStoreProductImageUploadIntent(event, payload);
    return jsonResponse(201, result, correlationId);
  } catch (error) {
    logger.error('POST /admin/store/product-images failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.get('/admin/activity', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/activity', event);

  try {
    const params = event?.queryStringParameters ?? {};
    const result = await listActivity({
      cursor: params?.cursor,
      limit: params?.limit,
      detailType: params?.detailType
    });
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/activity failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.get('/admin/workshops', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/workshops', event);

  try {
    const result = await listAdminWorkshops(event);
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/workshops failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.post('/admin/workshops', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('POST /admin/workshops', event);

  try {
    const payload = parseJsonBody(event);
    const result = await createWorkshop(event, payload);
    return jsonResponse(201, result, correlationId);
  } catch (error) {
    logger.error('POST /admin/workshops failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.post('/admin/workshops/image-upload-intent', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('POST /admin/workshops/image-upload-intent', event);

  try {
    const payload = parseJsonBody(event);
    const result = await createWorkshopImageUploadIntent(event, payload);
    return jsonResponse(201, result, correlationId);
  } catch (error) {
    logger.error('POST /admin/workshops/image-upload-intent failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.get('/admin/impact-metrics', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/impact-metrics', event);

  try {
    const result = await listImpactMetrics();
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/impact-metrics failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.put('/admin/impact-metrics', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('PUT /admin/impact-metrics', event);

  try {
    const payload = parseJsonBody(event);
    const result = await replaceImpactMetrics(event, payload);
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('PUT /admin/impact-metrics failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.get('/admin/testimonials', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/testimonials', event);

  try {
    const result = await listTestimonials();
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/testimonials failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.put('/admin/testimonials', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('PUT /admin/testimonials', event);

  try {
    const payload = parseJsonBody(event);
    const result = await replaceTestimonials(event, payload);
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('PUT /admin/testimonials failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

app.get('/admin/site-announcement', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/site-announcement', event);

  try {
    const result = await getSiteAnnouncement();
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/site-announcement failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return mapApiError(error, correlationId);
  }
});

app.put('/admin/site-announcement', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('PUT /admin/site-announcement', event);

  try {
    const payload = parseJsonBody(event);
    const result = await saveSiteAnnouncement(event, payload);
    logger.info('Site announcement saved', { correlationId, enabled: result.enabled });
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('PUT /admin/site-announcement failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return mapApiError(error, correlationId);
  }
});

async function ledgerRoute({ event }) {
  const correlationId = getCorrelationId(event);
  const method = event.requestContext?.http?.method ?? event.httpMethod;
  logRouteHit(method + ' /admin/finance/entries', event);
  try {
    const result = method === 'PUT'
      ? await saveEntry(event, parseJsonBody(event))
      : await readEntries(event);
    const response = jsonResponse(200, result, correlationId);
    response.headers['cache-control'] = 'private, no-store';
    return response;
  } catch (error) {
    if (error instanceof LedgerError) return errorResponse(error.status, error.message, correlationId);
    const response = mapApiError(error, correlationId);
    if (response.statusCode !== 500) return response;
    logger.error('Finance entry request failed', { correlationId, method, errorName: error.name });
    return errorResponse(500, 'Unable to access finance entries.', correlationId);
  }
}

app.get('/admin/finance/entries', ledgerRoute);
app.put('/admin/finance/entries', ledgerRoute);

async function inKindRoute({ event }) {
  const correlationId = getCorrelationId(event);
  const method = event.requestContext?.http?.method ?? event.httpMethod;
  logRouteHit(method + ' /admin/finance/in-kind', event);
  try {
    const result = method === 'PUT'
      ? await saveContribution(event, parseJsonBody(event))
      : await readContributions(event);
    const response = jsonResponse(200, result, correlationId);
    response.headers['cache-control'] = 'private, no-store';
    return response;
  } catch (error) {
    if (error instanceof LedgerError) return errorResponse(error.status, error.message, correlationId);
    const response = mapApiError(error, correlationId);
    if (response.statusCode !== 500) return response;
    logger.error('In-kind contribution request failed', { correlationId, method, errorName: error.name });
    return errorResponse(500, 'Unable to access in-kind contributions.', correlationId);
  }
}

app.get('/admin/finance/in-kind', inKindRoute);
app.put('/admin/finance/in-kind', inKindRoute);

async function offlineDonationRoute({ event }) {
  const correlationId = getCorrelationId(event);
  const method = event.requestContext?.http?.method ?? event.httpMethod;
  logRouteHit(method + ' /admin/finance/offline-donations', event);
  try {
    const result = method === 'PUT'
      ? await saveDonation(event, parseJsonBody(event))
      : await readDonations(event);
    const response = jsonResponse(200, result, correlationId);
    response.headers['cache-control'] = 'private, no-store';
    return response;
  } catch (error) {
    if (error instanceof LedgerError) return errorResponse(error.status, error.message, correlationId);
    const response = mapApiError(error, correlationId);
    if (response.statusCode !== 500) return response;
    logger.error('Offline donation request failed', { correlationId, method, errorName: error.name });
    return errorResponse(500, 'Unable to access offline donations.', correlationId);
  }
}

app.get('/admin/finance/offline-donations', offlineDonationRoute);
app.put('/admin/finance/offline-donations', offlineDonationRoute);

app.get('/admin/finance/revenue', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/finance/revenue', event);

  try {
    const params = event?.queryStringParameters ?? {};
    const result = await getRevenueSummary({
      from: params?.from,
      to: params?.to,
      granularity: params?.granularity
    });
    return jsonResponse(200, result, correlationId);
  } catch (error) {
    logger.error('GET /admin/finance/revenue failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });
    return mapApiError(error, correlationId);
  }
});

// Newsletter responses carry subscriber data; keep them out of browser and
// intermediary caches.
function noStore(response) {
  return { ...response, headers: { ...response.headers, 'cache-control': 'no-store' } };
}

app.get('/admin/newsletter/overview', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/newsletter/overview', event);

  try {
    const result = await getNewsletterOverview(event, { correlationId, logger });
    return noStore(jsonResponse(200, result, correlationId));
  } catch (error) {
    logger.error('GET /admin/newsletter/overview failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return noStore(mapApiError(error, correlationId));
  }
});

app.get('/admin/newsletter/subscribers', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/newsletter/subscribers', event);

  try {
    const result = await listNewsletterSubscribers(event, { correlationId });
    logger.debug('GET /admin/newsletter/subscribers result', { itemCount: result.total });
    return noStore(jsonResponse(200, result, correlationId));
  } catch (error) {
    logger.error('GET /admin/newsletter/subscribers failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return noStore(mapApiError(error, correlationId));
  }
});

// Email travels in the query string, not the path, so it stays out of the
// route and path fields this handler logs.
app.get('/admin/newsletter/subscriber', async ({ event }) => {
  const correlationId = getCorrelationId(event);
  logRouteHit('GET /admin/newsletter/subscriber', event);

  try {
    const email = event?.queryStringParameters?.email;
    const result = await getNewsletterSubscriber(event, email, { correlationId });
    return noStore(jsonResponse(200, result, correlationId));
  } catch (error) {
    logger.error('GET /admin/newsletter/subscriber failed', {
      correlationId,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return noStore(mapApiError(error, correlationId));
  }
});

app.notFound(({ event }) => {
  const correlationId = getCorrelationId(event);
  logger.warn('Route not matched', {
    correlationId,
    method: event?.requestContext?.http?.method ?? event?.httpMethod,
    path: event?.rawPath ?? event?.path
  });
  return errorResponse(404, 'Not Found', correlationId);
});

function matchStoreProductUpdatePath(path) {
  const match = path.match(/^\/admin\/store\/products\/([^/]+)$/);
  return match?.[1] ?? null;
}

function matchStoreProductImageCompletePath(path) {
  const match = path.match(/^\/admin\/store\/product-images\/([^/]+)\/complete$/);
  return match?.[1] ?? null;
}

function matchWorkshopIdPath(path) {
  const match = path.match(/^\/admin\/workshops\/([^/]+)$/);
  return match?.[1] ?? null;
}

function matchWorkshopSignupsPath(path) {
  const match = path.match(/^\/admin\/workshops\/([^/]+)\/signups$/);
  return match?.[1] ?? null;
}

export async function handler(event, context) {
  const correlationId = getCorrelationId(event);
  const method = event?.requestContext?.http?.method ?? event?.httpMethod ?? 'GET';
  const rawPath = event?.rawPath ?? event?.path ?? '/';
  const normalizedPath = normalizeRoutePath(rawPath);
  const normalizedEvent = {
    ...event,
    rawPath: normalizedPath,
    path: normalizedPath
  };

  // Bootstrap log: plain console.log so a powertools Logger init failure
  // can't hide the fact that the handler ran.
  console.log(JSON.stringify({
    level: 'INFO',
    msg: 'admin-api handler entry',
    correlationId,
    method,
    rawPath,
    normalizedPath
  }));

  logger.info('Request received', {
    correlationId,
    method,
    rawPath,
    normalizedPath,
    hasBody: Boolean(event?.body),
    authorizerPresent: Boolean(event?.requestContext?.authorizer),
    authorizerKeys: event?.requestContext?.authorizer ? Object.keys(event.requestContext.authorizer) : []
  });

  if (method === 'OPTIONS') {
    return jsonResponse(200, {}, correlationId);
  }

  if (isPartnerPath(normalizedPath)) {
    return handlePartnerRequest(normalizedEvent, method, normalizedPath, logger);
  }

  try {
    const imageId =
      method === 'POST' ? matchStoreProductImageCompletePath(normalizedPath) : null;

    if (imageId) {
      logRouteHit(`POST /admin/store/product-images/${imageId}/complete`, normalizedEvent);
      const result = await completeStoreProductImageUpload(normalizedEvent, imageId);
      const response = jsonResponse(200, result, correlationId);
      logger.info('Response sent', {
        correlationId,
        method,
        path: normalizedPath,
        status: response.statusCode
      });
      return response;
    }

    const productId =
      method === 'PUT' ? matchStoreProductUpdatePath(normalizedPath) : null;

    if (productId) {
      logRouteHit(`PUT /admin/store/products/${productId}`, normalizedEvent);
      const result = await updateStoreProduct(
        normalizedEvent,
        parseJsonBody(normalizedEvent),
        productId
      );
      const response = jsonResponse(200, result, correlationId);
      logger.info('Response sent', {
        correlationId,
        method,
        path: normalizedPath,
        status: response.statusCode
      });
      return response;
    }

    const archiveProductId =
      method === 'DELETE' ? matchStoreProductUpdatePath(normalizedPath) : null;

    if (archiveProductId) {
      logRouteHit(`DELETE /admin/store/products/${archiveProductId}`, normalizedEvent);
      const result = await archiveStoreProduct(normalizedEvent, archiveProductId);
      const response = jsonResponse(200, result, correlationId);
      logger.info('Response sent', {
        correlationId,
        method,
        path: normalizedPath,
        status: response.statusCode
      });
      return response;
    }

    const workshopSignupsId =
      method === 'GET' ? matchWorkshopSignupsPath(normalizedPath) : null;

    if (workshopSignupsId) {
      logRouteHit(`GET /admin/workshops/${workshopSignupsId}/signups`, normalizedEvent);
      const result = await listWorkshopSignups(normalizedEvent, workshopSignupsId);
      const response = jsonResponse(200, result, correlationId);
      logger.info('Response sent', {
        correlationId,
        method,
        path: normalizedPath,
        status: response.statusCode
      });
      return response;
    }

    const workshopId =
      method === 'GET' || method === 'PUT' || method === 'DELETE'
        ? matchWorkshopIdPath(normalizedPath)
        : null;

    if (workshopId) {
      logRouteHit(`${method} /admin/workshops/${workshopId}`, normalizedEvent);
      let result;
      if (method === 'GET') {
        result = await getAdminWorkshop(normalizedEvent, workshopId);
      } else if (method === 'PUT') {
        result = await updateWorkshop(normalizedEvent, parseJsonBody(normalizedEvent), workshopId);
      } else {
        result = await deleteWorkshop(normalizedEvent, workshopId);
      }
      const response = jsonResponse(200, result, correlationId);
      logger.info('Response sent', {
        correlationId,
        method,
        path: normalizedPath,
        status: response.statusCode
      });
      return response;
    }

    const response = await app.resolve(normalizedEvent, context);

    logger.info('Response sent', {
      correlationId,
      method,
      path: normalizedPath,
      status: response?.statusCode ?? 'unknown',
      responseShape: response
        ? {
            hasStatusCode: 'statusCode' in response,
            hasBody: 'body' in response,
            bodyType: typeof response.body,
            headerKeys: response.headers ? Object.keys(response.headers) : []
          }
        : null
    });

    return response;
  } catch (error) {
    logger.error('Request handler returned error', {
      correlationId,
      method,
      path: normalizedPath,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : 'UnknownError',
      stack: error instanceof Error ? error.stack : undefined
    });

    return mapApiError(error, correlationId);
  }
}
