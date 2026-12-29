import { randomUUID } from "node:crypto";
import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

/**
 * Scheduled in template.yaml. The event's own time is the cutoff, so a retried
 * or replayed delivery repeats the same run instead of a slightly later one.
 */
export async function handler(event = {}) {
  const correlationId = event.id ?? randomUUID();
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: true },
  });

  try {
    await client.connect();
    const result = await expireExpiredTrials(client, { now: event.time, correlationId });
    console.log(
      JSON.stringify({
        level: "INFO",
        message: "Completed trial expiry run",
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
        message: "Trial expiry run failed",
        correlationId,
        error: error.message,
      })
    );
    throw error;
  } finally {
    await client.end();
  }
}
