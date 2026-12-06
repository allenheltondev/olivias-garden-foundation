/**
 * Does a mailed seed request's address exist? Derived data: a worker looks the
 * address up with Amazon Location (Geo Places `Geocode`) after the request is
 * stored and writes the verdict to the request's `addressCheck` attribute.
 * Nothing transactional reads it; it is there for the operator's review (admin
 * app, operator MCP server). Re-running a check overwrites the verdict.
 *
 * Verdicts (`status`):
 * - verified          the street address was found, and its postal code and
 *                     state/province agree with what was entered
 * - mismatch          an address was found, but its postal code or
 *                     state/province disagree with what was entered
 * - street_not_found  only the street, town or postal code was found, not
 *                     the house itself
 * - not_found         nothing matched
 *
 * `issues` lists what disagreed: postal_code, region, city, street. A city
 * difference alone doesn't make a mismatch: the geocoder often names a
 * neighbourhood or the incorporated town where people write a mailing city.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { GeoPlacesClient, GeocodeCommand } from '@aws-sdk/client-geo-places';

const STREET_LEVEL = new Set(['PointAddress', 'InterpolatedAddress']);

function clean(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Fold case, accents, punctuation and spacing so "St. Louis" equals "Saint Louis"-ish forms compare simply. */
export function normalizePlaceName(value) {
  const text = clean(value);
  if (!text) return null;
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\bsaint\b/g, 'st')
    .replace(/[^a-z0-9]/g, '');
}

/** Comparable postal code: US ZIP's first five digits, Canadian code without its space. */
export function normalizePostalCode(value, country) {
  const text = clean(value);
  if (!text) return null;
  if (country === 'US') {
    const digits = text.replace(/\D/g, '');
    return digits.length >= 5 ? digits.slice(0, 5) : digits || null;
  }
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
}

function postalCodesAgree(entered, found, country) {
  const a = normalizePostalCode(entered, country);
  const b = normalizePostalCode(found, country);
  if (!a || !b) return true; // nothing to compare
  if (a === b) return true;
  // The geocoder sometimes returns only a Canadian code's first three characters.
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  return shorter.length >= 3 && longer.startsWith(shorter);
}

function regionsAgree(entered, foundRegion) {
  const a = normalizePlaceName(entered);
  if (!a || !foundRegion) return true;
  const candidates = [foundRegion.Code, foundRegion.Name].map(normalizePlaceName).filter(Boolean);
  return candidates.length === 0 || candidates.includes(a);
}

function citiesAgree(entered, address) {
  const a = normalizePlaceName(entered);
  if (!a || !address) return true;
  const candidates = [address.Locality, address.District, address.SubDistrict, address.SubRegion?.Name]
    .map(normalizePlaceName)
    .filter(Boolean);
  return candidates.length === 0 || candidates.includes(a);
}

/** Whether a stored request has an address this check applies to. */
export function isCheckableRequest(item) {
  if (item?.fulfillmentMethod !== 'mail') return false;
  const address = item.shippingAddress;
  return Boolean(clean(address?.line1) && clean(address?.country));
}

/** The Geocode query for a shipping address: the whole address as text, restricted to its country. */
export function buildAddressQuery(address) {
  const country = clean(address.country).toUpperCase();
  const regionAndPostal = [clean(address.region), clean(address.postalCode)].filter(Boolean).join(' ');
  const text = [clean(address.line1), clean(address.line2), clean(address.city), regionAndPostal].filter(Boolean).join(', ');
  return { QueryText: text, Filter: { IncludeCountries: [country] } };
}

/** The verdict for an address, from the Geocode response. Pure. */
export function evaluateAddressCheck(address, geocodeOutput, now = new Date()) {
  const checkedAt = now.toISOString();
  const best = geocodeOutput?.ResultItems?.[0];
  if (!best) {
    return { status: 'not_found', issues: [], checkedAt };
  }

  const found = best.Address ?? {};
  const country = clean(address.country)?.toUpperCase();
  const issues = [];
  const streetLevel = STREET_LEVEL.has(best.PlaceType);
  if (!streetLevel) issues.push('street');
  if (!postalCodesAgree(address.postalCode, found.PostalCode, country)) issues.push('postal_code');
  if (!regionsAgree(address.region, found.Region)) issues.push('region');
  if (!citiesAgree(address.city, found)) issues.push('city');

  let status;
  if (issues.includes('postal_code') || issues.includes('region')) status = 'mismatch';
  else if (!streetLevel) status = 'street_not_found';
  else status = 'verified';

  const score = Number(best.MatchScores?.Overall);
  return {
    status,
    issues,
    placeType: best.PlaceType ?? null,
    matchedAddress: clean(found.Label),
    matchedPostalCode: clean(found.PostalCode),
    ...(Number.isFinite(score) ? { matchScore: Math.round(score * 100) / 100 } : {}),
    checkedAt
  };
}

function amazonLocationGeocoder(client) {
  // IntendedUse Storage: Amazon Location's terms require it when results are stored.
  return (query) => client.send(new GeocodeCommand({ ...query, MaxResults: 1, IntendedUse: 'Storage' }));
}

let defaultDeps = null;
function getDefaultDeps() {
  if (!defaultDeps) {
    defaultDeps = {
      docClient: DynamoDBDocumentClient.from(new DynamoDBClient({}), {
        marshallOptions: { removeUndefinedValues: true }
      }),
      geocode: amazonLocationGeocoder(new GeoPlacesClient({}))
    };
  }
  return defaultDeps;
}

/**
 * Check one stored request's address and save the verdict. Returns the verdict,
 * or null when the request is gone or isn't a mailed one. A failed lookup
 * throws, so the event is retried; nothing is written for it.
 */
export async function checkSeedRequestAddress(requestId, deps = {}) {
  const { docClient, geocode } = { ...getDefaultDeps(), ...deps };
  const tableName = deps.tableName ?? process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');

  const { Item: item } = await docClient.send(new GetCommand({ TableName: tableName, Key: { requestId } }));
  if (!item || !item.createdAt || !isCheckableRequest(item)) return null;

  const verdict = evaluateAddressCheck(item.shippingAddress, await geocode(buildAddressQuery(item.shippingAddress)), deps.now?.());

  try {
    await docClient.send(new UpdateCommand({
      TableName: tableName,
      Key: { requestId },
      UpdateExpression: 'SET #check = :check',
      ConditionExpression: 'attribute_exists(createdAt)',
      ExpressionAttributeNames: { '#check': 'addressCheck' },
      ExpressionAttributeValues: { ':check': verdict }
    }));
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') return null; // deleted meanwhile
    throw error;
  }
  return verdict;
}
