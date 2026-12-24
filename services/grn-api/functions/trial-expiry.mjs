// Trial-expiry job (issue #507): downgrades growers whose Pro trial
// (subscription_status = 'trialing') has passed pro_expires_at without an
// active paid subscription.
//
// Idempotency and replay safety come from the conditional UPDATE: eligibility
// is rechecked in the UPDATE's own WHERE clause against the current row, so a
// grower who converted to paid (subscription_status = 'active') after the
// candidate selection — or who was already downgraded by a concurrent or
// replayed run — is left untouched, and no analytics event is written for a
// grower who was not actually downgraded.

const SELECT_DUE_TRIALS_SQL = `
  select id
    from users
   where tier = 'pro'
     and subscription_status = 'trialing'
     and pro_expires_at is not null
     and pro_expires_at <= $1
     and deleted_at is null
`;

const DOWNGRADE_TRIAL_SQL = `
  update users
     set tier = 'free',
         subscription_status = 'none',
         pro_expires_at = null,
         updated_at = now()
   where id = $1
     and tier = 'pro'
     and subscription_status = 'trialing'
     and pro_expires_at is not null
     and pro_expires_at <= $2
     and deleted_at is null
  returning id
`;

const RECORD_TRIAL_EXPIRED_SQL = `
  insert into pro_analytics_events (user_id, event_name, event_source, metadata)
  values ($1, 'subscription.trial_expired', 'trial_expiry_job', $2::jsonb)
`;

function resolveAsOf(now) {
  if (now === undefined || now === null) return new Date().toISOString();
  const asOf = now instanceof Date ? now : new Date(now);
  return asOf.toISOString();
}

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOf = resolveAsOf(now);

  const { rows } = await client.query(SELECT_DUE_TRIALS_SQL, [asOf]);

  const downgradedUserIds = [];
  for (const row of rows) {
    const userId = row.id;

    // Conditional write: the WHERE clause rechecks eligibility against the
    // current row, so growers who converted to paid or were already
    // downgraded by another run since the selection above are skipped.
    const updated = await client.query(DOWNGRADE_TRIAL_SQL, [userId, asOf]);
    const downgraded = (updated.rowCount ?? updated.rows?.length ?? 0) > 0;
    if (!downgraded) continue;

    await client.query(RECORD_TRIAL_EXPIRED_SQL, [
      userId,
      JSON.stringify({ correlationId: correlationId ?? null, asOf }),
    ]);
    downgradedUserIds.push(userId);
  }

  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
