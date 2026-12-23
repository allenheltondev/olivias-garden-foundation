import pg from "pg";

const { DATABASE_URL } = process.env;

// `trialing` alone means "no paid subscription": the Stripe webhook records
// every paid one as `active` or `past_due`, and can leave the old trial date in
// pro_expires_at when a grower converts.
//
// One statement, so a downgrade and its event commit together or not at all.
// The conditions are on the row being updated: if an overlapping run or a
// conversion has it locked, Postgres waits and checks them again, so a grower
// who no longer matches is skipped. The self-join only reads pro_expires_at
// from before the update clears it.
const EXPIRE_TRIALS_SQL = `
  with downgraded as (
    update users
       set tier = 'free',
           subscription_status = 'none',
           pro_expires_at = null,
           updated_at = now()
      from users as trial
     where trial.id = users.id
       and users.tier = 'pro'
       and users.subscription_status = 'trialing'
       and users.pro_expires_at <= now()
       and users.deleted_at is null
    returning users.id, trial.pro_expires_at as trial_ended_at
  )
  insert into pro_analytics_events (user_id, event_name, event_source, metadata)
  select id, 'trial_expired', 'worker', jsonb_build_object(
           'fromTier', 'pro',
           'toTier', 'free',
           'trialEndedAt', trial_ended_at,
           'correlationId', $1::text
         )
    from downgraded
  returning user_id`;

/** Downgrades every expired trial and returns the ids of the growers it changed. */
export async function expireTrials(client, correlationId) {
  const { rows } = await client.query(EXPIRE_TRIALS_SQL, [correlationId]);
  return rows.map((row) => row.user_id);
}

// Scheduled hourly (template.yaml). A failed run changes nothing, and the next
// one picks up whatever is still expired.
export async function handler(event) {
  const correlationId = event?.id ?? crypto.randomUUID();
  const client = new pg.Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    const downgradedCount = (await expireTrials(client, correlationId)).length;
    console.log(
      JSON.stringify({
        level: "INFO",
        message: "Pro trial expiry completed",
        correlationId,
        downgradedCount,
      })
    );
    return { downgradedCount };
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "ERROR",
        message: "Pro trial expiry failed",
        correlationId,
        error: error.message,
      })
    );
    throw error;
  } finally {
    await client.end();
  }
}
