import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { expireExpiredTrials } from "../trial-expiry.mjs";

// ── fake client ───────────────────────────────────────────────────────────────
//
// A stateful fake for the two tables the job touches (users, pro_analytics_events).
// It derives its behavior from the SQL text it receives — which predicates the
// UPDATE's WHERE clause carries, which columns the SET clause assigns, which
// event_name/event_source the INSERT selects, and which column the outer
// RETURNING exposes — so a statement that drops an eligibility check, skips a
// column assignment, or records a different event fails the tests below instead
// of passing silently.

function createFakeClient(seedUsers, { beforeUpdate } = {}) {
  const users = seedUsers.map((u) => ({ ...u }));
  const events = [];
  const statements = [];

  const normalize = (sql) => sql.replace(/\s+/g, " ").trim();

  function applyStatement(sql, params) {
    const text = normalize(sql);
    const lower = text.toLowerCase();

    if (!lower.includes("update users") || !lower.includes("insert into pro_analytics_events")) {
      throw new Error(`Unexpected SQL: ${text}`);
    }

    const [asOfParam, metadataParam] = params;
    const asOf = new Date(asOfParam);

    // A concurrent conversion that committed before this write evaluated the
    // row (models READ COMMITTED re-evaluation after a lock wait).
    if (beforeUpdate) beforeUpdate(users);

    const whereStart = lower.indexOf(" where ");
    const whereEnd = lower.indexOf(" returning ");
    if (whereStart === -1 || whereEnd <= whereStart) {
      throw new Error("UPDATE must carry a WHERE clause");
    }
    const where = lower.slice(whereStart, whereEnd);
    const set = lower.slice(lower.indexOf(" set "), whereStart);

    const downgraded = [];
    for (const user of users) {
      if (/tier\s*=\s*'pro'/.test(where) && user.tier !== "pro") continue;
      if (/subscription_status\s*=\s*'trialing'/.test(where) && user.subscription_status !== "trialing") continue;
      if (/pro_expires_at is not null/.test(where) && user.pro_expires_at == null) continue;
      if (/pro_expires_at\s*<=\s*\$1/.test(where)) {
        if (user.pro_expires_at == null || !(new Date(user.pro_expires_at) <= asOf)) continue;
      }
      if (/deleted_at is null/.test(where) && user.deleted_at != null) continue;

      if (/tier\s*=\s*'free'/.test(set)) user.tier = "free";
      if (/subscription_status\s*=\s*'none'/.test(set)) user.subscription_status = "none";
      if (/pro_expires_at\s*=\s*null/.test(set)) user.pro_expires_at = null;
      downgraded.push(user);
    }

    const insertMatch =
      /insert into pro_analytics_events[^(]*\([^)]*\)\s*select\s+id\s*,\s*'([^']+)'\s*,\s*'([^']+)'/i.exec(text);
    if (!insertMatch) {
      throw new Error("INSERT must select event_name and event_source literals");
    }
    const [, eventName, eventSource] = insertMatch;

    for (const user of downgraded) {
      events.push({
        user_id: user.id,
        event_name: eventName,
        event_source: eventSource,
        metadata: metadataParam ?? null,
        occurred_at: asOfParam,
      });
    }

    const returningMatches = [...text.matchAll(/returning\s+([a-z_]+)/gi)];
    const returnColumn = returningMatches.at(-1)?.[1] ?? "user_id";
    const rows = downgraded.map((user) => ({ [returnColumn]: user.id }));
    return { rows, rowCount: rows.length };
  }

  return {
    users,
    events,
    statements,
    async query(sql, params = []) {
      statements.push({ sql: normalize(sql), params });
      return applyStatement(sql, params);
    },
  };
}

// ── fixtures ──────────────────────────────────────────────────────────────────

const NOW = "2025-06-15T12:00:00.000Z";

function user(overrides) {
  return {
    id: "u-default",
    tier: "free",
    subscription_status: "none",
    pro_expires_at: null,
    deleted_at: null,
    ...overrides,
  };
}

