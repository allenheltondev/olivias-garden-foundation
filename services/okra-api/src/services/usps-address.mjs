/**
 * USPS delivery point data for a US address, from the Google Maps Platform
 * Address Validation API in USPS CASS mode (`enableUspsCass`). Google is a
 * CASS-certified USPS licensee; its `uspsData` carries Delivery Point
 * Validation (DPV), whether USPS can deliver to the address, and the
 * standardized address with ZIP+4. Used by address-check.mjs for US
 * addresses; other countries stay on Amazon Location.
 *
 * The lookup returns that data in one shape (`{ address, additionalInfo }`,
 * the fields `evaluateUspsAddress` reads), so the verdict logic doesn't
 * depend on the provider.
 *
 * API key: GOOGLE_ADDRESS_VALIDATION_API_KEY (local runs, tests), else the
 * SecureString parameter named by GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME.
 * Without either, or while the parameter doesn't exist yet, `getUspsLookup`
 * returns null and callers fall back to Amazon Location.
 */

import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const ENDPOINT = 'https://addressvalidation.googleapis.com/v1:validateAddress';
const TIMEOUT_MS = 10_000;

/** `errorCode` when USPS didn't run DPV on the address: unverified, not undeliverable. */
export const UNVERIFIED = 'unverified';

// USPS secondary unit designators that close a standardized first line: "111 8TH AVE FL 4".
const TRAILING_UNIT = /\s+((?:APT|BLDG|DEPT|FL|HNGR|LOT|RM|SPC|STE|TRLR|UNIT|#)\s*[\w-]+|BSMT|FRNT|LBBY|LOWR|OFC|PH|REAR|SIDE|UPPR)$/i;

let cachedKey = null;

async function readApiKey({ env = process.env, ssm } = {}) {
  if (env.GOOGLE_ADDRESS_VALIDATION_API_KEY) return env.GOOGLE_ADDRESS_VALIDATION_API_KEY;
  const parameterName = env.GOOGLE_ADDRESS_VALIDATION_KEY_PARAMETER_NAME;
  if (!parameterName) return null;
  if (!cachedKey) {
    cachedKey = (ssm ?? new SSMClient({}))
      .send(new GetParameterCommand({ Name: parameterName, WithDecryption: true }))
      .then((out) => {
        const value = out.Parameter?.Value?.trim();
        if (!value) throw new Error('Google Address Validation key parameter is empty');
        return value;
      })
      .catch((error) => {
        cachedKey = null; // read again next time
        if (error?.name === 'ParameterNotFound') {
          console.warn(JSON.stringify({ level: 'warn', message: 'Google Address Validation key not found; using Amazon Location' }));
          return null;
        }
        throw error;
      });
  }
  return cachedKey;
}

/** Test hook: forget the cached key. */
export function resetUspsCache() {
  cachedKey = null;
}

class AddressValidationError extends Error {
  constructor(message, { status } = {}) {
    super(message);
    this.name = 'AddressValidationError';
    this.status = status;
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Whether a lookup result can be trusted: it has a DPV result and, when USPS
 * confirms any delivery point (DPV Y, D or S), the street, city, state and
 * 5-digit ZIP Code a mailing address needs.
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

/**
 * Google's `uspsData` as `{ address, additionalInfo }`, or `{ errorCode:
 * 'unverified' }` when USPS didn't submit the address for DPV. Null when
 * there is no USPS data, or USPS processing was suspended (`errorMessage`, a
 * retrieval failure): the caller retries rather than saving a verdict.
 */
export function fromGoogle(body) {
  const usps = body?.result?.uspsData;
  if (!usps || typeof usps !== 'object' || usps.errorMessage) return null;
  const dpv = String(usps.dpvConfirmation ?? '').trim().toUpperCase();
  if (!dpv) return { errorCode: UNVERIFIED };
  const standard = usps.standardizedAddress ?? {};
  const first = String(standard.firstAddressLine ?? '').trim();
  const second = String(standard.secondAddressLine ?? '').trim();
  const unit = second ? null : first.match(TRAILING_UNIT);
  return {
    address: {
      streetAddress: unit ? first.slice(0, unit.index) : first,
      secondaryAddress: second || unit?.[1] || null,
      city: standard.city ?? null,
      state: standard.state ?? null,
      ZIPCode: standard.zipCode ?? null,
      ZIPPlus4: standard.zipCodeExtension ?? null,
    },
    additionalInfo: {
      DPVConfirmation: dpv,
      DPVCMRA: usps.dpvCmra ?? null,
      vacant: usps.dpvVacant ?? null,
      // No-stat: USPS knows the address but doesn't deliver there (reason 5: not receiving delivery).
      noStat: usps.dpvNoStat ?? null,
      noStatReason: usps.dpvNoStatReasonCode ?? null,
      carrierRoute: usps.carrierRoute ?? null,
    },
  };
}

/**
 * A lookup function for a configured key, or null when it isn't configured.
 * The lookup resolves to `{ address, additionalInfo }` or `{ errorCode }`; it
 * throws for anything else (auth, quota, outage, an incomplete response) so
 * the caller retries and nothing is saved.
 */
export async function getUspsLookup({ env = process.env, ssm, fetchImpl = fetch } = {}) {
  const apiKey = await readApiKey({ env, ssm });
  if (!apiKey) return null;
  return createUspsLookup({ apiKey }, { fetchImpl });
}

export function createUspsLookup({ apiKey }, { fetchImpl = fetch } = {}) {
  return async function lookup(query) {
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        address: {
          regionCode: 'US',
          addressLines: [query.streetAddress, query.secondaryAddress].filter(Boolean),
          ...(query.city ? { locality: query.city } : {}),
          administrativeArea: query.state,
          ...(query.ZIPCode ? { postalCode: query.ZIPCode } : {}),
        },
        enableUspsCass: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await readJson(response);
    if (!response.ok) {
      const reason = body?.error?.status ? ` ${body.error.status}` : '';
      throw new AddressValidationError(`Address validation failed (${response.status}${reason})`, { status: response.status });
    }
    if (body?.result?.uspsData?.errorMessage) {
      throw new AddressValidationError('USPS data unavailable: processing was suspended for this address', { status: response.status });
    }
    const result = fromGoogle(body);
    // An unreadable or partial success must not be saved as a verdict: throw so it is retried.
    if (!result || (!result.errorCode && !isCompleteResult(result))) {
      throw new AddressValidationError(`Address validation returned an incomplete result (${response.status})`, { status: response.status });
    }
    return result;
  };
}
