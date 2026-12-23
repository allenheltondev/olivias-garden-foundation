// Trial-expiry sweep for Pro trials. `pro_expires_at` is written when a trial
// starts; this job is the only reader that acts on it.
//
// The whole downgrade runs as ONE statement: a conditional UPDATE whose WHERE
// clause re-checks eligibility at write time, plus an INSERT into the
// append-only pro_analytics_events stream driven by that UPDATE's RETURNING
// output. One statement means the downgrade and its event commit or fail
// together, and no event can be recorded for a grower who was not actually
// downgraded. Under PostgreSQL's default READ COMMITTED isolation, a
// concurrent run that blocks on the same row lock re-evaluates the WHERE
// clause against the newly committed row version, so replayed or concurrent
// runs downgrade and event each grower at most once — and a grower whose
// subscription_status moved to 'active' (converted to paid) before the write
// no longer matches and is left untouched.

const TRIAL_EXPIRY_STATEMENT = `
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
  returning id
)
insert into pro_analytics_events (user_id, event_name, event_source, metadata, occurred_at)
select id, 'subscription.trial_expired', 'trial_expiry_job', $2::jsonb, $1::timestamptz
  from downgraded
returning user_id
`;

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOfDate = now === undefined || now === null ? new Date() : new Date(now);
  const asOf = asOfDate.toISOString();
  const metadata = correlationId ? JSON.stringify({ correlationId }) : null;

  // Client/DB errors propagate: a failed run must reject, never report success.
  const { rows } = await client.query(TRIAL_EXPIRY_STATEMENT, [asOf, metadata]);
  const downgradedUserIds = rows.map((row) => row.user_id);

  return {
    downgradedCount: downgradedUserIds.length,
    downgradedUserIds,
    asOf,
  };
}
