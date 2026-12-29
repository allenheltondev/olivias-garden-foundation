// Downgrades growers whose Pro trial has expired. The eligibility predicate lives in
// the UPDATE itself and the event insert reads from its RETURNING rows, so the whole
// run is one atomic statement: concurrent or repeated runs downgrade and record each
// grower at most once, and a grower who converted to paid is never touched.
const EXPIRE_SQL = `
  with downgraded as (
    update users
       set tier = 'free',
           subscription_status = 'none',
           pro_expires_at = null,
           updated_at = now()
     where tier = 'pro'
       and subscription_status = 'trialing'
       and pro_expires_at is not null
       and pro_expires_at <= $1::timestamptz
       and deleted_at is null
    returning id, pro_expires_at
  ), events as (
    insert into pro_analytics_events (user_id, event_name, event_source, metadata, occurred_at)
    select id, 'subscription.trial_expired', 'trial_expiry_job',
           jsonb_build_object('previousTier', 'pro', 'trialExpiredAt', pro_expires_at, 'correlationId', $2::text),
           $1::timestamptz
      from downgraded
    returning user_id
  )
  select user_id from events order by user_id`;

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const at = now === undefined || now === null ? new Date() : new Date(now);
  if (Number.isNaN(at.getTime())) {
    throw new TypeError("expireExpiredTrials: invalid 'now'");
  }
  const asOf = at.toISOString();
  const result = await client.query(EXPIRE_SQL, [asOf, correlationId ?? null]);
  const downgradedUserIds = (result.rows ?? []).map((r) => r.user_id);
  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
