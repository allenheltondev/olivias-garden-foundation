// Validation for partner records. Every function takes what a caller sent and
// returns clean values, or throws a PartnerError naming the field.

export const PARTNER_TYPES = ['satellite_grower', 'community_garden', 'school', 'food_pantry', 'animal_sanctuary',
  'seed_donor', 'nonprofit', 'for_profit_resource_sharer'];
export const STATUSES = ['prospect', 'contacted', 'replied', 'pack_sent', 'listed', 'active_satellite',
  'declined', 'paused', 'inactive'];
export const SOURCES = ['inbound', 'outbound', 'referral'];
export const FOLLOW_UP_FILTERS = ['overdue', 'due', 'this_week', 'week', 'scheduled', 'none'];
export const SORTS = ['follow_up', 'name', 'updated'];
const OUTREACH_CHANNELS = ['email', 'call', 'in_person'];
const SEED_SOURCES = ['harvested', 'donated'];
const COMMITMENT_STATUSES = ['asked', 'agreed', 'declined', 'active', 'completed'];

const US_STATES = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ '
  + 'NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR VI GU AS MP AA AE AP').split(' '));

// Shared hosts say nothing about who the organization is.
const SHARED_DOMAINS = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'aol.com',
  'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'comcast.net', 'att.net', 'sbcglobal.net', 'facebook.com',
  'instagram.com', 'linktr.ee', 'sites.google.com', 'linkedin.com', 'youtube.com', 'tiktok.com', 'x.com']);

export class PartnerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Refuse misspelled or misplaced fields rather than silently dropping them. */
function onlyKeys(value, allowed, what) {
  if (!isObject(value)) throw new PartnerError(`${what} must be a JSON object.`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new PartnerError(`${what} has unknown fields: ${unknown.join(', ')}.`);
}

function text(value, field, max) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.includes('\0')) throw new PartnerError(`${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new PartnerError(`${field} must be at most ${max} characters.`);
  return trimmed || null;
}

function requiredText(value, field, max) {
  const result = text(value, field, max);
  if (!result) throw new PartnerError(`${field} is required.`);
  return result;
}

function oneOf(value, field, options) {
  if (!options.includes(value)) throw new PartnerError(`${field} must be one of: ${options.join(', ')}.`);
  return value;
}

function flag(value, field) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new PartnerError(`${field} must be true or false.`);
  return value;
}

function count(value, field) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) {
    throw new PartnerError(`${field} must be a whole number, 0 or more.`);
  }
  return value;
}

function email(value, field) {
  const result = text(value, field, 254);
  if (result && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(result)) throw new PartnerError(`${field} must be a valid email address.`);
  return result;
}

function webUrl(value, field) {
  const result = text(value, field, 500);
  if (!result) return null;
  let url;
  try {
    url = new URL(result);
  } catch {
    url = null;
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || url.username || url.password) {
    throw new PartnerError(`${field} must be a web address starting with https:// or http://.`);
  }
  return result;
}

export function partnerId(value, field = 'Partner id') {
  if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    throw new PartnerError(`${field} must be a UUID.`);
  }
  return value.toLowerCase();
}

function day(value, field) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new PartnerError(`${field} must be a calendar date (YYYY-MM-DD).`);
  }
  return value;
}

/** Something that already happened: today at the latest, by the Chicago calendar. */
function pastDay(value, field, today) {
  const result = day(value, field);
  if (result && result > today) throw new PartnerError(`${field} cannot be in the future.`);
  return result;
}

const chicago = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
});
/** The foundation works on Chicago calendar days, as the finance pages do. */
export const chicagoToday = (now = new Date()) => chicago.format(now);

export function addDays(date, days) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function country(value, field) {
  const result = (text(value, field, 2) ?? 'US').toUpperCase();
  if (!/^[A-Z]{2}$/.test(result)) throw new PartnerError(`${field} must be a two-letter country code.`);
  return result;
}

function region(value, field, countryCode) {
  const result = text(value, field, 100);
  if (!result || countryCode !== 'US') return result;
  if (!US_STATES.has(result.toUpperCase())) throw new PartnerError(`${field} must be a two-letter US state.`);
  return result.toUpperCase();
}

