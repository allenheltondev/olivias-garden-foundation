import pg from "pg";

import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

// Invoked by the SAM `Type: Schedule` event on TrialExpiryWorkerFunction.
// Scheduled deliveries carry `id` and `time`; `time` becomes the job's `now`
// so the sweep is evaluated as of the scheduled instant.
export async function handler(event = {}) {
  const correlationId = event.correlationId ?? event.id ?? "unknown";

  console.log(
    JSON.stringify({
      message: "Trial expiry run started",
      correlationId,
      time: event.time ?? null,
    })
  );

  const client = new pg.Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    const result = await expireExpiredTrials(client, {
      now: event.time,
      correlationId,
    });
    console.log(
      JSON.stringify({
        message: "Trial expiry run completed",
        correlationId,
        asOf: result.asOf,
        downgradedCount: result.downgradedCount,
        downgradedUserIds: result.downgradedUserIds,
      })
    );
    return { statusCode: 200, body: JSON.stringify(result) };
  } finally {
    await client.end();
  }
}
