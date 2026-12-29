import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import pg from "pg";
import { expireExpiredTrials } from "../trial-expiry.mjs";
import { handler } from "../trial-expiry-worker.mjs";

// SQL decides who is downgraded, so a mocked client would prove nothing. These
// tests run the job on the real schema in an in-process Postgres (PGlite).

const PAST = "2026-01-14T12:00:00.000Z";
const NOW = "2026-01-15T12:00:00.000Z";
const FUTURE = "2026-01-16T12:00:00.000Z";

let db;
let client;

before(async () => {
  db = await PGlite.create({ extensions: { citext, pgcrypto } });
  await db.exec(readFileSync(new URL("../../db/ddl.sql", import.meta.url), "utf8"));
  client = new pg.Client(createPgConfig(db));
  await client.connect();
});

after(async () => {
  await client.end();
  await db.close();
});

beforeEach(() => db.exec("truncate users, pro_analytics_events cascade"));

// A grower whose Pro trial has expired, unless overridden.
async function addGrower({
  tier = "pro",
  status = "trialing",
  proExpiresAt = PAST,
  deletedAt = null,
} = {}) {
  const { rows } = await client.query(
    `insert into users (tier, subscription_status, pro_expires_at, deleted_at, updated_at)
     values ($1, $2, $3, $4, $5) returning *`,
    [tier, status, proExpiresAt, deletedAt, PAST]
  );
  return rows[0];
}

async function readGrower(id) {
  const { rows } = await client.query("select * from users where id = $1", [id]);
  return rows[0];
}

async function readEvents() {
  const { rows } = await client.query("select * from pro_analytics_events order by id");
  return rows;
}

describe("expireExpiredTrials", () => {
  it("downgrades an expired trial and records one event", async () => {
    const grower = await addGrower();

    const result = await expireExpiredTrials(client, { now: NOW, correlationId: "run-1" });

    assert.deepEqual(result, { downgradedCount: 1, downgradedUserIds: [grower.id], asOf: NOW });

    const downgraded = await readGrower(grower.id);
    assert.ok(downgraded.updated_at > grower.updated_at);
    assert.deepEqual(downgraded, {
      ...grower,
      tier: "free",
      subscription_status: "none",
      pro_expires_at: null,
      updated_at: downgraded.updated_at,
    });

    const events = await readEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].user_id, grower.id);
    assert.equal(events[0].event_name, "subscription.trial_expired");
    assert.equal(events[0].event_source, "trial_expiry_job");
    assert.deepEqual(events[0].metadata, {
      correlationId: "run-1",
      asOf: NOW,
      proExpiresAt: "2026-01-14T12:00:00+00:00",
    });
  });

  it("downgrades every expired trial in one run, including one ending exactly now", async () => {
    const growers = [];
    for (const proExpiresAt of ["2025-06-01T00:00:00Z", PAST, NOW]) {
      growers.push(await addGrower({ proExpiresAt }));
    }
    const ids = growers.map((grower) => grower.id).sort();

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.equal(result.downgradedCount, 3);
    assert.deepEqual(result.downgradedUserIds.sort(), ids);
    assert.deepEqual((await readEvents()).map((event) => event.user_id).sort(), ids);
  });

  const ineligible = {
    "an unexpired trial": { proExpiresAt: FUTURE },
    // Checkout sets the status to active but leaves the old trial end date, so
    // a paying grower can have a pro_expires_at in the past.
    "a grower who converted to paid": { status: "active" },
    "a paid grower who is past due": { status: "past_due" },
    "a trial with no end date": { proExpiresAt: null },
    "a grower already on the free tier": { tier: "free" },
    "a deleted grower": { deletedAt: PAST },
  };

  for (const [name, overrides] of Object.entries(ineligible)) {
    it(`leaves ${name} untouched`, async () => {
      const grower = await addGrower(overrides);
      const expired = await addGrower();

      const result = await expireExpiredTrials(client, { now: NOW });

      assert.deepEqual(result.downgradedUserIds, [expired.id]);
      assert.deepEqual(await readGrower(grower.id), grower);
      assert.deepEqual((await readEvents()).map((event) => event.user_id), [expired.id]);
    });
  }

  it("leaves a grower who converts just before the write untouched", async () => {
    const grower = await addGrower();
    const racingClient = {
      async query(sql, params) {
        if (/update users/i.test(sql)) {
          await client.query("update users set subscription_status = 'active' where id = $1", [
            grower.id,
          ]);
        }
        return client.query(sql, params);
      },
    };

    const result = await expireExpiredTrials(racingClient, { now: NOW });

    assert.deepEqual(result, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW });
    assert.deepEqual(await readGrower(grower.id), { ...grower, subscription_status: "active" });
    assert.deepEqual(await readEvents(), []);
  });

  it("does nothing on a second run", async () => {
    const grower = await addGrower();
    await expireExpiredTrials(client, { now: NOW, correlationId: "run-1" });
    const growerAfterFirstRun = await readGrower(grower.id);
    const eventsAfterFirstRun = await readEvents();

    const second = await expireExpiredTrials(client, { now: NOW, correlationId: "run-2" });

    assert.deepEqual(second, { downgradedCount: 0, downgradedUserIds: [], asOf: NOW });
    assert.deepEqual(await readGrower(grower.id), growerAfterFirstRun);
    assert.deepEqual(await readEvents(), eventsAfterFirstRun);
  });

  it("rejects and downgrades nobody when the event cannot be saved", async (t) => {
    const grower = await addGrower();
    await db.exec(`alter table pro_analytics_events
      add constraint reject_trial_events check (event_name <> 'subscription.trial_expired')`);
    t.after(() => db.exec("alter table pro_analytics_events drop constraint reject_trial_events"));

    await assert.rejects(expireExpiredTrials(client, { now: NOW }), /reject_trial_events/);

    assert.deepEqual(await readGrower(grower.id), grower);
  });

  it("accepts a Date, defaults to the current time and rejects an invalid now", async () => {
    assert.equal((await expireExpiredTrials(client, { now: new Date(NOW) })).asOf, NOW);

    const earliest = Date.now();
    const asOf = Date.parse((await expireExpiredTrials(client)).asOf);
    assert.ok(asOf >= earliest && asOf <= Date.now());

    await assert.rejects(expireExpiredTrials(client, { now: "soon" }), RangeError);
  });
});

