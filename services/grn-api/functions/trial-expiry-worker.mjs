import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

/**
 * Scheduled trial-expiry job.
 *
 * Invoked on a SAM Schedule event; the schedule rule's timestamp arrives as
 * `event.time`, which we pass through as `now` so the run is deterministic
 * for a given invocation and replays of the same event are no-ops.
 */
export async function handler(event = {}) {
  const correlationId = event.correlationId ?? event.id ?? "unknown";
  const now = event.time;

  console.log(
    JSON.stringify({
      level: "INFO",
      message: "Starting trial expiry run",
      correlationId,
      now: now ?? null,
    })
  );

  const client = new pg.Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    const result = await expireExpiredTrials(client, { now, correlationId });
    console.log(
      JSON.stringify({
        level: "INFO",
        message: "Trial expiry run completed",
        correlationId,
        downgradedCount: result.downgradedCount,
        downgradedUserIds: result.downgradedUserIds,
        asOf: result.asOf,
      })
    );
    return { statusCode: 200, body: JSON.stringify(result) };
  } finally {
    await client.end();
  }
}
