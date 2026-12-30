import type { SeedRequestAddress, SeedRequestPinVisibility, SeedRequestQueueItem } from '../api';

export function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || 'this grower';
}

/**
 * The address a pin is placed from: the shipping address for mailed requests,
 * or the admin-set map address for in-person ones.
 */
export function pinAddressOf(request: SeedRequestQueueItem): SeedRequestAddress | null {
  if (request.fulfillmentMethod === 'mail') return request.shippingAddress ?? null;
  if (request.fulfillmentMethod === 'in_person') return request.pinAddress ?? null;
  return null;
}

/** The API's verdict; missing data (or an in-person exchange with no map address) means no pin. */
export function pinVisibilityOf(request: SeedRequestQueueItem): SeedRequestPinVisibility {
  if (!pinAddressOf(request)) return 'none';
  return request.pinVisibility ?? 'none';
}

/** Whether this request may have a pin on the map. */
export function wantsMapPin(request: SeedRequestQueueItem): boolean {
  return pinVisibilityOf(request) !== 'none';
}

/** Whether a done request is eligible for "Add to map" (allowed a pin, none yet). */
export function canAddToMap(request: SeedRequestQueueItem): boolean {
  return request.requestStatus === 'handled' && wantsMapPin(request) && request.mapPin === null;
}

function pinIdentity(request: SeedRequestQueueItem): string {
  return pinVisibilityOf(request) === 'named' ? firstName(request.name) : 'an anonymous pin';
}

function noPinReason(request: SeedRequestQueueItem): string {
  return request.fulfillmentMethod === 'mail'
    ? 'No map pin \u2014 they were told they wouldn\u2019t get one.'
    : 'No map pin. Set a map address to add this exchange to the map.';
}

export function describePlannedPin(request: SeedRequestQueueItem): string {
  if (!wantsMapPin(request)) return noPinReason(request);
  const { city, region } = pinAddressOf(request)!;
  const where = [city, region].filter(Boolean).join(', ') || 'their city';
  return `Will show as ${pinIdentity(request)} in ${where}. No street address or last name.`;
}

export function describeCurrentPin(request: SeedRequestQueueItem): string {
  if (request.mapPin === undefined) return 'Couldn\u2019t check the map pin right now.';
  if (request.mapPin === null) {
    return wantsMapPin(request) ? 'Not on the map.' : noPinReason(request);
  }
  const where = request.mapPin.locality ?? 'their city';
  return `On the map as ${pinIdentity(request)} in ${where}.`;
}

/** One-line, human form of an address: "12 Oak St, Apt 2 · Austin TX 78701 · US". */
export function formatPinAddress(address: SeedRequestAddress): string {
  const street = [address.line1, address.line2].filter(Boolean).join(', ');
  const locality = [address.city, address.region, address.postalCode].filter(Boolean).join(' ');
  return [street, locality, address.country].filter(Boolean).join(' · ');
}

const DISAGREEMENT_LABELS: Record<string, string> = {
  house_number: 'house number',
  street_name: 'street',
  postal_code: 'postal code',
  region: 'state or province',
};

const UNCERTAINTY_LABELS: Record<string, string> = {
  street_partial: 'the street name only partly matches',
  interpolated: 'the house number\u2019s place on the street was estimated',
  low_score: 'the match is a weak one',
  unconfirmed: 'the lookup didn\u2019t return every detail to compare',
  unit_missing: 'the apartment or unit number is missing',
  unit_unconfirmed: 'USPS doesn\u2019t recognize the apartment or unit number',
  vacant: 'USPS lists the address as vacant',
  no_stat: 'USPS doesn\u2019t deliver to this address',
};