/** A whole address, replaced at once. Any part may be missing; all missing clears it. */
function address(value, field) {
  if (value === null || value === undefined) return null;
  onlyKeys(value, ['line1', 'line2', 'city', 'region', 'postalCode', 'country'], field);
  const countryCode = country(value.country, `${field}.country`);
  const result = {
    line1: text(value.line1, `${field}.line1`, 200),
    line2: text(value.line2, `${field}.line2`, 200),
    city: text(value.city, `${field}.city`, 100),
    region: region(value.region, `${field}.region`, countryCode),
    postalCode: text(value.postalCode, `${field}.postalCode`, 20)
  };
  if (countryCode === 'US' && result.postalCode && !/^\d{5}(-\d{4})?$/.test(result.postalCode)) {
    throw new PartnerError(`${field}.postalCode must be a ZIP code like 75001 or 75001-1234.`);
  }
  return Object.values(result).some(Boolean) ? { ...result, country: countryCode } : null;
}

function list(value, field, max, item) {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new PartnerError(`${field} must be a list of at most ${max}.`);
  return value.map((entry, index) => item(entry, `${field}[${index}]`));
}

const RECORD_FIELDS = {
  orgName: (v) => requiredText(v, 'orgName', 200),
  contactName: (v) => text(v, 'contactName', 200),
  contactEmail: (v) => email(v, 'contactEmail'),
  contactPhone: (v) => text(v, 'contactPhone', 40),
  mailingAddress: (v) => address(v, 'mailingAddress'),
  gardenLocation: (v) => address(v, 'gardenLocation'),
  websiteUrl: (v) => webUrl(v, 'websiteUrl'),
  socialUrls: (v) => list(v, 'socialUrls', 10, webUrl).filter(Boolean),
  primaryType: (v) => oneOf(v, 'primaryType', PARTNER_TYPES),
  tags: (v) => [...new Set(list(v, 'tags', PARTNER_TYPES.length, (tag, field) => oneOf(tag, field, PARTNER_TYPES)))],
  source: (v) => oneOf(v, 'source', SOURCES),
  sourceDetail: (v) => text(v, 'sourceDetail', 500),
  notes: (v) => text(v, 'notes', 10_000),
  replySummary: (v) => text(v, 'replySummary', 4000),
  ourCommitments: (v) => text(v, 'ourCommitments', 4000),
  theirCommitments: (v) => text(v, 'theirCommitments', 4000)
};

export function readCreate(body) {
  onlyKeys(body, [...Object.keys(RECORD_FIELDS), 'id', 'status', 'followUpOn', 'followUpOwner', 'allowDuplicate'], 'Partner');
  return {
    id: body.id === undefined ? null : partnerId(body.id, 'id'),
    allowDuplicate: flag(body.allowDuplicate, 'allowDuplicate'),
    fields: Object.fromEntries(Object.entries(RECORD_FIELDS).map(([key, read]) => [key, read(body[key])])),
    status: body.status === undefined ? 'prospect' : oneOf(body.status, 'status', STATUSES),
    ...readFollowUp({ followUpOn: body.followUpOn, followUpOwner: body.followUpOwner })
  };
}

/** Only the given fields; null clears an optional one. */
export function readUpdate(body) {
  onlyKeys(body, Object.keys(RECORD_FIELDS), 'Partner update');
  const fields = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, RECORD_FIELDS[key](value)]));
  if (!Object.keys(fields).length) throw new PartnerError('Give at least one field to update.');
  return fields;
}

export function readStatus(body) {
  onlyKeys(body, ['status', 'note'], 'Status change');
  return { status: oneOf(body.status, 'status', STATUSES), note: text(body.note, 'note', 2000) };
}

export function readFollowUp(body) {
  onlyKeys(body, ['followUpOn', 'followUpOwner'], 'Follow-up');
  const followUpOn = day(body.followUpOn, 'followUpOn');
  // An owner with nothing to follow up on would be misleading.
  return { followUpOn, followUpOwner: followUpOn ? text(body.followUpOwner, 'followUpOwner', 200) : null };
}

export function readOutreach(body, today) {
  onlyKeys(body, ['occurredOn', 'channel', 'direction', 'summary', 'nextStep', 'followUpOn', 'followUpOwner'], 'Outreach entry');
  const occurredOn = pastDay(body.occurredOn, 'occurredOn', today);
  if (!occurredOn) throw new PartnerError('occurredOn is required.');
  return {
    entry: {
      occurredOn,
      channel: oneOf(body.channel, 'channel', OUTREACH_CHANNELS),
      direction: oneOf(body.direction, 'direction', ['inbound', 'outbound']),
      summary: requiredText(body.summary, 'summary', 4000),
      nextStep: text(body.nextStep, 'nextStep', 1000)
    },
    // Absent leaves the current follow-up alone; null clears it.
    followUp: body.followUpOn === undefined ? null
      : readFollowUp({ followUpOn: body.followUpOn, followUpOwner: body.followUpOwner })
  };
}

