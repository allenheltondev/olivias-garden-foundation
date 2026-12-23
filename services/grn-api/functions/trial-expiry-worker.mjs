import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

export async function handler(event = {}) {
  const correlationId = event.id ?? `trial-expiry-${Date.now()}`;
  const client = new pg.Client({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    const result = await expireExpiredTrials(client, { now: event.time, correlationId });
    console.log(JSON.stringify({ level: "info", message: "trial expiry complete", correlationId, downgradedCount: result.downgradedCount, asOf: result.asOf }));
    return result;
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "trial expiry failed", correlationId, error: err.message }));
    throw err;
  } finally {
    await client.end();
  }
}