function listInWords(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Plain-language result of the address lookup, or null when it doesn't apply (in-person). */
export function describeAddressCheck(request: SeedRequestQueueItem): string | null {
  if (request.fulfillmentMethod !== 'mail') return null;
  const check = request.addressCheck;
  if (!check) return 'Not checked yet.';
  const found = check.matchedAddress ? ` Closest match: ${check.matchedAddress}.` : '';
  switch (check.status) {
    case 'verified':
      return check.issues.includes('city')
        ? `Matches a known address (same house number and street), listed under a different city.${found}`
        : 'Matches a known address: same house number and street.';
    case 'uncertain': {
      const why = check.issues.filter((issue) => issue in UNCERTAINTY_LABELS).map((issue) => UNCERTAINTY_LABELS[issue]);
      return `Probably real, but not confirmed: ${listInWords(why) || 'the match wasn\u2019t exact'}.${found}`;
    }
    case 'mismatch': {
      const wrong = check.issues.filter((issue) => issue in DISAGREEMENT_LABELS).map((issue) => DISAGREEMENT_LABELS[issue]);
      const verb = wrong.length === 1 ? 'doesn\u2019t' : 'don\u2019t';
      return `Found a nearby address, but the ${listInWords(wrong) || 'details'} ${verb} match what they entered.${found}`;
    }
    case 'street_not_found':
      return `Couldn\u2019t find the house itself, only the street, town or postal code.${found}`;
    case 'not_found':
      return check.issues.includes('undeliverable')
        ? `USPS knows this address but can\u2019t deliver to it.${found}`
        : 'Couldn\u2019t find this address.';
    default:
      return null;
  }
}

const WEAK_MATCH_ISSUES = new Set(['street_partial', 'low_score', 'unconfirmed', 'unit_missing', 'unit_unconfirmed', 'vacant', 'no_stat']);

/**
 * Whether the address check calls for a closer look before mailing. An
 * uncertain match only does when it is weak or incomplete: an interpolated
 * position alone is common for real addresses.
 */
export function addressNeedsAttention(request: SeedRequestQueueItem): boolean {
  // The API mails an address that passed a later audit, whatever the first check said.
  if (request.addressQuality?.status === 'verified') return false;
  const check = request.addressCheck;
  if (!check) return false;
  if (check.status === 'uncertain') return check.issues.some((issue) => WEAK_MATCH_ISSUES.has(issue));
  return check.status === 'mismatch' || check.status === 'not_found' || check.status === 'street_not_found';
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Where the request came from, in one line, or null when it wasn't recorded. */
export function describeSource(request: SeedRequestQueueItem): string | null {
  const source = request.source;
  if (!source) return null;
  const parts = [
    source.referrer ? `From ${hostOf(source.referrer)}` : 'No referring site (typed in, a bookmark or an app)',
    source.utmSource ? `tagged ${source.utmSource}${source.utmMedium ? ` / ${source.utmMedium}` : ''}` : null,
    source.landingPage ? `landed on ${source.landingPage}` : null,
    source.ipCountry ? `IP in ${source.ipCountry}` : null,
  ];
  return parts.filter(Boolean).join(' \u00b7 ');
}

const HEARD_ABOUT_US_LABELS: Record<string, string> = {
  search: 'Search',
  social_media: 'Social media',
  friend_or_family: 'Friend or family',
  news_or_blog: 'News or blog',
  event: 'Event',
  school_or_community_group: 'School or community group',
  other: 'Other',
};

export function describeHeardAboutUs(request: SeedRequestQueueItem): string | null {
  if (!request.heardAboutUs) return null;
  return HEARD_ABOUT_US_LABELS[request.heardAboutUs] ?? request.heardAboutUs;
}

/** City and region, plus the country outside the US. Null when nothing is recorded. */
export function placeOf(request: SeedRequestQueueItem): string | null {
  const address = pinAddressOf(request);
  if (!address) return null;
  const country = address.country?.toUpperCase() === 'US' && (address.city || address.region) ? null : address.country;
  return [address.city, address.region, country].filter(Boolean).join(', ') || null;
}

/** "In person", or "Mail" with the API's mailing tier. */
export function describeMethod(request: SeedRequestQueueItem): string {
  if (request.fulfillmentMethod !== 'mail') return 'In person';
  return request.batchTier ? `Mail · ${request.batchTier}` : 'Mail';
}

/** How long ago, in whole days: "today", "12 d". */
export function ageOf(value: string | null, now = Date.now()): string {
  if (!value) return '—';
  const days = Math.floor((now - Date.parse(value)) / 86_400_000);
  return days < 1 ? 'today' : `${days} d`;
}

export interface SeedRequestFlag {
  label: string;
  /** Someone should look before acting. False for plain information. */
  attention: boolean;
}

export function flagsOf(request: SeedRequestQueueItem): SeedRequestFlag[] {
  const waiting = request.requestStatus === 'open' || request.requestStatus === 'waitlisted';
  const address = request.shippingAddress;
  const audit = request.addressQuality?.status;
  const flags: SeedRequestFlag[] = [];
  const attention = (label: string) => flags.push({ label, attention: true });

  if (waiting && request.fulfillmentMethod === 'mail' && !(address?.line1 && (address.city || address.postalCode))) {
    attention('Address incomplete');
  }
  if (audit === 'bad' || audit === 'suspect') attention(`Address audit: ${audit}`);
  else if (addressNeedsAttention(request)) attention('Check address');
  if (request.duplicateOf) attention('Possible duplicate');
  // Undo normally removes the pin; one still here is left over from a failed removal.
  if (waiting && request.mapPin) attention('Pin still on map');
  if (request.requestStatus === 'open' && request.bulkMailBatchId) flags.push({ label: 'In a mailing batch', attention: false });
  return flags;
}

export function needsAttention(request: SeedRequestQueueItem): boolean {
  return flagsOf(request).some((flag) => flag.attention);
}