export function readPack(body, today) {
  onlyKeys(body, ['sentOn', 'carrier', 'tracking', 'contents', 'extraPackets', 'cards'], 'Seed pack');
  const sentOn = pastDay(body.sentOn, 'sentOn', today);
  if (!sentOn) throw new PartnerError('sentOn is required.');
  const contents = list(body.contents, 'contents', 50, (item, field) => {
    onlyKeys(item, ['crop', 'variety', 'quantity', 'source'], field);
    const quantity = count(item.quantity, `${field}.quantity`);
    if (!quantity) throw new PartnerError(`${field}.quantity must be at least 1 packet.`);
    return {
      crop: requiredText(item.crop, `${field}.crop`, 100),
      variety: text(item.variety, `${field}.variety`, 100),
      quantity,
      source: oneOf(item.source, `${field}.source`, SEED_SOURCES)
    };
  });
  if (!contents.length) throw new PartnerError('contents must list at least one crop.');
  return {
    sentOn,
    carrier: text(body.carrier, 'carrier', 100),
    tracking: text(body.tracking, 'tracking', 100),
    contents,
    extraPackets: count(body.extraPackets, 'extraPackets'),
    cards: list(body.cards, 'cards', 20, (card, field) => requiredText(card, field, 100))
  };
}

/** Merge the given fields over what is saved, so one date can be added at a time. */
function merge(saved, body, readers, what) {
  onlyKeys(body, Object.keys(readers), what);
  const given = Object.entries(body).filter(([, value]) => value !== undefined);
  if (!given.length) throw new PartnerError('Give at least one field to update.');
  return { ...saved, ...Object.fromEntries(given.map(([key, value]) => [key, readers[key](value)])) };
}

export function readSign(saved, body, today) {
  return merge(saved, body, {
    offeredOn: (v) => pastDay(v, 'offeredOn', today),
    sentOn: (v) => pastDay(v, 'sentOn', today),
    postedOn: (v) => pastDay(v, 'postedOn', today),
    photoUrl: (v) => webUrl(v, 'photoUrl'),
    photoPermission: (v) => flag(v, 'photoPermission')
  }, 'Sign');
}

export function readListing(saved, body, today) {
  const result = merge(saved, body, {
    ourUrl: (v) => {
      const url = webUrl(v, 'ourUrl');
      if (url && !/^(www\.)?oliviasgarden\.org$/.test(new URL(url).hostname)) {
        throw new PartnerError('ourUrl must be a page on oliviasgarden.org.');
      }
      return url;
    },
    ourListedOn: (v) => pastDay(v, 'ourListedOn', today),
    theirUrl: (v) => webUrl(v, 'theirUrl'),
    theirListedOn: (v) => pastDay(v, 'theirListedOn', today),
    theirVerifiedOn: (v) => pastDay(v, 'theirVerifiedOn', today),
    logoPermission: (v) => flag(v, 'logoPermission'),
    logoUrl: (v) => webUrl(v, 'logoUrl')
  }, 'Listing');
  if (result.theirVerifiedOn && !result.theirUrl) throw new PartnerError('theirUrl is required to verify their listing.');
  return result;
}

export function readSeason(value) {
  if (!/^20\d\d$/.test(String(value))) throw new PartnerError('Season must be a year like 2027.');
  return Number(value);
}

export function readCommitment(saved, body, today) {
  const result = merge(saved, body, {
    status: (v) => oneOf(v, 'status', COMMITMENT_STATUSES),
    plantsCommitted: (v) => count(v, 'plantsCommitted'),
    variety: (v) => text(v, 'variety', 100),
    expectedReturn: (v) => text(v, 'expectedReturn', 200),
    returnMethod: (v) => text(v, 'returnMethod', 200),
    returnedOn: (v) => pastDay(v, 'returnedOn', today),
    quantityReceived: (v) => text(v, 'quantityReceived', 200),
    qualityNotes: (v) => text(v, 'qualityNotes', 2000),
    isolationNotes: (v) => text(v, 'isolationNotes', 2000)
  }, 'Satellite commitment');
  if (!result.status) throw new PartnerError('status is required for a new commitment.');
  return result;
}

