import { errorResponse, getCorrelationId, jsonResponse, mapApiError, parseJsonBody } from '../services/http.mjs';
import { PartnerError } from '../services/partner-input.mjs';
import * as partners from '../services/partners.mjs';

const ID = '([^/]+)';
const body = parseJsonBody;

// The first match wins, so /report and /export come before /{id}.
const ROUTES = [
  ['GET', '', (event) => partners.listPartners(event)],
  ['POST', '', (event) => partners.createPartner(event, body(event))],
  ['GET', '/report', (event) => partners.getPartnerReport(event)],
  ['GET', '/export', (event) => partners.exportPartners(event)],
  ['GET', `/${ID}`, (event, id) => partners.getPartner(event, id)],
  ['PUT', `/${ID}`, (event, id) => partners.updatePartner(event, id, body(event))],
  ['POST', `/${ID}/status`, (event, id) => partners.setPartnerStatus(event, id, body(event))],
  ['PUT', `/${ID}/follow-up`, (event, id) => partners.setPartnerFollowUp(event, id, body(event))],
  ['PUT', `/${ID}/outreach/${ID}`, (event, id, entryId) => partners.savePartnerOutreach(event, id, entryId, body(event))],
  ['PUT', `/${ID}/packs/${ID}`, (event, id, packId) => partners.savePartnerPack(event, id, packId, body(event))],
  ['PUT', `/${ID}/sign`, (event, id) => partners.savePartnerSign(event, id, body(event))],
  ['PUT', `/${ID}/listing`, (event, id) => partners.savePartnerListing(event, id, body(event))],
  ['PUT', `/${ID}/satellite/${ID}`, (event, id, season) => partners.saveSatelliteCommitment(event, id, season, body(event))],
  ['PUT', `/${ID}/public`, (event, id) => partners.savePartnerPublicProfile(event, id, body(event))]
].map(([method, path, run]) => ({ method, pattern: new RegExp(`^/admin/partners${path}$`), run }));

export const isPartnerPath = (path) => path === '/admin/partners' || path.startsWith('/admin/partners/');

export async function handlePartnerRequest(event, method, path, logger) {
  const correlationId = getCorrelationId(event);
  let response;
  try {
    const route = ROUTES.find((candidate) => candidate.method === method && candidate.pattern.test(path));
    if (!route) {
      response = errorResponse(404, 'Not Found', correlationId);
    } else {
      const result = await route.run(event, ...path.match(route.pattern).slice(1));
      response = jsonResponse(result.created ? 201 : 200, result, correlationId);
    }
  } catch (error) {
    response = error instanceof PartnerError
      ? errorResponse(error.status, error.message, correlationId)
      : mapApiError(error, correlationId);
    if (response.statusCode >= 500) {
      // A database message can quote the row it refused, contact details included.
      logger.error('Partner request failed', { correlationId, method, errorName: error.name, code: error.code });
      response = errorResponse(500, 'Unable to access partner records.', correlationId);
    }
  }
  logger.info('Response sent', { correlationId, method, path, status: response.statusCode });
  // Contact details stay out of browser and intermediary caches.
  response.headers['cache-control'] = 'private, no-store';
  return response;
}
