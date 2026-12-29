import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// Who gets downgraded is decided in SQL, so these run the job's own statement
// on in-process Postgres, against the tables the real migrations create.

const NOW = "2026-06-15T12:00:00.000Z";
const ENDED = "2026-06-14T12:00:00.000Z";
const NOT_ENDED = "2026-06-16T12:00:00.000Z";
const NO_OP = { downgradedCount: 0, downgradedUserIds: [], asOf: NOW };

const db = new PGlite();

/** Add a grower whose Pro trial has ended, unless the overrides say otherwise. */
async function addGrower(overrides = {}) {
  const grower = {
    tier: "pro",
    subscription_status: "trialing",
    pro_expires_at: ENDED,
    deleted_at: null,
    ...overrides,
  };
  const { rows } = await db.query(
    `insert into users (tier, subscription_status, pro_expires_at, deleted_at, updated_at)
     values ($1, $2, $3, $4, '2026-06-01T00:00:00Z')
     returning *`,
    [grower.tier, grower.subscription_status, grower.pro_expires_at, grower.deleted_at]
  );
  return rows[0];
}

const ids = (growers) => growers.map((grower) => grower.id).sort();
const allGrowers = async () => (await db.query("select * from users order by id")).rows;
const allEvents = async () => (await db.query("select * from pro_analytics_events order by id")).rows;

describe("expireExpiredTrials", () => {
  before(async () => {
    await db.exec(
      "create table users (id uuid primary key default gen_random_uuid(), deleted_at timestamptz)"
    );
    for (const migration of [
      "0009_user_tier_subscription_state.sql",
      "0015_pro_analytics_events.sql",
      "0026_rename_premium_user_fields_to_pro.sql",
    ]) {
      const url = new URL(`../../db/migrations/${migration}`, import.meta.url);
      await db.exec(readFileSync(url, "utf-8"));
    }
  });
  beforeEach(() => db.exec("truncate users, pro_analytics_events"));
  after(() => db.close());

  it("downgrades an expired trial and records it as one event", async () => {
    const trial = await addGrower();

    const result = await expireExpiredTrials(db, { now: NOW, correlationId: "corr-1" });

    assert.deepEqual(result, { downgradedCount: 1, downgradedUserIds: [trial.id], asOf: NOW });

    const [grower] = await allGrowers();
    assert.equal(grower.tier, "free");
    assert.equal(grower.subscription_status, "none");
    assert.equal(grower.pro_expires_at, null);
    assert.ok(grower.updated_at > trial.updated_at);

    const events = await allEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].user_id, trial.id);
    assert.equal(events[0].event_name, "subscription.trial_expired");
    assert.equal(events[0].event_source, "trial_expiry_job");
    assert.equal(events[0].metadata.correlationId, "corr-1");
    assert.equal(new Date(events[0].metadata.asOf).toISOString(), NOW);
    assert.equal(new Date(events[0].metadata.proExpiresAt).toISOString(), ENDED);
  });

  it("leaves a trial that has not ended untouched", async () => {
    const grower = await addGrower({ pro_expires_at: NOT_ENDED });

    assert.deepEqual(await expireExpiredTrials(db, { now: NOW }), NO_OP);

    assert.deepEqual(await allGrowers(), [grower]);
    assert.deepEqual(await allEvents(), []);
  });

  it("leaves a grower who converted to paid untouched", async () => {
    // Checkout marks the grower active before Stripe reports the new period
    // end, so the old trial date can still be on the row.
    const grower = await addGrower({ subscription_status: "active" });

    assert.deepEqual(await expireExpiredTrials(db, { now: NOW }), NO_OP);

    assert.deepEqual(await allGrowers(), [grower]);
    assert.deepEqual(await allEvents(), []);
  });

  it("leaves a grower who converts just before the write untouched", async () => {
    const grower = await addGrower();
    const client = {
      query: async (sql, params) => {
        if (/update\s+users/i.test(sql)) {
          await db.query("update users set subscription_status = 'active'");
        }
        return db.query(sql, params);
      },
    };

    assert.deepEqual(await expireExpiredTrials(client, { now: NOW }), NO_OP);

    assert.deepEqual(await allGrowers(), [{ ...grower, subscription_status: "active" }]);
    assert.deepEqual(await allEvents(), []);
  });

  it("does nothing on a second run", async () => {
    const expired = [await addGrower(), await addGrower()];

    const first = await expireExpiredTrials(db, { now: NOW, correlationId: "first" });
    const growersAfterFirst = await allGrowers();
    const eventsAfterFirst = await allEvents();
    const second = await expireExpiredTrials(db, { now: NOW, correlationId: "second" });

    assert.deepEqual(first.downgradedUserIds.sort(), ids(expired));
    assert.deepEqual(second, NO_OP);
    assert.equal(eventsAfterFirst.length, 2);
    assert.deepEqual(await allGrowers(), growersAfterFirst);
    assert.deepEqual(await allEvents(), eventsAfterFirst);
  });

  it("downgrades every expired trial in one run and nobody else", async () => {
    const expired = [await addGrower(), await addGrower({ pro_expires_at: NOW })];
    const others = [
      await addGrower({ pro_expires_at: NOT_ENDED }),
      await addGrower({ pro_expires_at: null }),
      await addGrower({ subscription_status: "past_due" }),
      await addGrower({ subscription_status: "canceled" }),
      await addGrower({ tier: "supporter" }),
      await addGrower({ deleted_at: ENDED }),
    ];

    const result = await expireExpiredTrials(db, { now: new Date(NOW) });

    assert.equal(result.downgradedCount, 2);
    assert.deepEqual(result.downgradedUserIds.sort(), ids(expired));
    assert.deepEqual((await allEvents()).map((event) => event.user_id).sort(), ids(expired));

    const growers = await allGrowers();
    for (const other of others) {
      assert.deepEqual(growers.find((grower) => grower.id === other.id), other);
    }
  });

  it("uses the current time when none is given", async () => {
    const minutesFromNow = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
    const ended = await addGrower({ pro_expires_at: minutesFromNow(-5) });
    await addGrower({ pro_expires_at: minutesFromNow(5) });

    const result = await expireExpiredTrials(db);

    assert.deepEqual(result.downgradedUserIds, [ended.id]);
    assert.ok(Math.abs(Date.now() - Date.parse(result.asOf)) < 60_000);
  });

  it("rejects and leaves the grower on Pro when the event cannot be recorded", async () => {
    const grower = await addGrower();
    await db.exec("alter table pro_analytics_events add constraint refuse_events check (false)");

    try {
      await assert.rejects(expireExpiredTrials(db, { now: NOW }), /refuse_events/);
    } finally {
      await db.exec("alter table pro_analytics_events drop constraint refuse_events");
    }

    assert.deepEqual(await allGrowers(), [grower]);
    assert.deepEqual(await allEvents(), []);
  });

  it("rejects a time it cannot read without querying", async () => {
    const client = { query: () => assert.fail("must not query") };

    await assert.rejects(expireExpiredTrials(client, { now: "not a time" }), RangeError);
  });
});
