/**
 * Does a mailed seed request's address exist? Derived data: a worker looks the
 * address up after the request is stored and writes the verdict to the
 * request's `addressCheck` attribute. US addresses get USPS delivery point
 * data from Google Address Validation in CASS mode when it is configured
 * (usps-address.mjs, `evaluateUspsAddress`, verdicts carry `provider: 'usps'`);
 * everything else uses Amazon Location (Geo Places `Geocode`).
 * Nothing transactional reads it; it is there for the operator's review (admin
 * app, operator MCP server). Re-running a check overwrites the verdict.
 *
 * Verdicts (`status`), strictest first:
 * - verified          the lookup found this exact address: the same house
 *                     number, the same street words in the same order, a
 *                     reported match score of at least 0.9, and its postal code and
 *                     state/province agree with what was entered
 * - uncertain         nothing disagrees, but the match is not exact enough
 *                     to call verified: the street only partly matches
 *                     (words reordered, added or left out), the house
 *                     number's position was estimated along the street
 *                     (interpolated), the match score is low or missing, or
 *                     either side lacks a field to compare (house number
 *                     included)
 * - mismatch          an address was found, but its house number, street,
 *                     postal code or state/province disagree with what was
 *                     entered
 * - street_not_found  only the street, town or postal code was found, not
 *                     an address on it
 * - not_found         nothing matched
 *
 * `issues` lists every reason: house_number, street_name, postal_code,
 * region (disagree: make a mismatch), not_address_level, street_partial,
 * interpolated, low_score, unconfirmed (lower the verdict), and city (noted only: the
 * geocoder often names a neighbourhood or the incorporated town where people
 * write a mailing city).
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { GeoPlacesClient, GeocodeCommand } from '@aws-sdk/client-geo-places';
import { splitZip, uspsState } from './mailing-list.mjs';
import { UNVERIFIED, getUspsLookup } from './usps-address.mjs';

export const ADDRESS_LEVEL = new Set(['PointAddress', 'InterpolatedAddress']);
const DISAGREEMENTS = ['house_number', 'street_name', 'postal_code', 'region'];
const UNCERTAINTIES = ['street_partial', 'interpolated', 'low_score', 'unconfirmed'];
/** Below this overall match score a match isn't called verified. */
export const MIN_VERIFIED_SCORE = 0.9;

// USPS / Canada Post style abbreviations, so "Garden Lane" equals "Garden Ln".
const STREET_WORDS = {
  street: 'st', avenue: 'ave', av: 'ave', road: 'rd', drive: 'dr', lane: 'ln', boulevard: 'blvd',
  court: 'ct', place: 'pl', circle: 'cir', highway: 'hwy', parkway: 'pkwy', terrace: 'ter',
  trail: 'trl', square: 'sq', crescent: 'cres', expressway: 'expy', freeway: 'fwy', route: 'rte',
  north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th'
};
const UNIT_MARKER = /\s*(?:,|\b(?:apt|apartment|unit|suite|ste|bldg|building|fl|floor|rm|room|lot|spc|space)\b|#).*$/i;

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

/** Split line 1 into house number and street: "100B Garden Lane, Apt 2" -> { number: '100B', street: 'Garden Lane' }. */
export function parseStreetLine(line1) {
  const text = clean(line1)?.replace(UNIT_MARKER, '').trim();
  if (!text) return { number: null, street: null };
  const match = text.match(/^(\d+[a-z]?(?:[-/]\d+[a-z]?)?)\s+(.+)$/i);
  return match ? { number: match[1], street: match[2] } : { number: null, street: text };
}

export function normalizeHouseNumber(value) {
  const text = clean(value);
  return text ? text.toUpperCase().replace(/[^0-9A-Z]/g, '') : null;
}

/** Street name as comparable tokens, abbreviated: "North Garden Lane" -> ['n', 'garden', 'ln']. */
export function streetTokens(value) {
  const text = clean(value);
  if (!text) return [];
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => Object.hasOwn(STREET_WORDS, word) ? STREET_WORDS[word] : word);
}

/**
 * How two street names compare, after normalizing:
 * - 'exact'     the same words in the same order
 * - 'partial'   the same words reordered, or one adds words the other lacks
 *               ("Garden Ln" vs "N Garden Ln"): possibly the same street,
 *               never enough to verify
 * - 'different' anything else ("Main St" vs "Main Ave")
 * - null        nothing to compare
 */