function trialingUser(overrides) {
  return user({ tier: "pro", subscription_status: "trialing", ...overrides });
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe("expireExpiredTrials", () => {
  it("downgrades an expired trial and records exactly one event", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-expired", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
    ]);

    const result = await expireExpiredTrials(client, { now: NOW, correlationId: "corr-1" });

    assert.equal(result.downgradedCount, 1);
    assert.deepEqual(result.downgradedUserIds, ["u-expired"]);
    assert.equal(result.asOf, NOW);

    const [u] = client.users;
    assert.equal(u.tier, "free");
    assert.equal(u.subscription_status, "none");
    assert.equal(u.pro_expires_at, null);

    assert.equal(client.events.length, 1);
    assert.equal(client.events[0].user_id, "u-expired");
    assert.equal(client.events[0].event_name, "subscription.trial_expired");
    assert.equal(client.events[0].event_source, "trial_expiry_job");
    assert.equal(JSON.parse(client.events[0].metadata).correlationId, "corr-1");
  });

  it("leaves an unexpired trial untouched", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-unexpired", pro_expires_at: "2025-07-01T00:00:00.000Z" }),
    ]);

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.equal(result.downgradedCount, 0);
    assert.deepEqual(result.downgradedUserIds, []);

    const [u] = client.users;
    assert.equal(u.tier, "pro");
    assert.equal(u.subscription_status, "trialing");
    assert.equal(u.pro_expires_at, "2025-07-01T00:00:00.000Z");
    assert.equal(client.events.length, 0);
  });

  it("leaves a converted (active paid) grower untouched", async () => {
    const client = createFakeClient([
      user({
        id: "u-converted",
        tier: "pro",
        subscription_status: "active",
        pro_expires_at: "2025-06-01T00:00:00.000Z",
      }),
    ]);

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.equal(result.downgradedCount, 0);
    assert.deepEqual(result.downgradedUserIds, []);

    const [u] = client.users;
    assert.equal(u.tier, "pro");
    assert.equal(u.subscription_status, "active");
    assert.equal(u.pro_expires_at, "2025-06-01T00:00:00.000Z");
    assert.equal(client.events.length, 0);
  });

  it("re-checks eligibility at write time when the grower converts mid-run", async () => {
    // The conversion commits after any earlier read but before the conditional
    // UPDATE evaluates its WHERE clause; the UPDATE itself must skip the row.
    const client = createFakeClient(
      [trialingUser({ id: "u-race", pro_expires_at: "2025-06-01T00:00:00.000Z" })],
      {
        beforeUpdate: (users) => {
          users.find((u) => u.id === "u-race").subscription_status = "active";
        },
      }
    );

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.equal(result.downgradedCount, 0);
    const [u] = client.users;
    assert.equal(u.tier, "pro");
    assert.equal(u.subscription_status, "active");
    assert.equal(u.pro_expires_at, "2025-06-01T00:00:00.000Z");
    assert.equal(client.events.length, 0);
  });

  it("a double run is a no-op: no second downgrade, no second event", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-expired", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
    ]);

    const first = await expireExpiredTrials(client, { now: NOW });
    assert.equal(first.downgradedCount, 1);

    const second = await expireExpiredTrials(client, { now: NOW });
    assert.equal(second.downgradedCount, 0);
    assert.deepEqual(second.downgradedUserIds, []);

    assert.equal(client.events.length, 1);
    const [u] = client.users;
    assert.equal(u.tier, "free");
    assert.equal(u.subscription_status, "none");
    assert.equal(u.pro_expires_at, null);
  });

  it("processes every eligible grower in one invocation and skips the rest", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-expired-1", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
      trialingUser({ id: "u-expired-2", pro_expires_at: "2025-05-01T00:00:00.000Z" }),
      trialingUser({ id: "u-unexpired", pro_expires_at: "2025-07-01T00:00:00.000Z" }),
      trialingUser({ id: "u-no-expiry", pro_expires_at: null }),
      trialingUser({ id: "u-deleted", pro_expires_at: "2025-06-01T00:00:00.000Z", deleted_at: "2025-06-10T00:00:00.000Z" }),
      user({ id: "u-active", tier: "pro", subscription_status: "active", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
      user({ id: "u-free", tier: "free", subscription_status: "none" }),
      // Inconsistent state (free tier but trialing status): only tier='pro'
      // rows are eligible, so this must stay untouched and get no event.
      user({ id: "u-free-trialing", tier: "free", subscription_status: "trialing", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
    ]);

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.equal(result.downgradedCount, 2);
    assert.deepEqual([...result.downgradedUserIds].sort(), ["u-expired-1", "u-expired-2"]);
    assert.equal(client.events.length, 2);
    assert.deepEqual(
      client.events.map((e) => e.user_id).sort(),
      ["u-expired-1", "u-expired-2"]
    );

    const byId = new Map(client.users.map((u) => [u.id, u]));
    assert.equal(byId.get("u-unexpired").tier, "pro");
    assert.equal(byId.get("u-no-expiry").subscription_status, "trialing");
    assert.equal(byId.get("u-deleted").tier, "pro");
    assert.equal(byId.get("u-active").subscription_status, "active");
    assert.equal(byId.get("u-free").tier, "free");
    assert.equal(byId.get("u-free-trialing").subscription_status, "trialing");
    assert.equal(byId.get("u-free-trialing").pro_expires_at, "2025-06-01T00:00:00.000Z");
  });

  it("treats pro_expires_at exactly at now as expired", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-boundary", pro_expires_at: NOW }),
    ]);

    const result = await expireExpiredTrials(client, { now: NOW });

    assert.equal(result.downgradedCount, 1);
    assert.deepEqual(result.downgradedUserIds, ["u-boundary"]);
  });

  it("never updates or deletes event rows: one append-only insert statement per run", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-expired", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
    ]);

    await expireExpiredTrials(client, { now: NOW });
    await expireExpiredTrials(client, { now: NOW });

    assert.equal(client.statements.length, 2);
    for (const { sql } of client.statements) {
      assert.match(sql, /insert into pro_analytics_events/i);
      assert.doesNotMatch(sql, /update\s+pro_analytics_events/i);
      assert.doesNotMatch(sql, /delete\s+from\s+pro_analytics_events/i);
    }
  });

  it("rejects when the client query fails", async () => {
    const client = {
      async query() {
        throw new Error("connection reset");
      },
    };

    await assert.rejects(expireExpiredTrials(client, { now: NOW }), /connection reset/);
  });

  it("accepts now as a Date and defaults to the current time", async () => {
    const client = createFakeClient([
      trialingUser({ id: "u-expired", pro_expires_at: "2025-06-01T00:00:00.000Z" }),
    ]);

    const fromDate = await expireExpiredTrials(client, { now: new Date(NOW) });
    assert.equal(fromDate.asOf, NOW);
    assert.equal(fromDate.downgradedCount, 1);

    const before = Date.now();
    const defaulted = await expireExpiredTrials(createFakeClient([]));
    const after = Date.now();
    assert.ok(!Number.isNaN(Date.parse(defaulted.asOf)));
    assert.ok(Date.parse(defaulted.asOf) >= before && Date.parse(defaulted.asOf) <= after);
    assert.equal(defaulted.downgradedCount, 0);
    assert.deepEqual(defaulted.downgradedUserIds, []);
  });
});
