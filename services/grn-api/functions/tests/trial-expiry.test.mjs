import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import pg from "pg";
import { handler } from "../trial-expiry-worker.mjs";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// The behavior under test lives in SQL, so run it in Postgres on the real schema.
const db = new PGlite({ extensions: { citext, pgcrypto } });

const YESTERDAY = "2026-07-14T12:00:00.000Z";
const NOW = "2026-07-15T12:00:00.000Z";
const TOMORROW = "2026-07-16T12:00:00.000Z";
const NO_OP = { downgradedCount: 0, downgradedUserIds: [], asOf: NOW };

before(() => db.exec(readFileSync(new URL("../../db/ddl.sql", import.meta.url), "utf8")));
beforeEach(() => db.exec("truncate users cascade"));
after(() => db.close());

/** Adds a grower whose trial ended yesterday, unless overridden. */
async function addGrower(overrides = {}) {
  const grower = {
    tier: "pro",
    subscription_status: "trialing",
    pro_expires_at: YESTERDAY,
    deleted_at: null,
    ...overrides,
  };
  const { rows } = await db.query(
    `insert into users (tier, subscription_status, pro_expires_at, deleted_at, updated_at)
     values ($1, $2, $3, $4, $5) returning id`,
    [grower.tier, grower.subscription_status, grower.pro_expires_at, grower.deleted_at, YESTERDAY]
  );
  return rows[0].id;
}

const allUsers = async () => (await db.query("select * from users order by id")).rows;
const allEvents = async () => (await db.query("select * from pro_analytics_events order by id")).rows;

test("an expired trial is downgraded to free and recorded as one event", async () => {
  const id = await addGrower();

  const result = await expireExpiredTrials(db, { now: NOW, correlationId: "corr-1" });

  assert.deepEqual(result, { downgradedCount: 1, downgradedUserIds: [id], asOf: NOW });

  const [user] = await allUsers();
  assert.equal(user.tier, "free");
  assert.equal(user.subscription_status, "none");
  assert.equal(user.pro_expires_at, null);
  assert.ok(user.updated_at > new Date(YESTERDAY));

  const events = await allEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].user_id, id);
  assert.equal(events[0].event_name, "subscription.trial_expired");
  assert.equal(events[0].event_source, "trial_expiry_job");
  const { proExpiresAt, ...metadata } = events[0].metadata;
  assert.deepEqual(metadata, { correlationId: "corr-1", asOf: NOW });
  assert.equal(new Date(proExpiresAt).toISOString(), YESTERDAY);
});

for (const [who, grower] of [
  ["a trial that has not expired", { pro_expires_at: TOMORROW }],
  ["a grower who converted to paid", { subscription_status: "active" }],
  ["a paying grower who is past due", { subscription_status: "past_due" }],
  ["a trial with no end date", { pro_expires_at: null }],
  ["a grower who is not on Pro", { tier: "free" }],
  ["a deleted account", { deleted_at: YESTERDAY }],
]) {
  test(`${who} is untouched`, async () => {
    await addGrower(grower);
    const users = await allUsers();

    assert.deepEqual(await expireExpiredTrials(db, { now: NOW }), NO_OP);

    assert.deepEqual(await allUsers(), users);
    assert.deepEqual(await allEvents(), []);
  });
}

test("a trial that ends exactly now has expired", async () => {
  const id = await addGrower({ pro_expires_at: NOW });

  const { downgradedUserIds } = await expireExpiredTrials(db, { now: new Date(NOW) });

  assert.deepEqual(downgradedUserIds, [id]);
});

test("a second run is a no-op", async () => {
  await addGrower();
  await expireExpiredTrials(db, { now: NOW });
  const users = await allUsers();
  const events = await allEvents();

  assert.deepEqual(await expireExpiredTrials(db, { now: NOW }), NO_OP);

  assert.deepEqual(await allUsers(), users);
  assert.deepEqual(await allEvents(), events);
});

