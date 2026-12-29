import { randomUUID } from "node:crypto";
import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

/**
 * Scheduled in template.yaml. Failures are rethrown so Lambda retries the same
 * event, which is safe because expireExpiredTrials can be replayed.
 */
export async function handler(event = {}) {
  const correlationId = event.id ?? randomUUID();
  const client = new pg.Client({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });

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
