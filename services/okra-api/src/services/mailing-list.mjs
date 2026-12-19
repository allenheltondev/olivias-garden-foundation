/**
 * A bulk mail batch's addresses as a mailing list a nonprofit mail shop
 * (lettershop) can import: one row per piece, separate name and address
 * fields, two-letter USPS state codes, the 5-digit ZIP and ZIP+4 in their own
 * columns, and a record id to match their output back to our requests.
 *
 * Nonprofit bulk mail (USPS Marketing Mail at nonprofit prices) is domestic
 * only. International selections require separate service. The shop
 * will still CASS-certify, NCOA-update and presort the list; this file just
 * hands it over clean. Rows that will need their attention are listed in
 * `issues`.
 */

/** USPS Marketing Mail's minimum for a bulk mailing: 200 pieces (or 50 lb). */
export const MARKETING_MAIL_MIN_PIECES = 200;

export const MAILING_LIST_COLUMNS = [
  ['sequence', 'Seq'],
  ['recordId', 'Record ID'],
  ['fullName', 'Full Name'],
  ['firstName', 'First Name'],
  ['lastName', 'Last Name'],
  ['address1', 'Address 1'],
  ['address2', 'Address 2'],
  ['city', 'City'],
  ['state', 'State'],
  ['zip5', 'ZIP'],
  ['zip4', 'ZIP+4'],
];

// USPS state, district, territory and military codes (Publication 28, Appendix B).
const STATE_NAMES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', 'washington dc': 'DC', 'washington d c': 'DC', florida: 'FL',
  georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY',
  louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA',
  'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'american samoa': 'AS', guam: 'GU', 'northern mariana islands': 'MP', 'puerto rico': 'PR',
  'virgin islands': 'VI', 'us virgin islands': 'VI', 'u s virgin islands': 'VI', 'federated states of micronesia': 'FM',
  micronesia: 'FM', 'marshall islands': 'MH', palau: 'PW',
  'armed forces americas': 'AA', 'armed forces europe': 'AE', 'armed forces pacific': 'AP',
};
const STATE_CODES = new Set(Object.values(STATE_NAMES));

/** "Texas", "tx", "T.X." → "TX"; null when it is not a USPS state code or name. */
export function uspsState(region) {
  if (typeof region !== 'string') return null;
  const key = region.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const compact = key.replace(/ /g, '').toUpperCase();
  if (compact.length === 2 && STATE_CODES.has(compact)) return compact;
  return Object.hasOwn(STATE_NAMES, key) ? STATE_NAMES[key] : null;
}

/** "78701-1234" / "787011234" → { zip5, zip4 }; null when it is not a US ZIP. */
export function splitZip(postalCode) {
  const digits = String(postalCode ?? '').replace(/[\s-]/g, '');
  if (/^\d{5}$/.test(digits)) return { zip5: digits, zip4: '' };
  if (/^\d{9}$/.test(digits)) return { zip5: digits.slice(0, 5), zip4: digits.slice(5) };
  return null;
}

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'md', 'phd', 'esq']);

/** Best-effort first / last name from one name field; Full Name is always the source of truth. */
export function splitName(name) {
  const tokens = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { firstName: '', lastName: '' };
  if (tokens.length === 1) return { firstName: tokens[0], lastName: '' };
  let end = tokens.length;
  while (end > 2 && SUFFIXES.has(tokens[end - 1].toLowerCase().replace(/[.,]/g, ''))) end -= 1;
  return { firstName: tokens[0], lastName: tokens.slice(end - 1).join(' ').replace(/,/g, '') };
}

/** One mailing list row for a request, and what the shop may need to look at. */
export function mailingRow(request, sequence) {
  const a = request.mailingAddress ?? request.shippingAddress ?? {};
  const international = request.batchTier === 'international';
  const issues = [];
  const state = uspsState(a.region);
  if (!international && !state) issues.push(`state not recognised: "${a.region ?? ''}"`);
  const zip = splitZip(a.postalCode);
  if (!international && !zip) issues.push(`ZIP not a US ZIP: "${a.postalCode ?? ''}"`);
  const check = request.addressCheck?.status;
  if (['not_found', 'street_not_found', 'mismatch'].includes(check)) issues.push(`address check: ${check}`);
  const fullName = String(request.name ?? '').trim().replace(/\s+/g, ' ');
  return {
    row: {
      sequence,
      recordId: request.id,
      country: a.country,
      fullName,
      ...splitName(fullName),
      address1: a.line1 ?? '',
      address2: a.line2 ?? '',
      city: a.city ?? '',
      state: state ?? a.region ?? '',
      zip5: zip?.zip5 ?? a.postalCode ?? '',
      zip4: zip?.zip4 ?? '',
    },
    issues,
  };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value).replace(/[\r\n]+/g, ' ');
  // Defuse values a spreadsheet would run as a formula; quote what needs it.
  const safe = /^[=+\-@\t]/.test(text) ? `'${text}` : text;
  return /[",]/.test(safe) || safe !== text ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV (CRLF line ends), header row first. ZIPs are text, so leading zeros survive. */
export function mailingListCsv(rows, includeCountry = false) {
  const columns = includeCountry ? [...MAILING_LIST_COLUMNS, ['country', 'Country']] : MAILING_LIST_COLUMNS;
  const header = columns.map(([, label]) => csvCell(label)).join(',');
  const lines = rows.map((row) => columns.map(([key]) => csvCell(row[key])).join(','));
  return [header, ...lines].join('\r\n') + '\r\n';
}

/** Whether a request's address can go in a nonprofit bulk mailing at all. */
export function isDomesticMail(request) {
  return request.fulfillmentMethod === 'mail' && String(request.shippingAddress?.country ?? '').trim().toUpperCase() === 'US';
}
