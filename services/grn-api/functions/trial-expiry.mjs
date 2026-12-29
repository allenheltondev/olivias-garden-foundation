// One statement does both writes. The UPDATE carries the whole eligibility
// rule, so if another transaction holds the row, Postgres re-checks the rule
// against what that transaction committed: a grower who just converted to paid,
// or whom an overlapping run already downgraded, no longer matches. Events are
// inserted from the rows the UPDATE returned, so a downgrade and its event
// commit together or not at all.
//
// `previous` is the row as it was before the update. The downgrade clears
// pro_expires_at, so the event is where the trial's end date survives.
const EXPIRE_TRIALS_SQL = `
  with downgraded as (
    update users
       set tier = 'free',
           subscription_status = 'none',
           pro_expires_at = null,
           updated_at = now()
      from users previous
     where previous.id = users.id
       and users.tier = 'pro'
       and users.subscription_status = 'trialing'
       and users.pro_expires_at <= $1::timestamptz
       and users.deleted_at is null
    returning users.id, previous.pro_expires_at
  )
  insert into pro_analytics_events (user_id, event_name, event_source, metadata)
  select id,
         'subscription.trial_expired',
         'trial_expiry_job',
         jsonb_build_object(
           'correlationId', $2::text,
           'asOf', $1::timestamptz,
           'proExpiresAt', pro_expires_at
         )
    from downgraded
  returning user_id`;

/**
 * Downgrade every grower whose Pro trial ended at or before `now` and who has
 * not converted to paid. Safe to replay and to run concurrently.
 */
export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOf = new Date(now ?? Date.now()).toISOString();

  const { rows } = await client.query(EXPIRE_TRIALS_SQL, [asOf, correlationId ?? null]);
  const downgradedUserIds = rows.map((row) => row.user_id);

  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
