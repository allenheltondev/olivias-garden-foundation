import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, afterEach, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import pg from "pg";
import { expireTrials, handler } from "../pro-trial-expiry.mjs";

// What the job guarantees lives in its SQL, so these run it on Postgres (PGlite,
// in process) with the real schema instead of a stubbed client. PGlite has one
// connection, so it cannot show two runs racing each other.
const db = new PGlite({ extensions: { citext, pgcrypto } });
const dbDir = new URL("../../db/", import.meta.url);

before(async () => {
  const migrations = readdirSync(new URL("migrations/", dbDir))
    .filter((file) => /^\d{4}_.+\.sql$/.test(file))
    .sort();
  for (const file of migrations) {
    // 0001 only includes ddl.sql, with a psql command PGlite does not have.
    const path = file.startsWith("0001_") ? "ddl.sql" : `migrations/${file}`;
    await db.exec(readFileSync(new URL(path, dbDir), "utf8"));
  }
});
afterEach(() => db.exec("delete from pro_analytics_events; delete from users"));
after(() => db.close());

const hoursFromNow = (hours) => new Date(Date.now() + hours * 3_600_000);

/** Adds a grower whose Pro trial ended an hour ago, unless told otherwise. */
async function addGrower(overrides = {}) {
  const grower = {
    tier: "pro",
    subscription_status: "trialing",
    pro_expires_at: hoursFromNow(-1),
    stripe_subscription_id: null,
    deleted_at: null,
    ...overrides,
  };
  const { rows } = await db.query(
    `insert into users (email, tier, subscription_status, pro_expires_at,
                        stripe_subscription_id, deleted_at, updated_at)
     values (gen_random_uuid() || '@example.com', $1, $2, $3, $4, $5, now() - interval '1 day')
     returning *`,
    [
      grower.tier,
      grower.subscription_status,
      grower.pro_expires_at,
      grower.stripe_subscription_id,
      grower.deleted_at,
    ]
  );
  return rows[0];
}

async function reload(grower) {
  const { rows } = await db.query("select * from users where id = $1", [grower.id]);
  return rows[0];
}

async function recordedEvents() {
  const { rows } = await db.query("select * from pro_analytics_events order by id");
  return rows;
}

test("an expired trial is downgraded to free and recorded as an event", async () => {
  // Two trials with different end dates, so a mixed-up event would show.
  const growers = [
    await addGrower({ pro_expires_at: hoursFromNow(-1) }),
    await addGrower({ pro_expires_at: hoursFromNow(-48) }),
  ];

  const downgraded = await expireTrials(db, "run-1");

  assert.deepEqual(downgraded.sort(), growers.map(({ id }) => id).sort());
  const events = await recordedEvents();
  assert.equal(events.length, growers.length);
  for (const grower of growers) {
    const { tier, subscription_status, pro_expires_at, updated_at } = await reload(grower);
    assert.deepEqual(
      { tier, subscription_status, pro_expires_at },
      { tier: "free", subscription_status: "none", pro_expires_at: null }
    );
    assert.ok(updated_at > grower.updated_at);

    const event = events.find(({ user_id }) => user_id === grower.id);
    assert.equal(event.event_name, "trial_expired");
    assert.equal(event.event_source, "worker");
    const { trialEndedAt, ...metadata } = event.metadata;
    assert.deepEqual(new Date(trialEndedAt), grower.pro_expires_at);
    assert.deepEqual(metadata, { fromTier: "pro", toTier: "free", correlationId: "run-1" });
  }
});

for (const [description, state] of [
  ["an unexpired trial", { pro_expires_at: hoursFromNow(1) }],
  ["a trial with no end date", { pro_expires_at: null }],
  // The Stripe webhook leaves the old trial date behind when a grower converts.
  [
    "a grower who converted to an active paid subscription",
    { subscription_status: "active", stripe_subscription_id: "sub_paid" },
  ],
  [
    "a paid grower with an overdue payment",
    { subscription_status: "past_due", stripe_subscription_id: "sub_overdue" },
  ],
  ["a grower on another tier", { tier: "supporter" }],
  ["a deleted account", { deleted_at: hoursFromNow(-1) }],
]) {
  test(`${description} is untouched`, async () => {
    const grower = await addGrower(state);

    assert.deepEqual(await expireTrials(db, "run-1"), []);

    assert.deepEqual(await reload(grower), grower);
    assert.deepEqual(await recordedEvents(), []);
  });
}

test("running the job again is a no-op", async () => {
  const grower = await addGrower();
  assert.deepEqual(await expireTrials(db, "run-1"), [grower.id]);
  const downgraded = await reload(grower);
  const events = await recordedEvents();

  assert.deepEqual(await expireTrials(db, "run-2"), []);

  assert.deepEqual(await reload(grower), downgraded);
  assert.deepEqual(await recordedEvents(), events);
});

test("a downgrade is rolled back when its event cannot be recorded", async () => {
  const grower = await addGrower();
  await db.exec("alter table pro_analytics_events add constraint blocked check (false) not valid");
  try {
    await assert.rejects(expireTrials(db, "run-1"), /blocked/);
  } finally {
    await db.exec("alter table pro_analytics_events drop constraint blocked");
  }
  assert.deepEqual(await reload(grower), grower);

  assert.deepEqual(await expireTrials(db, "run-2"), [grower.id]);
});

test("a scheduled run records its event id and closes the connection", async (t) => {
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "query", (...args) => db.query(...args));
  const end = t.mock.method(pg.Client.prototype, "end", async () => {});
  t.mock.method(console, "log", () => {});
  await addGrower();

  assert.deepEqual(await handler({ id: "scheduled-event" }), { downgradedCount: 1 });

  const [event] = await recordedEvents();
  assert.equal(event.metadata.correlationId, "scheduled-event");
  assert.equal(end.mock.callCount(), 1);
});

test("a failed run throws so Lambda retries it", async (t) => {
  t.mock.method(pg.Client.prototype, "connect", async () => {
    throw new Error("database unavailable");
  });
  const end = t.mock.method(pg.Client.prototype, "end", async () => {});
  t.mock.method(console, "error", () => {});

  await assert.rejects(handler({ id: "scheduled-event" }), /database unavailable/);

  assert.equal(end.mock.callCount(), 1);
});