const roundTo = (value, decimals) => Number(value.toFixed(decimals)) + 0;

/**
 * The whole public profile, saved at once. Any save that leaves something
 * public must carry the approval for exactly this text, so an edited blurb can
 * never ride on an older permission.
 */
export function readPublicProfile(body, types, today) {
  onlyKeys(body, ['partnersPage', 'map', 'showBeforeListed', 'name', 'city', 'region', 'country', 'blurb', 'websiteUrl',
    'mapPrecision', 'mapLocation', 'exactLocationApproved', 'grantedOn', 'grantedBy', 'exactTextApproved'], 'Public profile');
  const partnersPage = flag(body.partnersPage, 'partnersPage');
  const map = flag(body.map, 'map');
  const live = partnersPage || map;
  const countryCode = country(body.country, 'country');
  const result = {
    partnersPage,
    map,
    showBeforeListed: flag(body.showBeforeListed, 'showBeforeListed'),
    name: live ? requiredText(body.name, 'name', 200) : text(body.name, 'name', 200),
    city: text(body.city, 'city', 100),
    region: region(body.region, 'region', countryCode),
    country: countryCode,
    blurb: text(body.blurb, 'blurb', 600),
    websiteUrl: webUrl(body.websiteUrl, 'websiteUrl'),
    mapPrecision: null,
    lat: null,
    lng: null,
    grantedOn: pastDay(body.grantedOn, 'grantedOn', today),
    grantedBy: text(body.grantedBy, 'grantedBy', 200)
  };
  if (!live) return result;

  if (types.includes('for_profit_resource_sharer')) {
    throw new PartnerError('For-profit resource sharers are not shown publicly as partners.');
  }
  if (!result.grantedOn || !result.grantedBy) {
    throw new PartnerError('grantedOn and grantedBy are required: record when permission was given and by whom.');
  }
  if (body.exactTextApproved !== true) {
    throw new PartnerError('exactTextApproved must be true: the partner has to approve exactly this public text.');
  }
  if (map) {
    result.mapPrecision = oneOf(body.mapPrecision ?? 'city', 'mapPrecision', ['city', 'exact']);
    if (result.mapPrecision === 'exact' && body.exactLocationApproved !== true) {
      throw new PartnerError('exactLocationApproved must be true to pin the exact garden location.');
    }
    if (!result.city) throw new PartnerError('city is required for a map pin.');
    onlyKeys(body.mapLocation ?? null, ['lat', 'lng'], 'mapLocation');
    const { lat, lng } = body.mapLocation;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
      throw new PartnerError('mapLocation must have a valid lat and lng.');
    }
    // City pins keep about 1 km, exact ones about 1 m.
    const decimals = result.mapPrecision === 'exact' ? 5 : 2;
    result.lat = roundTo(lat, decimals);
    result.lng = roundTo(lng, decimals);
  }
  return result;
}

export function orgNameKey(name) {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function domainsOf({ websiteUrl, contactEmail }) {
  const hosts = [websiteUrl ? new URL(websiteUrl).hostname : null, contactEmail?.split('@').pop()]
    .filter(Boolean).map((host) => host.toLowerCase().replace(/^www\./, ''));
  return [...new Set(hosts)].filter((host) => !SHARED_DOMAINS.has(host));
}

export function readListQuery(params = {}) {
  const filter = (key, options) => (params[key] ? oneOf(params[key], key, options) : null);
  const integer = (key, fallback, max) => {
    if (params[key] === undefined) return fallback;
    const value = Number(params[key]);
    if (!Number.isInteger(value) || value < 0 || value > max) throw new PartnerError(`${key} must be a whole number up to ${max}.`);
    return value;
  };
  return {
    search: text(params.search, 'search', 200),
    type: filter('type', PARTNER_TYPES),
    status: filter('status', STATUSES),
    source: filter('source', SOURCES),
    followUp: filter('followUp', FOLLOW_UP_FILTERS),
    sort: filter('sort', SORTS) ?? 'follow_up',
    limit: Math.max(1, integer('limit', 50, 200)),
    offset: integer('offset', 0, 1_000_000)
  };
}

/** Quote for CSV, and keep a spreadsheet from running a cell as a formula. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
