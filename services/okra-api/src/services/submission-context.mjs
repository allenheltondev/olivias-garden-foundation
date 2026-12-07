/**
 * Where a seed request came from, kept so an operator can tell a surge of real
 * people from a bot (docs/mcp-server.md, "Verifying seed requests").
 *
 * Two halves:
 * - What the browser reports (`source` in the request body): the external page
 *   that sent the visitor, the page they landed on, UTM tags and the page they
 *   submitted from. Self-reported and unverified, like any client field.
 * - What the server sees: the client IP, never stored as-is in this record
 *   (the rate limiter in seed-requests.mjs separately keys a counter row by
 *   the raw IP for its window). It is kept as a
 *   keyed hash (equal IPs give equal hashes, but the hash cannot be reversed
 *   without the key) and as its network prefix (/24 for IPv4, /48 for IPv6),
 *   plus the user agent and, when API Gateway's CloudFront edge supplies it,
 *   the country the IP is in.
 */

import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const SOURCE_STRING = (maxLength) => ({ type: 'string', maxLength });

/** JSON schema for the optional `source` object in POST /requests. */
export const submissionSourceSchema = {
  type: 'object',
  properties: {
    referrer: SOURCE_STRING(500),
    landingPage: SOURCE_STRING(500),
    submittedFrom: SOURCE_STRING(500),
    utmSource: SOURCE_STRING(200),
    utmMedium: SOURCE_STRING(200),
    utmCampaign: SOURCE_STRING(200),
    utmTerm: SOURCE_STRING(200),
    utmContent: SOURCE_STRING(200),
    firstSeenAt: SOURCE_STRING(40)
  },
  additionalProperties: false
};

const SOURCE_FIELDS = Object.keys(submissionSourceSchema.properties);
const MAX_USER_AGENT_LENGTH = 400;

function header(headers, name) {
  if (!headers) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && typeof value === 'string') return value;
  }
  return undefined;
}

function cleanString(value, max) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function expandIPv6(ip) {
  const [head, tail] = ip.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : 8 - headParts.length - tailParts.length;
  return [...headParts, ...Array(missing).fill('0'), ...tailParts].map((part) => part.toLowerCase().replace(/^0+(?=.)/, ''));
}

/** The network an IP is in: a.b.c.0/24 for IPv4, the first three groups /48 for IPv6. */
export function networkPrefix(ip) {
  if (typeof ip !== 'string') return undefined;
  if (isIPv4(ip)) {
    const [a, b, c] = ip.split('.');
    return `${a}.${b}.${c}.0/24`;
  }
  if (isIPv6(ip)) {
    // An IPv4-mapped address (::ffff:1.2.3.4) is an IPv4 client.
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return networkPrefix(mapped[1]);
    return `${expandIPv6(ip).slice(0, 3).join(':')}::/48`;
  }
  return undefined;
}

/** A keyed hash of the IP, or undefined when there is no key or no valid IP. */
export function hashIp(ip, key) {
  if (!key || typeof ip !== 'string' || (!isIPv4(ip) && !isIPv6(ip))) return undefined;
  return createHmac('sha256', key).update(ip.toLowerCase()).digest('hex').slice(0, 24);
}

let cachedKey = null;

/**
 * The IP hash key: SEED_REQUEST_IP_HASH_KEY if set (local runs, tests), else
 * the SecureString parameter named by SEED_REQUEST_IP_HASH_PARAMETER_NAME, read once per
 * container. Never throws: without a key the request is still stored, just
 * without ipHash (ipNetwork is still recorded).
 */
export async function getIpHashKey({ env = process.env, client } = {}) {
  if (env.SEED_REQUEST_IP_HASH_KEY) return env.SEED_REQUEST_IP_HASH_KEY;
  const parameterName = env.SEED_REQUEST_IP_HASH_PARAMETER_NAME;
  if (!parameterName) return undefined;
  if (!cachedKey) {
    cachedKey = (client ?? new SSMClient({}))
      .send(new GetParameterCommand({ Name: parameterName, WithDecryption: true }))
      .then((out) => {
        if (!out.Parameter?.Value) throw new Error('empty parameter');
        return out.Parameter.Value;
      })
      .catch((error) => {
        cachedKey = null; // retry on the next request
        console.error(JSON.stringify({
          level: 'error',
          message: 'Could not read the seed request IP hash key; storing the request without ipHash',
          error: error?.name ?? String(error)
        }));
        return undefined;
      });
  }
  return cachedKey;
}

/** Test hook: forget the cached key. */
export function resetIpHashKeyCache() {
  cachedKey = null;
}

/**
 * The submissionContext stored on a new seed request.
 * @param {object} event API Gateway REST proxy event
 * @param {object|undefined} source the request body's `source`
 * @param {string|undefined} ipHashKey secret for hashIp
 */
export function buildSubmissionContext(event, source, ipHashKey) {
  const sourceIp = event?.requestContext?.identity?.sourceIp;
  const headers = event?.headers;
  const context = {
    ipHash: hashIp(sourceIp, ipHashKey),
    ipNetwork: networkPrefix(sourceIp),
    ipCountry: cleanString(header(headers, 'CloudFront-Viewer-Country'), 8)?.toUpperCase(),
    userAgent: cleanString(header(headers, 'User-Agent'), MAX_USER_AGENT_LENGTH)
  };
  for (const field of SOURCE_FIELDS) {
    context[field] = cleanString(source?.[field], submissionSourceSchema.properties[field].maxLength);
  }
  const present = Object.fromEntries(Object.entries(context).filter(([, value]) => value !== undefined));
  return Object.keys(present).length > 0 ? present : undefined;
}
