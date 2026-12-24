import pg from "pg";

import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

export async function handler(event = {}) {
  // Scheduled EventBridge events carry `time` (the schedule trigger time);
  // using it as `now` keeps each run deterministic and safe to replay.
  const correlationId = event.correlationId ?? event.id ?? "unknown-correlation-id";

  console.log(
    JSON.stringify({
      level: "INFO",
      message: "Starting trial expiry run",
      correlationId,
      now: event.time ?? null,
    })
  );

  const client = new pg.Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    const result = await expireExpiredTrials(client, { now: event.time, correlationId });
    console.log(
      JSON.stringify({
        level: "INFO",
        message: "Completed trial expiry run",
        correlationId,
        downgradedCount: result.downgradedCount,
        asOf: result.asOf,
      })
    );
    return result;
  } finally {
    await client.end();
  }
}
