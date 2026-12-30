import { listSeedRequests } from './seed-request-admin.mjs';
import { getSeedPacketCounts } from './seed-handouts.mjs';
import { readiness } from './seed-mailing.mjs';
import {
  CognitoIdentityProviderClient,
  DescribeUserPoolCommand
} from '@aws-sdk/client-cognito-identity-provider';
import { createDbClient } from '../../scripts/db-client.mjs';

let cognitoClient;

function getCognitoClient() {
  if (!cognitoClient) {
    cognitoClient = new CognitoIdentityProviderClient({});
  }
  return cognitoClient;
}

export async function getUserCount() {
  const userPoolId = process.env.SHARED_USER_POOL_ID;
  if (!userPoolId) {
    return null;
  }

  try {
    const result = await getCognitoClient().send(new DescribeUserPoolCommand({
      UserPoolId: userPoolId
    }));
    return result.UserPool?.EstimatedNumberOfUsers ?? null;
  } catch (error) {
    console.warn(JSON.stringify({
      level: 'warn',
      message: 'Failed to read user pool user count',
      error: error instanceof Error ? error.message : String(error)
    }));
    return null;
  }
}

// Mirrors the GET /submissions?status=pending moderation-queue filter:
// a submission only counts as actionable when it has at least one
// submission_photos row in `ready` status. Without this, the dashboard
// inflates the backlog whenever photo processing lags or fails.
export async function countPendingOkraSubmissions() {
  const client = await createDbClient();
  await client.connect();
  try {
    const result = await client.query(
      `SELECT (
          SELECT COUNT(*)::int
            FROM submissions s
           WHERE s.status = 'pending_review'
             AND EXISTS (
               SELECT 1 FROM submission_photos sp
                WHERE sp.submission_id = s.id
                  AND sp.status = 'ready'
             )
        ) + (
          SELECT COUNT(*)::int
            FROM submission_edits se
           WHERE se.status = 'pending_review'
        ) AS count`
    );
    return result.rows[0]?.count ?? 0;
  } finally {
    await client.end();
  }
}

export async function getAdminStats() {
  const [userCount, open, pendingOkraCount, packets] = await Promise.all([
    getUserCount(),
    // Return null (not 0) on failure so the UI can show an unknown/errored
    // state. Reporting 0 here is indistinguishable from a real empty queue
    // and can hide requests that still need fulfillment.
    listSeedRequests('open', { mailSweep: true }).catch((error) => {
      console.warn(JSON.stringify({
        level: 'warn',
        message: 'Failed to count open seed requests',
        error: error instanceof Error ? error.message : String(error)
      }));
      return null;
    }),
    countPendingOkraSubmissions().catch((error) => {
      console.warn(JSON.stringify({
        level: 'warn',
        message: 'Failed to count pending okra submissions',
        error: error instanceof Error ? error.message : String(error)
      }));
      return null;
    }),
    getSeedPacketCounts().catch((error) => {
      console.warn(JSON.stringify({
        level: 'warn',
        message: 'Failed to read seed packet counts',
        error: error instanceof Error ? error.message : String(error)
      }));
      return null;
    })
  ]);

  return {
    userCount, openSeedRequestCount: open?.length ?? null, pendingOkraCount,
    // All time: done requests plus hand-outs, and the hand-out part on its own.
    seedPacketsDistributed: packets?.distributed ?? null,
    seedPacketsHandedOut: packets?.handedOut ?? null,
    seedMailTiers: open ? readiness(open).tiers : null,
  };
}
