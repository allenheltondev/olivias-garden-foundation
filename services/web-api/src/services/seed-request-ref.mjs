/**
 * Verifies the donationRef okra-api issues with each new seed request, sent
 * back here as seedRequestRef on a pay-it-forward gift (#454).
 *
 * Format: sr_<nonce>.<tag>, where the tag is an HMAC of the nonce under a key
 * shared with okra-api (services/okra-api/src/services/donation-ref.mjs; keep
 * the two in step). A valid tag means okra-api issued the ref, so a made-up
 * ref can't claim the lower pay-it-forward minimum or an orphan attribution.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

export const SEED_REQUEST_REF_PATTERN_SOURCE = '^sr_[A-Za-z0-9_-]{24}\\.[A-Za-z0-9_-]{22}$';
const SEED_REQUEST_REF_PATTERN = new RegExp(SEED_REQUEST_REF_PATTERN_SOURCE);
const TAG_CONTEXT = 'seed-request-ref:v1:';

export function isWellFormedSeedRequestRef(ref) {
  return typeof ref === 'string' && SEED_REQUEST_REF_PATTERN.test(ref);
}

export function verifySeedRequestRef(ref, key) {
  if (!key || !isWellFormedSeedRequestRef(ref)) return false;
  const [nonce, tag] = ref.slice(3).split('.');
  const expected = createHmac('sha256', key).update(`${TAG_CONTEXT}${nonce}`).digest('base64url').slice(0, 22);
  return timingSafeEqual(Buffer.from(tag), Buffer.from(expected));
}

let cachedKey = null;

/**
 * The signing key: SEED_REQUEST_REF_SIGNING_KEY if set (local runs, tests),
 * else the okra-api secret named by SEED_REQUEST_REF_SIGNING_SECRET_ID, read
 * once per container. Throws when none is available, so pay-it-forward
 * checkout answers 503 rather than accepting refs it cannot check.
 */
export async function getSeedRequestRefKey({ env = process.env, client } = {}) {
  if (env.SEED_REQUEST_REF_SIGNING_KEY) return env.SEED_REQUEST_REF_SIGNING_KEY;
  const secretId = env.SEED_REQUEST_REF_SIGNING_SECRET_ID;
  if (!secretId) {
    throw new Error('Seed request ref signing key is not configured');
  }
  if (!cachedKey) {
    cachedKey = (client ?? new SecretsManagerClient({}))
      .send(new GetSecretValueCommand({ SecretId: secretId }))
      .then((out) => {
        if (!out.SecretString) throw new Error('empty secret');
        return out.SecretString;
      })
      .catch((error) => {
        cachedKey = null;
        console.error(JSON.stringify({
          level: 'error',
          message: 'Could not read the seed request ref signing key',
          error: error?.name ?? String(error)
        }));
        throw new Error('Seed request ref signing key is not configured');
      });
  }
  return cachedKey;
}

/** Test hook: forget the cached key. */
export function resetSeedRequestRefKeyCache() {
  cachedKey = null;
}
