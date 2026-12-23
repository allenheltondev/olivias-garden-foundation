// Downgrades expired Pro trials. The UPDATE rechecks eligibility itself and the
// event insert runs in the same statement, so each grower is downgraded and
// evented at most once, even under replay or concurrent runs.
const EXPIRE_SQL = `
  with expired as (
    update users
       set tier = 'free',
           subscription_status = 'none',
           pro_expires_at = null,
           updated_at = now()
     where id in (
             select id from users
              where tier = 'pro'
                and subscription_status = 'trialing'
                and pro_expires_at is not null
                and pro_expires_at <= $1::timestamptz
                and deleted_at is null
              for update skip locked
           )
       and tier = 'pro'
       and subscription_status = 'trialing'
       and pro_expires_at is not null
       and pro_expires_at <= $1::timestamptz
       and deleted_at is null
    returning id, pro_expires_at
  ),
  evented as (
    insert into pro_analytics_events (user_id, event_name, event_source, metadata, occurred_at)
    select id, 'subscription.trial_expired', 'trial_expiry_job',
           jsonb_build_object('correlationId', $2::text, 'proExpiredAt', pro_expires_at, 'asOf', $1::text),
           $1::timestamptz
      from expired
    returning user_id
  )
  select user_id from evented`;

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const date = now === undefined || now === null ? new Date() : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("Invalid 'now' value");
  }
  const asOf = date.toISOString();
  const result = await client.query(EXPIRE_SQL, [asOf, correlationId ?? null]);
  const ids = (result?.rows ?? []).map((r) => r.user_id);
  return { downgradedCount: ids.length, downgradedUserIds: ids, asOf };
}
