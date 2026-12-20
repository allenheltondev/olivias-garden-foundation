import { ADDRESS_LEVEL, parseStreetLine, poBoxNumber, normalizePlaceName, normalizePostalCode, streetTokens } from './address-check.mjs';
import { splitZip, uspsState } from './mailing-list.mjs';

export const TIERS = ['ready', 'corrected', 'risky', 'unchecked', 'international'];
export const DEFAULT_TIERS = ['ready', 'corrected'];
const provinces = {
  ALBERTA: 'AB', 'BRITISH COLUMBIA': 'BC', MANITOBA: 'MB', 'NEW BRUNSWICK': 'NB',
  'NEWFOUNDLAND AND LABRADOR': 'NL', 'NORTHWEST TERRITORIES': 'NT', 'NOVA SCOTIA': 'NS',
  NUNAVUT: 'NU', ONTARIO: 'ON', 'PRINCE EDWARD ISLAND': 'PE', QUEBEC: 'QC', QUÉBEC: 'QC',
  SASKATCHEWAN: 'SK', YUKON: 'YT',
};
const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');
const unit = /\s+((?:(?:apartment|apt|unit|suite|ste)\.?\s*#?\s*|#\s*)[\w-]+)$/i;

function normalize(address, country, extension) {
  const region = clean(address.region).toUpperCase();
  let postalCode = clean(address.postalCode).toUpperCase();
  if (country === 'US') {
    const zip = splitZip(postalCode);
    if (zip) postalCode = zip.zip5 + (extension?.zip5 === zip.zip5 && extension.zip4 ? '-' + extension.zip4 : '');
  } else if (country === 'CA') {
    postalCode = postalCode.replace(/^([A-Z]\d[A-Z])[ -]?(\d[A-Z]\d)$/, '$1 $2');
  }
  return {
    line1: clean(address.line1), line2: clean(address.line2), city: clean(address.city),
    region: (country === 'CA' ? provinces[region] : country === 'US' ? uspsState(region) : null) ?? region,
    postalCode, country,
  };
}

// Amazon Location historically stored only a comma-separated label.
function parseMatch(check, country) {
  if (Object.hasOwn(check, 'matchedComponents')) return check.matchedComponents;
  const label = check.matchedAddress;
  if (label && typeof label === 'object') return label;
  const parts = clean(label).split(/\s*,\s*/);
  if (/^(US|USA|United States(?: of America)?|Canada|CA)$/i.test(parts.at(-1)) && parts.length > 3) parts.pop();
  let tail = parts.pop();
  const postal = tail.match(/(?:^|\s)(\d{5}(?:-?\d{4})?|[a-z]\d[a-z] ?\d[a-z]\d)$/i);
  if (postal) tail = tail.slice(0, postal.index) || parts.pop();
  const city = parts.pop();
  if (!parts.length || (country === 'US' && !uspsState(tail))) return null;
  return { line1: parts.shift(), line2: parts.join(', '), city, region: tail, postalCode: postal?.[1] || check.matchedPostalCode };
}

export function mailingFields(item) {
  if (item.fulfillmentMethod !== 'mail') return {};
  const submitted = item.shippingAddress ?? {};
  const country = clean(submitted.country).toUpperCase();
  // A verified audit (including NCOA) applies to the current shipping address.
  const check = item.addressQuality?.status === 'verified' ? { status: 'verified' } : item.addressCheck;
  const status = check?.status;
  // USPS sends matchedComponents only for a confirmed deliverable address,
  // verified ones included, so the standardized form is what gets mailed.
  const usps = check?.provider === 'usps';
  const canCorrect = usps ? Boolean(check.matchedComponents)
    : (status === 'mismatch' || status === 'uncertain')
      && (!check.placeType || ADDRESS_LEVEL.has(check.placeType))
      && !check.issues?.includes('not_address_level');
  const verifiedZip = splitZip(check?.matchedPostalCode);
  const match = canCorrect || (status === 'verified' && !verifiedZip?.zip4) ? parseMatch(check, country) : null;
  const matchedZip = splitZip(match?.postalCode);
  // Amazon street-level results can't replace a submission; a USPS-confirmed PO Box can.
  const numbered = match && (parseStreetLine(match.line1).number || (usps && poBoxNumber(match.line1)));
  const matched = Boolean(canCorrect && numbered && clean(match.city) && clean(match.region)
    && clean(match.postalCode) && (country !== 'US' || matchedZip));
  const verifierZip = matchedZip?.zip4 ? matchedZip : verifiedZip;
  const mailingAddress = normalize(matched ? match : submitted, country, matched || status === 'verified' ? verifierZip : null);
  if (matched && !mailingAddress.line2) {
    const inline = mailingAddress.line1.match(unit);
    if (inline) mailingAddress.line1 = mailingAddress.line1.slice(0, inline.index);
    mailingAddress.line2 = inline?.[1] || clean(submitted.line2) || clean(submitted.line1).match(unit)?.[1] || '';
  }
  const batchTier = country !== 'US' ? 'international' : !check ? 'unchecked'
    : status === 'verified' ? 'ready' : matched ? 'corrected' : 'risky';
  return { mailingAddress, mailingAddressSource: matched ? 'matched' : 'submitted', batchTier };
}

export function householdKey(a) {
  if (!a.line1 || !a.postalCode || !a.city || !a.region) return null;
  const lines = (a.line1 + ' ' + a.line2).replace(/\./g, '')
    .replace(/\b(?:apartment|apt|unit|suite|ste)(?=\b|\d)\s*#?|#/gi, ' unit ');
  const street = streetTokens(lines).join(' ').replace(/\b([ns]) ([ew])\b/g, '$1$2');
  return JSON.stringify([a.country, a.region, normalizePlaceName(a.city), normalizePostalCode(a.postalCode, a.country), street]);
}

export function householdKeys(row) {
  if (!row.batchTier) return [];
  const keys = [householdKey(row.mailingAddress)];
  if (row.mailingAddressSource === 'matched') {
    keys.push(householdKey(mailingFields({ ...row, addressCheck: null }).mailingAddress));
  }
  return [...new Set(keys.filter(Boolean))];
}

// Only open requests participate. After fulfillment we allow a future request
// from the same household. An existing reservation takes priority over age,
// including when an older request acquires a matching correction mid-close.
export function flagDuplicates(rows) {
  const keepers = new Map();
  const ordered = rows.filter((r) => r.batchTier).sort((a, b) =>
    Number(Boolean(b.bulkMailBatchId)) - Number(Boolean(a.bulkMailBatchId))
    || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const [index, row] of ordered.entries()) {
    const valid = householdKeys(row);
    const first = Math.min(index, ...valid.map((key) => keepers.get(key) ?? index));
    if (first < index) row.duplicateOf = ordered[first].id;
    else delete row.duplicateOf;
    for (const key of valid) keepers.set(key, first);
  }
  return rows;
}

export function readiness(rows) {
  const counts = () => Object.fromEntries(TIERS.map((tier) => [tier, 0]));
  const tiers = counts();
  const available = counts();
  const duplicates = [];
  for (const row of rows) {
    if (!row.batchTier) continue;
    tiers[row.batchTier]++;
    if (row.duplicateOf) duplicates.push({ id: row.id, keeperId: row.duplicateOf });
    else if (!row.bulkMailBatchId) available[row.batchTier]++;
  }
  return { tiers, available, defaultBatchSize: available.ready + available.corrected, duplicates };
}
