import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

const { DATABASE_URL } = process.env;

export async function handler(event = {}) {
  const client = new pg.Client({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    return await expireExpiredTrials(client, {
      now: event.time ?? undefined,
      correlationId: event.id ?? undefined,
    });
  } finally {
    await client.end();
  }
}
