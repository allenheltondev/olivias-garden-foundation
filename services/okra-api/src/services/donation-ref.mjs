/**
 * The donationRef okra-api gives the person who just made a seed request, so
 * an optional pay-it-forward gift can be tied to that request (#454).
 *
 * Format: sr_<nonce>.<tag>. The nonce is 18 random bytes; the tag is an HMAC
 * of it under a key only okra-api and web-api can read, so web-api can tell a
 * ref okra-api issued from a made-up one without looking the request up. The
 * ref is not the request id and carries nothing about the request.
 *
 * web-api verifies with the same scheme (services/web-api/src/services/
 * seed-request-ref.mjs); keep the two in step.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const TAG_CONTEXT = 'seed-request-ref:v1:';

export function signDonationRef(nonce, key) {
  const tag = createHmac('sha256', key).update(`${TAG_CONTEXT}${nonce}`).digest('base64url').slice(0, 22);
  return `sr_${nonce}.${tag}`;
}

/** A new signed ref, or undefined without a key (the confirmation then skips the ask). */
export function issueDonationRef(key) {
  if (!key) return undefined;
  return signDonationRef(randomBytes(18).toString('base64url'), key);
}

let cachedKey = null;

/**
 * The signing key: SEED_REQUEST_REF_SIGNING_KEY if set (local runs, tests),
 * else the SecureString parameter named by SEED_REQUEST_REF_SIGNING_PARAMETER_NAME, read once per
 * container. Never throws: without a key the request is stored without a ref.
 */
export async function getDonationRefKey({ env = process.env, client } = {}) {
  if (env.SEED_REQUEST_REF_SIGNING_KEY) return env.SEED_REQUEST_REF_SIGNING_KEY;
  const parameterName = env.SEED_REQUEST_REF_SIGNING_PARAMETER_NAME;
  if (!parameterName) return undefined;
  if (!cachedKey) {
    cachedKey = (client ?? new SSMClient({}))
      .send(new GetParameterCommand({ Name: parameterName, WithDecryption: true }))
      .then((out) => {
        if (!out.Parameter?.Value) throw new Error('empty parameter');
        return out.Parameter.Value;
      })
      .catch((error) => {
        cachedKey = null;
        console.error(JSON.stringify({
          level: 'error',
          message: 'Could not read the seed request ref signing key; issuing no donationRef',
          error: error?.name ?? String(error)
        }));
        return undefined;
      });
  }
  return cachedKey;
}

/** Test hook: forget the cached key. */
export function resetDonationRefKeyCache() {
  cachedKey = null;
}
