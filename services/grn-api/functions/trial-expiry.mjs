// The downgrade and its event are one statement, so neither is ever saved
// without the other. If a Stripe conversion or another run changes a grower
// first, Postgres rechecks the update's where clause against the changed row and
// skips a grower who no longer qualifies.
//
// The downgrade clears pro_expires_at, so the event keeps when the trial ended.
// The subquery can still read it because it sees the table as it was before this
// statement.
const EXPIRE_TRIALS_SQL = `
  with downgraded as (
    update users
       set tier = 'free',
           subscription_status = 'none',
           pro_expires_at = null,
           updated_at = now()
     where tier = 'pro'
       and subscription_status = 'trialing'
       and pro_expires_at <= $1
       and deleted_at is null
    returning id,
              (select previous.pro_expires_at
                 from users previous
                where previous.id = users.id) as trial_ended_at
  )
  insert into pro_analytics_events (user_id, event_name, event_source, metadata)
  select id,
         'subscription.trial_expired',
         'trial_expiry_job',
         $2::jsonb || jsonb_build_object('proExpiresAt', trial_ended_at)
    from downgraded
  returning user_id`;

/**
 * Move every grower whose Pro trial ended at or before `now` to the free tier
 * and record one event for each. Safe to repeat and to run concurrently.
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
