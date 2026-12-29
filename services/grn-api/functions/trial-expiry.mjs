// One statement, so each downgrade and its event commit or fail together.
//
// The UPDATE's own WHERE decides who is eligible, and Postgres re-evaluates it
// after waiting for a locked row. A grower who converts to paid mid-run, or whom
// an overlapping run already downgraded, no longer matches and gets no event.
//
// The self-join reads the trial's end date for the event, because the UPDATE
// clears it.
const EXPIRE_TRIALS_SQL = `
  WITH downgraded AS (
    UPDATE users
       SET tier = 'free',
           subscription_status = 'none',
           pro_expires_at = NULL,
           updated_at = now()
      FROM users AS before
     WHERE before.id = users.id
       AND users.tier = 'pro'
       AND users.subscription_status = 'trialing'
       AND users.pro_expires_at <= $1::timestamptz
       AND users.deleted_at IS NULL
    RETURNING users.id, before.pro_expires_at
  )
  INSERT INTO pro_analytics_events (user_id, event_name, event_source, metadata)
  SELECT id, 'subscription.trial_expired', 'trial_expiry_job',
         $2::jsonb || jsonb_build_object('proExpiresAt', pro_expires_at)
    FROM downgraded
  RETURNING user_id`;

/**
 * Downgrade every grower whose Pro trial ended at or before `now` (a Date or ISO
 * string, by default the current time). Safe to replay and to run concurrently.
 */
export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOf = new Date(now ?? Date.now()).toISOString();

  const { rows } = await client.query(EXPIRE_TRIALS_SQL, [
    asOf,
    JSON.stringify({ correlationId, asOf }),
  ]);

  const downgradedUserIds = rows.map((row) => row.user_id);
  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
