import pg from "pg";

import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

// Scheduled wrapper around the trial-expiry job. SAM Schedule events carry
// the scheduled time in `time`; when present it is used as the job's `now` so
// a replayed invocation evaluates eligibility as of the original schedule
// time rather than the retry time.
export async function handler(event = {}) {
  const correlationId = event.id ?? "unknown";

  const options = { correlationId };
  if (event.time) options.now = event.time;

  console.log(
    JSON.stringify({
      level: "INFO",
      message: "Starting trial expiry run",
      correlationId,
      now: options.now ?? null,
    })
  );

  const client = new pg.Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    const result = await expireExpiredTrials(client, options);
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
    return result;
  } finally {
    await client.end();
  }
}