describe("trial-expiry-worker handler", () => {
  let workerClient;
  let logs;

  // The worker creates its own pg.Client, so hand it one for the test database.
  beforeEach((t) => {
    workerClient = new pg.Client(createPgConfig(db));
    t.mock.method(workerClient, "end");
    t.mock.method(pg, "Client", function () {
      return workerClient;
    });

    logs = [];
    for (const level of ["log", "error"]) {
      t.mock.method(console, level, (line) => logs.push(JSON.parse(line)));
    }
  });

  it("expires trials as of the scheduled time, not the time it runs", async () => {
    const expired = await addGrower();
    const unexpiredAtScheduledTime = await addGrower({ proExpiresAt: FUTURE });

    const result = await handler({ id: "event-1", time: NOW });

    assert.deepEqual(result, { downgradedCount: 1, downgradedUserIds: [expired.id], asOf: NOW });
    assert.equal((await readGrower(unexpiredAtScheduledTime.id)).tier, "pro");
    assert.equal((await readEvents())[0].metadata.correlationId, "event-1");
    assert.equal(logs[0].correlationId, "event-1");
    assert.equal(workerClient.end.mock.callCount(), 1);
  });

  it("uses the current time and a new correlation ID when invoked without an event", async () => {
    const earliest = Date.now();

    const { asOf } = await handler();

    assert.ok(Date.parse(asOf) >= earliest && Date.parse(asOf) <= Date.now());
    assert.ok(logs[0].correlationId);
  });

  it("fails the invocation and closes the connection when the database fails", async (t) => {
    t.mock.method(workerClient, "query", async () => {
      throw new Error("connection lost");
    });

    await assert.rejects(handler({ id: "event-1", time: NOW }), /connection lost/);

    assert.equal(logs[0].level, "ERROR");
    assert.equal(logs[0].correlationId, "event-1");
    assert.equal(workerClient.end.mock.callCount(), 1);
  });
});
