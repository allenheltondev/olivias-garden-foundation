/**
 * Review a batch of seed requests for signs they aren't from real people
 * (tool `review_seed_requests`, docs/mcp-server.md "Verifying seed requests").
 *
 * Pure: takes the okra admin API's queue rows, returns counts, groupings and a
 * flagged list with reasons. It decides nothing; the operator does. Signals:
 *  - address check (okra-api address-check.mjs): not_found, mismatch,
 *    street_not_found, and uncertain matches that are weak or incomplete
 *    (an interpolated position alone is common for real addresses)
 *  - the same email, street address or IP (ipHash) on more than one request
 *  - many requests from one network (ipNetwork)
 *  - a disposable email domain
 *  - bursts: several requests within a few minutes of each other
 */

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com', 'discard.email', 'dispostable.com', 'emailondeck.com', 'fakeinbox.com',
  'getnada.com', 'guerrillamail.com', 'guerrillamail.net', 'mailinator.com', 'maildrop.cc',
  'mailnesia.com', 'mintemail.com', 'mohmal.com', 'sharklasers.com', 'spamgourmet.com',
  'temp-mail.org', 'tempmail.com', 'tempmail.net', 'throwawaymail.com', 'trashmail.com',
  'yopmail.com'
]);

/** Uncertain address matches worth a look; an interpolated position alone is common for real addresses. */
const WEAK_MATCH_ISSUES = new Set(['street_partial', 'low_score', 'unconfirmed', 'unit_missing', 'unit_unconfirmed', 'vacant', 'multiple_matches']);

export const BURST_WINDOW_MS = 5 * 60 * 1000;
export const BURST_SIZE = 3;
export const BUSY_NETWORK_SIZE = 3;
const TOP = 10;

function emailDomain(email) {
  const at = typeof email === 'string' ? email.lastIndexOf('@') : -1;
  return at >= 0 ? email.slice(at + 1).toLowerCase() : null;
}

function addressKey(address) {
  if (!address?.line1) return null;
  const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return [norm(address.line1), norm(address.line2), norm(address.postalCode).slice(0, 5)].join('|');
}

function referrerHost(referrer) {
  if (!referrer) return null;
  try {
    return new URL(referrer).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function tally(rows, valueOf, fallback, limit = TOP) {
  const counts = new Map();
  for (const row of rows) {
    const value = valueOf(row) ?? fallback;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }));
}

function timeOf(row) {
  const t = Date.parse(row.createdAt ?? '');
  return Number.isFinite(t) ? t : null;
}

/** Ids of requests in a run of BURST_SIZE or more within BURST_WINDOW_MS. */
export function burstIds(rows) {
  const timed = rows.filter((r) => timeOf(r) !== null).sort((a, b) => timeOf(a) - timeOf(b));
  const ids = new Set();
  let start = 0;
  for (let end = 0; end < timed.length; end += 1) {
    while (timeOf(timed[end]) - timeOf(timed[start]) > BURST_WINDOW_MS) start += 1;
    if (end - start + 1 >= BURST_SIZE) {
      for (let i = start; i <= end; i += 1) ids.add(timed[i].id);
    }
  }
  return ids;
}

export function reviewSeedRequests(rows) {
  const reasons = new Map(rows.map((r) => [r.id, []]));
  const flag = (row, reason) => reasons.get(row.id).push(reason);

  const duplicates = { email: [], address: [], ip: [] };
  const groupings = [
    ['email', (r) => r.email?.toLowerCase() ?? null, 'same_email'],
    ['address', (r) => (r.fulfillmentMethod === 'mail' ? addressKey(r.shippingAddress) : null), 'same_address'],
    ['ip', (r) => r.source?.ipHash ?? null, 'same_ip']
  ];
  for (const [kind, keyOf, reason] of groupings) {
    for (const group of groupBy(rows, keyOf).values()) {
      if (group.length < 2) continue;
      duplicates[kind].push({ count: group.length, ids: group.map((r) => r.id), names: group.map((r) => r.name) });
      for (const row of group) flag(row, `${reason} (${group.length})`);
    }
  }

  const busyNetworks = [];
  for (const [network, group] of groupBy(rows, (r) => r.source?.ipNetwork ?? null)) {
    if (group.length < BUSY_NETWORK_SIZE) continue;
    busyNetworks.push({ network, count: group.length, ids: group.map((r) => r.id) });
    for (const row of group) flag(row, `busy_network (${group.length} from ${network})`);
  }

  const addressCheck = { verified: 0, uncertain: 0, mismatch: 0, street_not_found: 0, not_found: 0, unchecked: 0, not_mailed: 0 };
  for (const row of rows) {
    if (row.fulfillmentMethod !== 'mail') {
      addressCheck.not_mailed += 1;
      continue;
    }
    const status = row.addressCheck?.status;
    if (!status || !(status in addressCheck)) {
      addressCheck.unchecked += 1;
      continue;
    }
    addressCheck[status] += 1;
    if (status === 'not_found') flag(row, 'address_not_found');
    if (status === 'street_not_found') flag(row, 'street_not_found');
    if (status === 'mismatch') flag(row, `address_mismatch (${row.addressCheck.issues?.join(', ') || 'details unknown'})`);
    if (status === 'uncertain') {
      const weak = (row.addressCheck.issues ?? []).filter((issue) => WEAK_MATCH_ISSUES.has(issue));
      if (weak.length > 0) flag(row, `address_uncertain (${weak.join(', ')})`);
    }
  }

  for (const row of rows) {
    if (DISPOSABLE_EMAIL_DOMAINS.has(emailDomain(row.email))) flag(row, 'disposable_email');
  }
  const bursts = burstIds(rows);
  for (const row of rows) if (bursts.has(row.id)) flag(row, 'burst');

  const byDay = tally(rows, (r) => r.createdAt?.slice(0, 10) ?? null, 'unknown', Infinity).sort((a, b) => String(a.value).localeCompare(String(b.value)));
  const byHourUtc = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    count: rows.filter((r) => timeOf(r) !== null && new Date(timeOf(r)).getUTCHours() === hour).length
  }));
  const withSource = rows.filter((r) => r.source);

  const flagged = rows
    .filter((r) => reasons.get(r.id).length > 0)
    .map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      city: r.shippingAddress?.city ?? null,
      region: r.shippingAddress?.region ?? null,
      createdAt: r.createdAt,
      reasons: reasons.get(r.id)
    }))
    .sort((a, b) => b.reasons.length - a.reasons.length);

  return {
    total: rows.length,
    flaggedCount: flagged.length,
    addressCheck,
    duplicates,
    busyNetworks,
    sources: {
      recorded: withSource.length,
      notRecorded: rows.length - withSource.length,
      referrers: tally(withSource, (r) => referrerHost(r.source.referrer), '(none: direct, app or hidden)'),
      utmSources: tally(withSource.filter((r) => r.source.utmSource), (r) => r.source.utmSource),
      landingPages: tally(withSource, (r) => r.source.landingPage, '(unknown)'),
      ipCountries: tally(withSource, (r) => r.source.ipCountry, '(unknown)'),
      heardAboutUs: tally(rows, (r) => r.heardAboutUs, '(not answered)')
    },
    byState: tally(rows.filter((r) => r.fulfillmentMethod === 'mail'), (r) => r.shippingAddress?.region?.toUpperCase() ?? null, '(none)', Infinity),
    byDay,
    byHourUtc,
    flagged
  };
}
