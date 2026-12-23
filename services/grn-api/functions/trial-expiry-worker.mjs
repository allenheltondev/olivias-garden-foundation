import pg from "pg";
import { expireExpiredTrials } from "./trial-expiry.mjs";

export async function handler(event = {}) {
  const correlationId = event.id ?? event.detail?.correlationId ?? undefined;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  try {
    return await expireExpiredTrials(client, { now: event.time, correlationId });
  } finally {
    await client.end();
  }
}
