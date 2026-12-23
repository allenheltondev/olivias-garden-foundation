const { DATABASE_URL } = process.env;

// Single statement: the conditional UPDATE and the event INSERT commit together.
// The WHERE clause is re-evaluated against the committed row, so a concurrent run
// or a grower who converted to paid (status no longer 'trialing') is skipped, and
// only rows actually downgraded produce an event.
export const DOWNGRADE_EXPIRED_TRIALS_SQL = `
  with downgraded as (
    update users
       set tier = 'free',
           subscription_status = 'none',
           updated_at = now()
     where subscription_status = 'trialing'
       and tier = 'pro'
       and pro_expires_at is not null
       and pro_expires_at <= $1
       and deleted_at is null
    returning id, pro_expires_at
  )
  insert into pro_analytics_events (user_id, event_name, event_source, metadata, occurred_at)
  select id,
         'pro.trial_expired',
         'trial-expiry-job',
         jsonb_build_object('proExpiresAt', pro_expires_at, 'correlationId', $2::text),
         $1
    from downgraded
  returning user_id`;

export async function downgradeExpiredTrials(client, now, correlationId) {
  const result = await client.query(DOWNGRADE_EXPIRED_TRIALS_SQL, [now, correlationId]);
  return result.rows.map((row) => row.user_id);
}

export async function handler(event = {}) {
  const correlationId = event.id ?? event.correlationId ?? "unknown-correlation-id";
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  try {
    const userIds = await downgradeExpiredTrials(client, new Date(), correlationId);
    console.log(
      JSON.stringify({
        level: "INFO",
        message: "Completed trial expiry run",
        correlationId,
        downgradedCount: userIds.length,
      })
    );
    return { downgradedCount: userIds.length };
  } finally {
    await client.end();
  }
}
