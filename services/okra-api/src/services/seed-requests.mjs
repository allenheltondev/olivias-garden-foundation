import { randomUUID } from 'node:crypto';
import { MAP_DISCLOSURE_VERSION } from './seed-shipment-pins.mjs';
import { normalizeAddress, normalizeName } from './normalize-text.mjs';
import { submissionSourceSchema } from './submission-context.mjs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';

const eventBridge = new EventBridgeClient({});

export const SUPPORTED_COUNTRIES = ['US', 'CA'];

export const HEARD_ABOUT_US_OPTIONS = [
  'search',
  'social_media',
  'friend_or_family',
  'news_or_blog',
  'event',
  'school_or_community_group',
  'other'
];

export const seedRequestSchema = {
  type: 'object',
  required: ['name', 'email', 'fulfillmentMethod'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    email: { type: 'string', minLength: 3, maxLength: 320, pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
    fulfillmentMethod: { type: 'string', enum: ['mail', 'in_person'] },
    shippingAddress: {
      type: 'object',
      properties: {
        line1: { type: 'string', maxLength: 200 },
        line2: { type: 'string', maxLength: 200 },
        city: { type: 'string', maxLength: 120 },
        region: { type: 'string', maxLength: 120 },
        postalCode: { type: 'string', maxLength: 20 },
        country: { type: 'string', enum: SUPPORTED_COUNTRIES }
      },
      additionalProperties: false
    },
    visitDetails: {
      type: 'object',
      properties: {
        approximateDate: { type: 'string', maxLength: 120 },
        notes: { type: 'string', maxLength: 1000 }
      },
      additionalProperties: false
    },
    message: { type: 'string', maxLength: 2000 },
    heardAboutUs: { type: 'string', enum: HEARD_ABOUT_US_OPTIONS },
    // Explicit opt-in to showing the requester's first name on their public
    // "seeds sent" map pin. Without it the pin is anonymous (city and month
    // only). Absent means no, so earlier requests never show a name.
    showOnMap: { type: 'boolean' },
    // Where the visitor came from, as the browser saw it (submission-context.mjs).
    // Optional: older clients and direct API callers send none.
    source: submissionSourceSchema
  },
  additionalProperties: false
};

let cachedClient = null;
const SEED_REQUEST_COUNTER_KEY = 'stats#seed-requests';

function getDocClient() {
  if (!cachedClient) {
    cachedClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true }
    });
  }
  return cachedClient;
}

function getTableName() {
  const tableName = process.env.SEED_REQUESTS_TABLE_NAME;
  if (!tableName) {
    throw new Error('SEED_REQUESTS_TABLE_NAME is not configured');
  }
  return tableName;
}

export async function enforceSeedRequestRateLimit(sourceIp) {
  const ip = sourceIp || 'unknown';
  const windowSeconds = Number(process.env.SEED_REQUEST_RATE_LIMIT_WINDOW_SECONDS ?? 3600);
  const maxRequests = Number(process.env.SEED_REQUEST_RATE_LIMIT_MAX ?? 5);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAt = nowSeconds + windowSeconds;

  const tableName = getTableName();
  const key = { requestId: `ratelimit#${ip}` };
  const client = getDocClient();

  let count;
  try {
    // Attempt 1: start a fresh window (record absent, or the existing window has expired).
    // DynamoDB TTL deletion is asynchronous, so we can't rely on it to clear stale rows.
    const result = await client.send(new UpdateCommand({
      TableName: tableName,
      Key: key,
      UpdateExpression: 'SET #count = :one, #exp = :exp',
      ConditionExpression: 'attribute_not_exists(#count) OR #exp <= :now',
      ExpressionAttributeNames: { '#count': 'count', '#exp': 'expiresAt' },
      ExpressionAttributeValues: { ':one': 1, ':exp': expiresAt, ':now': nowSeconds },
      ReturnValues: 'ALL_NEW'
    }));
    count = Number(result.Attributes?.count ?? 0);
  } catch (error) {
    if (error?.name !== 'ConditionalCheckFailedException') {
      throw error;
    }
    // Attempt 2: window is live — increment without touching expiresAt.
    const result = await client.send(new UpdateCommand({
      TableName: tableName,
      Key: key,
      UpdateExpression: 'ADD #count :one',
      ConditionExpression: 'attribute_exists(#exp) AND #exp > :now',
      ExpressionAttributeNames: { '#count': 'count', '#exp': 'expiresAt' },
      ExpressionAttributeValues: { ':one': 1, ':now': nowSeconds },
      ReturnValues: 'ALL_NEW'
    }));
    count = Number(result.Attributes?.count ?? 0);
  }

  if (count > maxRequests) {
    const error = new Error('Too many seed requests from this IP. Please wait and try again later.');
    error.code = 'SEED_REQUEST_RATE_LIMITED';
    error.retryAfterSeconds = windowSeconds;
    throw error;
  }
}

