// Downgrades Pro trials that have passed pro_expires_at.
// A single statement updates eligible users (eligibility is re-checked by the
// UPDATE itself, so converted or already-downgraded growers are untouched) and
// inserts one event per row actually downgraded. Replay/concurrency safe.

const EXPIRE_SQL = `
with downgraded as (
  update users
     set tier = 'free',
         subscription_status = 'none',
         pro_expires_at = null,
         updated_at = $1::timestamptz
   where tier = 'pro'
     and subscription_status = 'trialing'
     and pro_expires_at is not null
     and pro_expires_at <= $1::timestamptz
     and deleted_at is null
  returning id, pro_expires_at as previous_pro_expires_at
), events as (
  insert into pro_analytics_events (user_id, event_name, event_source, metadata, occurred_at)
  select id, 'subscription.trial_expired', 'trial_expiry_job',
         jsonb_build_object('previousPlan', 'pro', 'previousStatus', 'trialing',
                            'trialEndedAt', previous_pro_expires_at, 'correlationId', $2::text),
         $1::timestamptz
    from downgraded
  returning user_id
)
select id from downgraded order by id`;

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOfDate = now instanceof Date ? now : now ? new Date(now) : new Date();
  if (Number.isNaN(asOfDate.getTime())) {
    throw new TypeError("expireExpiredTrials: invalid 'now'");
  }
  const asOf = asOfDate.toISOString();

  const result = await client.query(EXPIRE_SQL, [asOf, correlationId ?? null]);
  const rows = result?.rows ?? [];
  const downgradedUserIds = rows.map((r) => r.id);

  console.log(JSON.stringify({
    message: "Trial expiry run complete",
    correlationId: correlationId ?? "unknown",
    downgradedCount: downgradedUserIds.length,
    asOf,
  }));

  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