// PGlite has one connection, so this interleaves statements; it cannot make one
// run wait on another's row locks.
test("overlapping runs downgrade and record every expired trial once", async () => {
  const expired = [await addGrower(), await addGrower(), await addGrower()].sort();
  await addGrower({ pro_expires_at: TOMORROW });

  const runs = await Promise.all([1, 2, 3].map(() => expireExpiredTrials(db, { now: NOW })));

  assert.deepEqual(runs.flatMap((run) => run.downgradedUserIds).sort(), expired);
  assert.deepEqual((await allEvents()).map((event) => event.user_id).sort(), expired);
});

test("a grower who converts to paid just before the write is untouched", async () => {
  const id = await addGrower();
  const client = {
    async query(sql, params) {
      if (/update\s+users/i.test(sql)) {
        await db.query("update users set subscription_status = 'active' where id = $1", [id]);
      }
      return db.query(sql, params);
    },
  };

  assert.deepEqual(await expireExpiredTrials(client, { now: NOW }), NO_OP);

  const [user] = await allUsers();
  assert.equal(user.tier, "pro");
  assert.equal(user.subscription_status, "active");
  assert.deepEqual(await allEvents(), []);
});

test("a grower stays on their trial if the event cannot be recorded", async (t) => {
  await addGrower();
  const users = await allUsers();
  await db.exec("alter table pro_analytics_events add constraint no_events check (false) not valid");
  t.after(() => db.exec("alter table pro_analytics_events drop constraint no_events"));

  await assert.rejects(expireExpiredTrials(db, { now: NOW }), /no_events/);

  assert.deepEqual(await allUsers(), users);
});

test("now defaults to the current time", async () => {
  const start = Date.now();
  const id = await addGrower({ pro_expires_at: new Date(start - 1_000) });
  await addGrower({ pro_expires_at: new Date(start + 3_600_000) });

  const { downgradedUserIds, asOf } = await expireExpiredTrials(db);

  assert.deepEqual(downgradedUserIds, [id]);
  assert.ok(Date.parse(asOf) >= start);
});

test("an invalid now is rejected before anything is written", async () => {
  await addGrower();
  const users = await allUsers();

  await assert.rejects(expireExpiredTrials(db, { now: "not a date" }), RangeError);

  assert.deepEqual(await allUsers(), users);
});

// ── worker ───────────────────────────────────────────────────────────────────

/** Points pg.Client at the test database and returns the calls the worker makes. */
function stubPg(t, query = (sql, params) => db.query(sql, params)) {
  const calls = [];
  const stub = (method, run) =>
    t.mock.method(pg.Client.prototype, method, async (...args) => {
      calls.push(method);
      return run?.(...args);
    });
  stub("connect");
  stub("query", query);
  stub("end");
  return calls;
}

test("the worker expires trials as of the event's scheduled time", async (t) => {
  const calls = stubPg(t);
  const log = t.mock.method(console, "log", () => {});
  const id = await addGrower();
  await addGrower({ pro_expires_at: TOMORROW });

  const result = await handler({ id: "evt-1", time: "2026-07-15T12:00:00Z" });

  assert.deepEqual(result, { downgradedCount: 1, downgradedUserIds: [id], asOf: NOW });
  assert.deepEqual(calls, ["connect", "query", "end"]);
  assert.equal((await allEvents())[0].metadata.correlationId, "evt-1");
  assert.equal(JSON.parse(log.mock.calls[0].arguments[0]).correlationId, "evt-1");
});

test("the worker uses the current time when the event has none", async (t) => {
  stubPg(t);
  t.mock.method(console, "log", () => {});
  const start = Date.now();

  const { asOf } = await handler();

  assert.ok(Date.parse(asOf) >= start);
});

test("the worker rethrows a failure so Lambda retries, and closes its connection", async (t) => {
  const calls = stubPg(t, async () => {
    throw new Error("connection lost");
  });
  const log = t.mock.method(console, "error", () => {});

  await assert.rejects(handler({ id: "evt-1" }), /connection lost/);

  assert.deepEqual(calls, ["connect", "query", "end"]);
  assert.equal(JSON.parse(log.mock.calls[0].arguments[0]).correlationId, "evt-1");
});
