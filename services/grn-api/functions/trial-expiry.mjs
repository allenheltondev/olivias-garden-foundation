const TRIAL_EXPIRED_EVENT = "subscription.trial_expired";
const TRIAL_EXPIRY_SOURCE = "trial_expiry_job";

function toDate(value) {
  if (value === undefined || value === null) return new Date();
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid now value: ${value}`);
  }
  return d;
}

/**
 * Downgrade growers whose Pro trial has expired.
 *
 * A single statement does the work so the downgrade and its analytics event
 * are atomic: the UPDATE re-checks every eligibility condition in its own
 * WHERE clause (a grower who converted to an active paid subscription before
 * the write is untouched), and the INSERT only sees the rows the UPDATE
 * actually returned.
 *
 * Idempotent and replay-safe: once a grower is downgraded their tier is
 * 'free' and subscription_status is 'none', so a second or concurrent run
 * matches zero rows for them and inserts no second event. PostgreSQL
 * row-level locking makes concurrent runs serialize on each row, and the
 * re-checked WHERE clause means the loser of the race updates nothing.
 *
 * Event rows are append-only here: this job only ever inserts into
 * pro_analytics_events, never updates or deletes.
 *
 * @param {{query: (sql: string, params?: any[]) => Promise<{rows: any[], rowCount: number}>}} client
 * @param {{now?: Date|string, correlationId?: string}} [options]
 * @returns {Promise<{downgradedCount: number, downgradedUserIds: string[], asOf: string}>}
 */
export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOfDate = toDate(now);
  const asOf = asOfDate.toISOString();

  const metadata = JSON.stringify({
    correlationId: correlationId ?? null,
    asOf,
  });

  const { rows } = await client.query(
    `with expired as (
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
     insert into pro_analytics_events (user_id, event_name, event_source, metadata)
     select id, $2, $3, $4::jsonb
       from expired
     returning user_id`,
    [asOf, TRIAL_EXPIRED_EVENT, TRIAL_EXPIRY_SOURCE, metadata]
  );

  const downgradedUserIds = rows.map((row) => row.user_id);
  return {
    downgradedCount: downgradedUserIds.length,
    downgradedUserIds,
    asOf,
  };
}
