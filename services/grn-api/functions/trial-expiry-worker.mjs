import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

export async function handler(event = {}) {
  const correlationId = event.id ?? event["correlation-id"] ?? undefined;
  const client = new pg.Client({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    const result = await expireExpiredTrials(client, { now: event.time, correlationId });
    console.log(JSON.stringify({
      level: "info",
      message: "trial expiry run complete",
      correlationId,
      downgradedCount: result.downgradedCount,
      asOf: result.asOf,
    }));
    return result;
  } finally {
    await client.end();
  }
}
