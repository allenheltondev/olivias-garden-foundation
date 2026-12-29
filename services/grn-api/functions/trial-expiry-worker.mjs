import { randomUUID } from "node:crypto";
import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

export async function handler(event = {}) {
  // A retry gets the same event, so it keeps the first attempt's correlation ID
  // and cutoff.
  const correlationId = event.id ?? randomUUID();
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    const result = await expireExpiredTrials(client, { now: event.time, correlationId });
    console.log(
      JSON.stringify({
        level: "INFO",
        message: "Processed expired Pro trials",
        correlationId,
        asOf: result.asOf,
        downgradedCount: result.downgradedCount,
      })
    );
    return result;
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "ERROR",
        message: "Failed to process expired Pro trials",
        correlationId,
        error: error.message,
      })
    );
    throw error;
  } finally {
    await client.end();
  }
}
