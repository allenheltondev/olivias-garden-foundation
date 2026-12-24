// Trial-expiry job: downgrades growers whose Pro trial (subscription_status
// = 'trialing') has passed pro_expires_at without converting to a paid
// subscription.
//
// Replay and concurrency safety come from the conditional UPDATE below, not
// from the earlier selection: the UPDATE re-checks the full eligibility
// predicate against each row's current state, so a grower who converted to
// paid (subscription_status = 'active') after the selection — or a concurrent
// run that already downgraded the same grower — no longer matches and is left
// untouched. Analytics events are inserted only for the rows the UPDATE
// actually returned, so each grower is downgraded and evented at most once,
// and event rows are never updated or deleted by this job.

function toAsOfDate(now) {
  if (now === undefined || now === null) return new Date();
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid "now" value: ${now}`);
  }
  return date;
}

export async function expireExpiredTrials(client, { now, correlationId } = {}) {
  const asOfDate = toAsOfDate(now);
  const asOf = asOfDate.toISOString();

  // Earlier selection: scopes this run to the trials expired as of `now`.
  // The write below re-checks eligibility itself; this list never authorizes
  // a downgrade on its own.
  const candidates = await client.query(
    `SELECT id
       FROM users
      WHERE tier = 'pro'
        AND subscription_status = 'trialing'
        AND pro_expires_at IS NOT NULL
        AND pro_expires_at <= $1::timestamptz
        AND deleted_at IS NULL`,
    [asOfDate]
  );
  const candidateIds = (candidates.rows ?? []).map((row) => String(row.id));
  if (candidateIds.length === 0) {
    return { downgradedCount: 0, downgradedUserIds: [], asOf };
  }

  // Conditional write: the eligibility predicate is re-checked here against
  // each row's current state. Under concurrency the row lock makes a second
  // run re-evaluate this same predicate after the first commits, so each
  // grower is downgraded at most once.
  const updated = await client.query(
    `UPDATE users
        SET tier = 'free',
            subscription_status = 'none',
            pro_expires_at = NULL,
            updated_at = now()
      WHERE id = ANY($1::uuid[])
        AND tier = 'pro'
        AND subscription_status = 'trialing'
        AND pro_expires_at IS NOT NULL
        AND pro_expires_at <= $2::timestamptz
        AND deleted_at IS NULL
      RETURNING id`,
    [candidateIds, asOfDate]
  );
  const downgradedUserIds = (updated.rows ?? []).map((row) => String(row.id));
  if (downgradedUserIds.length === 0) {
    return { downgradedCount: 0, downgradedUserIds: [], asOf };
  }

  // Append-only event, exactly one per grower actually downgraded above.
  const metadata = correlationId ? JSON.stringify({ correlationId }) : null;
  await client.query(
    `INSERT INTO pro_analytics_events (user_id, event_name, event_source, metadata, occurred_at)
     SELECT t.id, 'subscription.trial_expired', 'trial_expiry_job', $2::jsonb, $1::timestamptz
       FROM unnest($3::uuid[]) AS t(id)`,
    [asOfDate, metadata, downgradedUserIds]
  );

  return { downgradedCount: downgradedUserIds.length, downgradedUserIds, asOf };
}
