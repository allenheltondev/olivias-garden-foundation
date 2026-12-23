// Downgrades growers whose Pro trial has expired.
//
// A single statement performs the conditional UPDATE and inserts one
// append-only event per row it actually changed, so the downgrade and its event
// commit together. The UPDATE re-evaluates eligibility under the row lock, so
// concurrent or replayed runs (and growers who converted to paid in the
// meantime) are skipped.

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
    select d.id, 'subscription.trial_expired', 'trial_expiry_job',
           jsonb_build_object('correlationId', $2::text, 'trialExpiredAt', d.pro_expires_at, 'asOf', $1::text),
           $1::timestamptz
      from downgraded d
    returning user_id
  )
  select id from downgraded order by id`;

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOfDate = now === undefined || now === null ? new Date() : new Date(now);
  if (Number.isNaN(asOfDate.getTime())) {
    throw new TypeError("expireExpiredTrials: invalid 'now'");
  }
  const asOf = asOfDate.toISOString();

  const { rows } = await client.query(EXPIRE_SQL, [asOf, correlationId ?? null]);
  const downgradedUserIds = (rows ?? []).map((r) => r.id);

  console.log(JSON.stringify({
    message: "Trial expiry run complete",
    downgradedCount: downgradedUserIds.length,
    asOf,
    correlationId: correlationId ?? null,
  }));

  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