export function compareStreets(entered, found) {
  const a = streetTokens(entered);
  const b = streetTokens(found);
  if (a.length === 0 || b.length === 0) return null;
  if (a.join(' ') === b.join(' ')) return 'exact';
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.every((token) => longer.includes(token)) ? 'partial' : 'different';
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
  const entered = parseStreetLine(address.line1);
  const addressLevel = ADDRESS_LEVEL.has(best.PlaceType);
  const issues = [];
  let unconfirmed = false;

  if (addressLevel) {
    // Verified needs both numbers: if either side has none, the house is unconfirmed.
    const foundNumber = normalizeHouseNumber(found.AddressNumber);
    const enteredNumber = normalizeHouseNumber(entered.number);
    if (!foundNumber || !enteredNumber) unconfirmed = true;
    else if (foundNumber !== enteredNumber) issues.push('house_number');
  }
  const street = compareStreets(entered.street, found.Street);
  if (street === 'different') issues.push('street_name');
  else if (street === 'partial') issues.push('street_partial');
  else if (street === null && addressLevel) unconfirmed = true;

  if (!postalCodesAgree(address.postalCode, found.PostalCode, country)) issues.push('postal_code');
  else if (!clean(found.PostalCode) && clean(address.postalCode)) unconfirmed = true;
  if (!regionsAgree(address.region, found.Region)) issues.push('region');
  else if (!found.Region?.Code && !found.Region?.Name && clean(address.region)) unconfirmed = true;
  if (!citiesAgree(address.city, found)) issues.push('city');

  if (!addressLevel) issues.push('not_address_level');
  if (best.PlaceType === 'InterpolatedAddress') issues.push('interpolated');
  const score = Number(best.MatchScores?.Overall);
  if (!Number.isFinite(score)) unconfirmed = true; // no confidence reported
  else if (score < MIN_VERIFIED_SCORE) issues.push('low_score');
  if (unconfirmed) issues.push('unconfirmed');

  let status;
  if (issues.some((issue) => DISAGREEMENTS.includes(issue))) status = 'mismatch';
  else if (!addressLevel) status = 'street_not_found';
  else if (issues.some((issue) => UNCERTAINTIES.includes(issue))) status = 'uncertain';
  else status = 'verified';

  return {
    status,
    issues,
    placeType: best.PlaceType ?? null,
    matchedAddress: clean(found.Label),
    ...(['mismatch', 'uncertain'].includes(status) ? {
      // Explicit null distinguishes an incomplete new result from a legacy label.
      matchedComponents: addressLevel && found.AddressNumber && found.Street && found.Locality
      && found.Region?.Code && found.PostalCode ? {
          line1: [found.AddressNumber, found.Street].join(' '), city: found.Locality,
          region: found.Region.Code, postalCode: found.PostalCode,
        } : null
    } : {}),
    matchedPostalCode: clean(found.PostalCode),
    ...(Number.isFinite(score) ? { matchScore: Math.round(score * 100) / 100 } : {}),
    checkedAt
  };
}

/**
 * The USPS lookup query for a US shipping address, or null when it
 * lacks what USPS requires (a street, a state, and a city or ZIP Code).
 */
export function buildUspsQuery(address) {
  const state = uspsState(address.region);
  const zip = splitZip(address.postalCode);
  const city = clean(address.city);
  if (!clean(address.line1) || !state || (!city && !zip)) return null;
  return {
    streetAddress: clean(address.line1),
    secondaryAddress: clean(address.line2),
    city,
    state,
    ZIPCode: zip?.zip5 ?? null,
  };
}

/** USPS DPV results short of fully deliverable: the building is known but the unit isn't. */
const DPV_UNIT_ISSUES = { D: 'unit_missing', S: 'unit_unconfirmed' };
const UNIT_WORDS = /\b(?:apt|apartment|unit|suite|ste|bldg|building|fl|floor|rm|room|lot|spc|space)\b|#|,/gi;

