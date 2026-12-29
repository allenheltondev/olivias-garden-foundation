import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { handler } from "../trial-expiry-worker.mjs";

const SCHEDULED_EVENT = {
  id: "53dc4d37-cffa-4f76-80c9-8b7d4a4d2eaa",
  "detail-type": "Scheduled Event",
  source: "aws.events",
  time: "2026-06-15T12:00:00Z",
  detail: {},
};

/** Replace the pg client's network calls and capture the worker's log lines. */
function stubWorker(t, { connect = async () => {}, query }) {
  const lines = [];
  for (const level of ["log", "error"]) {
    t.mock.method(console, level, (line) => lines.push(JSON.parse(line)));
  }
  t.mock.method(pg.Client.prototype, "connect", connect);
  return {
    lines,
    query: t.mock.method(pg.Client.prototype, "query", query).mock,
    end: t.mock.method(pg.Client.prototype, "end", async () => {}).mock,
  };
}

test("handler expires trials as of the scheduled time and closes the connection", async (t) => {
  const { lines, query, end } = stubWorker(t, {
    query: async () => ({ rows: [{ user_id: "u1" }], rowCount: 1 }),
  });

  const result = await handler(SCHEDULED_EVENT);

  assert.deepEqual(result, {
    downgradedCount: 1,
    downgradedUserIds: ["u1"],
    asOf: "2026-06-15T12:00:00.000Z",
  });
  assert.equal(query.callCount(), 1);
  assert.deepEqual(query.calls[0].arguments[1], ["2026-06-15T12:00:00.000Z", SCHEDULED_EVENT.id]);
  assert.equal(end.callCount(), 1);
  assert.deepEqual(lines, [
    {
      level: "INFO",
      message: "Completed trial expiry run",
      correlationId: SCHEDULED_EVENT.id,
      asOf: "2026-06-15T12:00:00.000Z",
      downgradedCount: 1,
    },
  ]);
});

test("handler uses the current time and its own correlation id when invoked by hand", async (t) => {
  const { lines, query } = stubWorker(t, { query: async () => ({ rows: [], rowCount: 0 }) });

  const result = await handler();

  assert.equal(result.downgradedCount, 0);
  assert.ok(Math.abs(Date.now() - Date.parse(result.asOf)) < 60_000);
  const [, correlationId] = query.calls[0].arguments[1];
  assert.match(correlationId, /^[0-9a-f-]{36}$/);
  assert.equal(lines[0].correlationId, correlationId);
});

for (const failing of ["connect", "query"]) {
  test(`handler fails the invocation when ${failing} fails, and still closes the connection`, async (t) => {
    const { lines, end } = stubWorker(t, {
      query: async () => ({ rows: [], rowCount: 0 }),
      [failing]: async () => {
        throw new Error("database unavailable");
      },
    });

    await assert.rejects(handler(SCHEDULED_EVENT), /database unavailable/);

    assert.equal(end.callCount(), 1);
    assert.deepEqual(lines, [
      {
        level: "ERROR",
        message: "Trial expiry run failed",
        correlationId: SCHEDULED_EVENT.id,
        error: "database unavailable",
      },
    ]);
  });
}