function validateFulfillment(payload) {
  if (payload.fulfillmentMethod === 'mail') {
    const address = payload.shippingAddress;
    if (!address) {
      return 'shippingAddress is required when fulfillmentMethod is "mail"';
    }
    const requiredFields = ['line1', 'city', 'region', 'postalCode', 'country'];
    for (const field of requiredFields) {
      const value = address[field];
      if (typeof value !== 'string' || value.trim().length === 0) {
        return `shippingAddress.${field} is required`;
      }
    }
    if (!SUPPORTED_COUNTRIES.includes(address.country)) {
      return 'shippingAddress.country must be US or CA — we can only mail within those countries today';
    }
  }
  return null;
}

export function validateSeedRequest(payload) {
  return validateFulfillment(payload);
}

/**
 * Whether a new request joins the waitlist (#455): only while an admin has
 * turned it on, and only for mailed requests, since the waitlist manages
 * mailing costs and in-person exchanges cost nothing to mail. The budget
 * never turns it on by itself, and there is no daily cap.
 */
export function joinsWaitlist(payload, settings) {
  return settings?.waitlistEnabled === true && payload.fulfillmentMethod === 'mail';
}

/**
 * @param {object} payload validated request body
 * @param {object|null} contributor signed-in user, if any
 * @param {object|undefined} submissionContext from buildSubmissionContext: where the request came from
 * @param {{ donationRef?: string, waitlistSettingsVersion?: number }} [options]
 *   donationRef: signed ref for an optional pay-it-forward gift (donation-ref.mjs).
 *   waitlistSettingsVersion: set when the waitlist is on (#455); the request
 *   then starts `waitlisted` instead of open, recording the settings version
 *   that put it there. Without it the request is stored exactly as before.
 */
export async function createSeedRequest(payload, contributor, submissionContext, { donationRef, waitlistSettingsVersion } = {}) {
  const now = new Date();
  const requestId = randomUUID();
  const createdAt = now.toISOString();
  const item = {
    requestId,
    createdAt,
    ...(donationRef ? { donationRef } : {}),
    name: normalizeName(payload.name),
    email: payload.email.trim().toLowerCase(),
    fulfillmentMethod: payload.fulfillmentMethod,
    shippingAddress: normalizeAddress(payload.shippingAddress),
    visitDetails: payload.visitDetails,
    message: payload.message?.trim() || undefined,
    heardAboutUs: payload.heardAboutUs || undefined,
    showOnMap: payload.fulfillmentMethod === 'mail' && payload.showOnMap === true,
    ...(payload.fulfillmentMethod === 'mail' && payload.showOnMap === true
      ? { showOnMapConsentedAt: createdAt }
      : {}),
    // Which map notice this request was made under (see pinVisibility).
    ...(payload.fulfillmentMethod === 'mail' ? { mapDisclosure: MAP_DISCLOSURE_VERSION } : {}),
    statusVersion: 0,
    ...(waitlistSettingsVersion !== undefined
      ? { requestStatus: 'waitlisted', waitlistedAt: createdAt, waitlistSettingsVersion }
      : {}),
    ...(contributor?.sub ? { contributorCognitoSub: contributor.sub } : {}),
    ...(submissionContext ? { submissionContext } : {}),
    expiresAt: Math.floor(now.getTime() / 1000) + 60 * 60 * 24 * 365 * 5
  };

  await getDocClient().send(new TransactWriteCommand({
    TransactItems: [
      {
        Put: {
          TableName: getTableName(),
          Item: item,
          ConditionExpression: 'attribute_not_exists(requestId)'
        }
      },
      {
        Update: {
          TableName: getTableName(),
          Key: { requestId: SEED_REQUEST_COUNTER_KEY },
          UpdateExpression: 'ADD #count :one SET #entityType = if_not_exists(#entityType, :entityType), #updatedAt = :updatedAt',
          ExpressionAttributeNames: {
            '#count': 'count',
            '#entityType': 'entityType',
            '#updatedAt': 'updatedAt'
          },
          ExpressionAttributeValues: {
            ':one': 1,
            ':entityType': 'seed_request_stats',
            ':updatedAt': createdAt
          }
        }
      }
    ]
  }));

  return item;
}

export async function publishSeedRequestCreatedEvent(request, correlationId) {
  try {
    const result = await eventBridge.send(new PutEventsCommand({
      Entries: [
        {
          Source: 'okra.seed-requests',
          DetailType: 'seed-request.created',
          Detail: JSON.stringify({
            requestId: request.requestId,
            createdAt: request.createdAt,
            name: request.name,
            email: request.email,
            fulfillmentMethod: request.fulfillmentMethod,
            shippingAddress: request.shippingAddress ?? null,
            visitDetails: request.visitDetails ?? null,
            message: request.message ?? null,
            heardAboutUs: request.heardAboutUs ?? null,
            correlationId
          })
        }
      ]
    }));

    if ((result?.FailedEntryCount ?? 0) > 0) {
      console.error(JSON.stringify({
        level: 'error',
        correlationId,
        requestId: request?.requestId ?? null,
        message: 'Seed request EventBridge publish reported failed entries',
        failedEntryCount: result.FailedEntryCount
      }));
    }
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      correlationId,
      requestId: request?.requestId ?? null,
      message: 'Failed to publish seed request created event',
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}
