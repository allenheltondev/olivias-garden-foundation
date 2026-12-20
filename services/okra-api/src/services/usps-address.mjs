/**
 * USPS Addresses API v3 (apis.usps.com): standardizes a US address and reports
 * Delivery Point Validation (DPV), whether USPS can deliver to it. Used by
 * address-check.mjs for US addresses; other countries stay on Amazon Location.
 *
 * Credentials: USPS_CLIENT_ID and USPS_CLIENT_SECRET (local runs, tests), else
 * the SecureString parameter named by USPS_CREDENTIALS_PARAMETER_NAME holding
 * {"clientId":"...","clientSecret":"..."}. Without either, or while the
 * parameter doesn't exist yet, `getUspsLookup` returns null and callers fall
 * back to Amazon Location.
 *
 * USPS terms allow this API only for addresses we mail to with USPS.
 */

import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const BASE_URL = 'https://apis.usps.com';
const TIMEOUT_MS = 10_000;
/** Refresh a token this long before USPS says it expires. */
const TOKEN_MARGIN_MS = 60_000;

/** USPS error codes for an address it could not resolve to one delivery point. */
export const NOT_FOUND_CODES = new Set(['010001', '010002', '010003', '010004', '010005']);
export const MULTIPLE_MATCHES_CODE = '010006';

let cachedCredentials = null;

async function readCredentials({ env = process.env, ssm } = {}) {
  if (env.USPS_CLIENT_ID && env.USPS_CLIENT_SECRET) {
    return { clientId: env.USPS_CLIENT_ID, clientSecret: env.USPS_CLIENT_SECRET };
  }
  const parameterName = env.USPS_CREDENTIALS_PARAMETER_NAME;
  if (!parameterName) return null;
  if (!cachedCredentials) {
    cachedCredentials = (ssm ?? new SSMClient({}))
      .send(new GetParameterCommand({ Name: parameterName, WithDecryption: true }))
      .then((out) => {
        const value = JSON.parse(out.Parameter?.Value ?? '{}');
        if (!value.clientId || !value.clientSecret) throw new Error('USPS credentials parameter needs clientId and clientSecret');
        return { clientId: value.clientId, clientSecret: value.clientSecret };
      })
      .catch((error) => {
        cachedCredentials = null; // read again next time
        if (error?.name === 'ParameterNotFound') {
          console.warn(JSON.stringify({ level: 'warn', message: 'USPS credentials parameter not found; using Amazon Location' }));
          return null;
        }
        throw error;
      });
  }
  return cachedCredentials;
}

class UspsError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'UspsError';
    this.status = status;
    this.code = code;
  }
}

/** The first USPS error code in an error body, e.g. "010005". */
export function uspsErrorCode(body) {
  const error = body?.error ?? body;
  for (const item of error?.errors ?? []) {
    if (item?.code) return String(item.code);
  }
  return error?.code ? String(error.code) : null;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * A lookup function for a configured account, or null when USPS isn't
 * configured. The lookup resolves to `{ address, additionalInfo, ... }` on a
 * match, or `{ errorCode }` when USPS says it can't resolve the address; it
 * throws for anything else (auth, rate limit, outage) so the caller retries.
 */
export async function getUspsLookup({ env = process.env, ssm, fetchImpl = fetch } = {}) {
  const credentials = await readCredentials({ env, ssm });
  if (!credentials) return null;
  return createUspsLookup(credentials, { fetchImpl });
}

/**
 * Whether a 200 can be trusted: it has a DPV result and, when USPS confirms
 * any delivery point (DPV Y, D or S), the street, city, state and 5-digit ZIP
 * Code a mailing address needs.
 */
export function isCompleteResult(body) {
  const address = body?.address;
  const dpv = String(body?.additionalInfo?.DPVConfirmation ?? '').trim().toUpperCase();
  if (!address || typeof address !== 'object' || !dpv) return false;
  if (dpv === 'N') return true;
  const filled = (value) => typeof value === 'string' && value.trim() !== '';
  return filled(address.streetAddress) && filled(address.city) && /^[A-Z]{2}$/i.test(String(address.state ?? '').trim())
    && /^\d{5}$/.test(String(address.ZIPCode ?? '').trim());
}

let sharedToken = null;

/** Test hook: forget cached credentials and token. */
export function resetUspsCache() {
  cachedCredentials = null;
  sharedToken = null;
}

export function createUspsLookup({ clientId, clientSecret }, { fetchImpl = fetch, now = Date.now } = {}) {
  async function token(force = false) {
    if (!force && sharedToken?.clientId === clientId && sharedToken.expiresAt > now()) return sharedToken.value;
    const response = await fetchImpl(`${BASE_URL}/oauth2/v3/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await readJson(response);
    if (!response.ok || !body?.access_token) {
      throw new UspsError(`USPS token request failed (${response.status})`, { status: response.status });
    }
    const seconds = Number(body.expires_in);
    sharedToken = {
      clientId,
      value: body.access_token,
      expiresAt: now() + (Number.isFinite(seconds) ? seconds * 1000 : 0) - TOKEN_MARGIN_MS,
    };
    return sharedToken.value;
  }

  return async function lookup(query) {
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetchImpl(`${BASE_URL}/addresses/v3/address?${params}`, {
        headers: { accept: 'application/json', authorization: `Bearer ${await token(attempt > 0)}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 401 && attempt === 0) continue; // token revoked or expired early
      const body = await readJson(response);
      if (response.ok) {
        // An unreadable or partial success must not be saved as a verdict: throw so it is retried.
        if (!isCompleteResult(body)) {
          throw new UspsError(`USPS returned an incomplete address result (${response.status})`, { status: response.status });
        }
        return body;
      }
      const code = uspsErrorCode(body);
      if ((response.status === 400 || response.status === 404) && (NOT_FOUND_CODES.has(code) || code === MULTIPLE_MATCHES_CODE)) {
        return { errorCode: code };
      }
      throw new UspsError(`USPS address lookup failed (${response.status}${code ? ` ${code}` : ''})`, { status: response.status, code });
    }
  };
}