/** "PO Box 123" / "P.O. Box 123" / "Post Office Box 123" -> "123"; null for anything else. */
export function poBoxNumber(line) {
  const match = clean(line)?.match(/^(?:p\.?\s*o\.?\s*box|post\s+office\s+box)\s*#?\s*([\w-]+)$/i);
  return match ? match[1].toUpperCase() : null;
}

/**
 * Comparable unit identifier: "Apt 2", "APT 2" and "#2" are all "2". Separators
 * inside it are kept, so "Apt 1-2" ("1-2") never equals "APT 12" ("12").
 */
export function unitId(value) {
  const parts = clean(value)?.replace(UNIT_WORDS, ' ').toUpperCase().split(/[^0-9A-Z]+/).filter(Boolean) ?? [];
  return parts.length ? parts.join('-') : null;
}

/** The unit an entered address names, in line 2 or at the end of line 1. */
function enteredUnit(address) {
  return unitId(address.line2) ?? unitId(clean(address.line1)?.match(UNIT_MARKER)?.[0]);
}

/**
 * The verdict for a US address from USPS delivery point data (usps-address.mjs). Pure.
 * USPS Delivery Point Validation decides: fully deliverable (DPV Y) is
 * verified when the house number, street and ZIP Code agree with what was
 * entered, and otherwise carries USPS's corrected address in
 * `matchedComponents`. A missing or unconfirmed unit (DPV D/S), a vacant or
 * no-stat delivery point (USPS doesn't deliver there), or an address USPS
 * didn't run DPV on is uncertain with no correction. Not deliverable (DPV N)
 * is not_found.
 */
export function evaluateUspsAddress(address, result, now = new Date()) {
  const checkedAt = now.toISOString();
  const base = { provider: 'usps', placeType: null };
  if (result?.errorCode === UNVERIFIED) {
    // USPS didn't run DPV on it: unconfirmed, not undeliverable. Held for review, never corrected.
    return { ...base, status: 'uncertain', issues: ['unconfirmed'], matchedAddress: null, matchedComponents: null, matchedPostalCode: null, checkedAt };
  }
  const found = result?.address;
  const info = result?.additionalInfo ?? {};
  const dpv = clean(info.DPVConfirmation)?.toUpperCase() ?? null;
  const zip5 = clean(found?.ZIPCode);
  const zip4 = clean(found?.ZIPPlus4);
  const postalCode = zip5 ? zip5 + (zip4 ? '-' + zip4 : '') : null;
  const matchedAddress = found
    ? [[clean(found.streetAddress), clean(found.secondaryAddress)].filter(Boolean).join(' '),
      [clean(found.city), [clean(found.state), postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')]
      .filter(Boolean).join(', ') || null
    : null;
  const noStat = clean(info.noStat)?.toUpperCase() === 'Y';
  const usps = found ? {
    dpv, carrierRoute: clean(info.carrierRoute), vacant: info.vacant === 'Y', cmra: info.DPVCMRA === 'Y',
    noStat, ...(noStat && info.noStatReason != null ? { noStatReason: info.noStatReason } : {}),
  } : undefined;
  if (!found || !dpv || dpv === 'N') {
    return { ...base, status: 'not_found', issues: found ? ['undeliverable'] : [], matchedAddress, matchedPostalCode: postalCode,
      ...(usps ? { usps } : {}), checkedAt };
  }

  const issues = [];
  const enteredBox = poBoxNumber(address.line1);
  const foundBox = poBoxNumber(found.streetAddress);
  if (enteredBox || foundBox) {
    // A PO Box has a box number instead of a house number and street.
    if (!enteredBox || !foundBox) issues.push('street_name');
    else if (enteredBox !== foundBox) issues.push('house_number');
  } else {
    const entered = parseStreetLine(address.line1);
    const standardized = parseStreetLine(found.streetAddress);
    const enteredNumber = normalizeHouseNumber(entered.number);
    const foundNumber = normalizeHouseNumber(standardized.number);
    // Without a house number on both sides the match can't be checked: hold it.
    if (!enteredNumber || !foundNumber) issues.push('unconfirmed');
    else if (enteredNumber !== foundNumber) issues.push('house_number');
    const street = compareStreets(entered.street, standardized.street);
    if (street === 'different') issues.push('street_name');
    else if (street === 'partial') issues.push('street_partial');
  }
  if (!postalCodesAgree(address.postalCode, postalCode, 'US')) issues.push('postal_code');
  else if (!postalCode) issues.push('unconfirmed'); // the client rejects this; never verify without a ZIP
  const enteredState = uspsState(address.region);
  if (enteredState && clean(found.state) && enteredState !== clean(found.state).toUpperCase()) issues.push('region');
  if (normalizePlaceName(address.city) && normalizePlaceName(found.city)
    && normalizePlaceName(address.city) !== normalizePlaceName(found.city)) issues.push('city');
  if (DPV_UNIT_ISSUES[dpv]) issues.push(DPV_UNIT_ISSUES[dpv]);
  else if (enteredUnit(address) !== unitId(found.secondaryAddress)) issues.push('unit_unconfirmed');
  if (info.vacant === 'Y') issues.push('vacant');
  if (noStat) issues.push('no_stat');

  const deliverable = dpv === 'Y' && info.vacant !== 'Y' && !noStat
    && !issues.some((issue) => ['unconfirmed', 'unit_missing', 'unit_unconfirmed'].includes(issue));
  let status;
  if (issues.some((issue) => DISAGREEMENTS.includes(issue))) status = 'mismatch';
  else if (!deliverable || issues.includes('street_partial')) status = 'uncertain';
  else status = 'verified';

  return {
    ...base,
    status,
    issues,
    matchedAddress,
    // Only a confirmed deliverable USPS address is mailed in place of what was
    // entered; it is used even when verified, so the standardized form goes out.
    matchedComponents: deliverable && clean(found.streetAddress) && clean(found.city) && clean(found.state) && postalCode ? {
      line1: clean(found.streetAddress), line2: clean(found.secondaryAddress) ?? '', city: clean(found.city),
      region: clean(found.state), postalCode,
    } : null,
    matchedPostalCode: postalCode,
    usps,
    checkedAt,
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
  const uspsLookup = deps.uspsLookup !== undefined ? deps.uspsLookup : await getUspsLookup();
  const tableName = deps.tableName ?? process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');

  const { Item: item } = await docClient.send(new GetCommand({ TableName: tableName, Key: { requestId }, ConsistentRead: true }));
  if (!item || !item.createdAt || item.bulkMailBatchId || !isCheckableRequest(item)) return null;

  if (deps.onlyMissing && item.addressCheck) return null;
  // USPS backfill: the intake worker may have saved a USPS verdict since the scan.
  if (deps.uspsOnly && item.addressCheck?.provider === 'usps') return null;
  if (deps.unsure && item.addressCheck?.status === 'verified') return null;
  if (deps.status && (item.requestStatus ?? 'open') !== deps.status) return null;
  // US addresses go to USPS when it is configured and the address has what it needs.
  const address = item.shippingAddress;
  const uspsQuery = uspsLookup && clean(address.country)?.toUpperCase() === 'US' ? buildUspsQuery(address) : null;
  if (deps.uspsOnly && !uspsQuery) return null; // backfill: only rows USPS can answer
  const verdict = uspsQuery
    ? evaluateUspsAddress(address, await uspsLookup(uspsQuery), deps.now?.())
    : evaluateAddressCheck(address, await geocode(buildAddressQuery(address)), deps.now?.());

  try {
    await docClient.send(new UpdateCommand({
      TableName: tableName,
      Key: { requestId },
      UpdateExpression: 'SET #check = :check',
      ConditionExpression: 'attribute_exists(createdAt) AND shippingAddress = :checkedAddress AND attribute_not_exists(bulkMailBatchId)'
        + (deps.onlyMissing ? ' AND (attribute_not_exists(#check) OR #check = :empty)' : '')
        + (deps.uspsOnly ? ' AND (attribute_not_exists(#check.#provider) OR #check.#provider <> :usps)' : '')
        + (deps.unsure ? ' AND (attribute_not_exists(#check.#status) OR #check.#status <> :verified)' : '')
        + (deps.status === 'open' ? ' AND (attribute_not_exists(requestStatus) OR requestStatus = :status)'
          : deps.status ? ' AND requestStatus = :status' : ''),
      ExpressionAttributeNames: { '#check': 'addressCheck', ...(deps.uspsOnly ? { '#provider': 'provider' } : {}),
        ...(deps.unsure ? { '#status': 'status' } : {}) },
      ExpressionAttributeValues: { ':check': verdict, ':checkedAddress': item.shippingAddress,
        ...(deps.onlyMissing ? { ':empty': null } : {}), ...(deps.uspsOnly ? { ':usps': 'usps' } : {}),
        ...(deps.unsure ? { ':verified': 'verified' } : {}),
        ...(deps.status ? { ':status': deps.status } : {}) }
    }));
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') return null; // deleted or corrected meanwhile
    throw error;
  }
  return verdict;
}
