import assert from "node:assert/strict";
import test from "node:test";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// ── Fake pg client ───────────────────────────────────────────────────────────
//
// Simulates the PostgreSQL semantics of the single CTE statement issued by
// expireExpiredTrials: a conditional UPDATE users ... RETURNING id followed by
// INSERT INTO pro_analytics_events ... SELECT ... FROM expired RETURNING
// user_id. The WHERE clause conditions are implemented exactly as written in
// the SQL so the tests exercise real eligibility behavior, not a re-creation
// of the function's intentions.

function createFakeClient(initialUsers) {
  const users = new Map(
    initialUsers.map((u) => [u.id, { deleted_at: null, ...u }])
  );
  const events = [];

  return {
    users,
    events,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, " ").toLowerCase();

      if (
        normalized.includes("update users") &&
        normalized.includes("pro_analytics_events")
      ) {
        const [asOf, eventName, eventSource, metadataJson] = params;
        const now = new Date(asOf);
        const metadata = JSON.parse(metadataJson);

        // WHERE tier = 'pro' AND subscription_status = 'trialing'
        //   AND pro_expires_at IS NOT NULL AND pro_expires_at <= $1
        //   AND deleted_at IS NULL
        const expiredIds = [];
        for (const [id, user] of users) {
          if (
            user.tier === "pro" &&
            user.subscription_status === "trialing" &&
            user.pro_expires_at != null &&
            new Date(user.pro_expires_at) <= now &&
            user.deleted_at == null
          ) {
            expiredIds.push(id);
          }
        }

        // SET tier = 'free', subscription_status = 'none',
        //     pro_expires_at = null, updated_at = now()
        for (const id of expiredIds) {
          const user = users.get(id);
          user.tier = "free";
          user.subscription_status = "none";
          user.pro_expires_at = null;
          user.updated_at = new Date().toISOString();

          // INSERT INTO pro_analytics_events ... SELECT ... FROM expired
          events.push({
            user_id: id,
            event_name: eventName,
            event_source: eventSource,
            metadata,
          });
        }

        // RETURNING user_id from the INSERT
        return {
          rows: expiredIds.map((id) => ({ user_id: id })),
          rowCount: expiredIds.length,
        };
      }

      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

const NOW = "2026-03-15T12:00:00.000Z";

function trialingUser(id, proExpiresAt, overrides = {}) {
  return {
    id,
    tier: "pro",
    subscription_status: "trialing",
    pro_expires_at: proExpiresAt,
    deleted_at: null,
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

test("expired trial is downgraded and recorded as an immutable event", async () => {
  const client = createFakeClient([
    trialingUser("user-expired", "2026-03-01T00:00:00.000Z"),
  ]);

  const result = await expireExpiredTrials(client, {
    now: NOW,
    correlationId: "corr-1",
  });

  assert.equal(result.downgradedCount, 1);
  assert.deepEqual(result.downgradedUserIds, ["user-expired"]);
  assert.equal(result.asOf, NOW);

  const user = client.users.get("user-expired");
  assert.equal(user.tier, "free");
  assert.equal(user.subscription_status, "none");
  assert.equal(user.pro_expires_at, null);

  assert.equal(client.events.length, 1);
  assert.equal(client.events[0].user_id, "user-expired");
  assert.equal(client.events[0].event_name, "subscription.trial_expired");
  assert.equal(client.events[0].event_source, "trial_expiry_job");
  assert.equal(client.events[0].metadata.correlationId, "corr-1");
});

test("unexpired trial is untouched", async () => {
  const client = createFakeClient([
    trialingUser("user-active", "2026-04-01T00:00:00.000Z"),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 0);
  assert.deepEqual(result.downgradedUserIds, []);

  const user = client.users.get("user-active");
  assert.equal(user.tier, "pro");
  assert.equal(user.subscription_status, "trialing");
  assert.equal(user.pro_expires_at, "2026-04-01T00:00:00.000Z");
  assert.equal(client.events.length, 0);
});

test("converted grower (active paid) is untouched", async () => {
  const client = createFakeClient([
    trialingUser("user-converted", "2026-03-01T00:00:00.000Z", {
      subscription_status: "active",
    }),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 0);
  assert.deepEqual(result.downgradedUserIds, []);

  const user = client.users.get("user-converted");
  assert.equal(user.tier, "pro");
  assert.equal(user.subscription_status, "active");
  assert.equal(client.events.length, 0);
});

test("double run is a no-op", async () => {
  const client = createFakeClient([
    trialingUser("user-expired", "2026-03-01T00:00:00.000Z"),
  ]);

  const first = await expireExpiredTrials(client, { now: NOW });
  assert.equal(first.downgradedCount, 1);
  assert.equal(client.events.length, 1);

  const second = await expireExpiredTrials(client, { now: NOW });
  assert.equal(second.downgradedCount, 0);
  assert.deepEqual(second.downgradedUserIds, []);
  assert.equal(client.events.length, 1);

  const user = client.users.get("user-expired");
  assert.equal(user.tier, "free");
  assert.equal(user.subscription_status, "none");
});

test("trial expiring exactly at now is downgraded", async () => {
  const client = createFakeClient([
    trialingUser("user-boundary", NOW),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 1);
  assert.deepEqual(result.downgradedUserIds, ["user-boundary"]);
});

test("soft-deleted grower is untouched", async () => {
  const client = createFakeClient([
    trialingUser("user-deleted", "2026-03-01T00:00:00.000Z", {
      deleted_at: "2026-03-10T00:00:00.000Z",
    }),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 0);
  assert.equal(client.events.length, 0);

  const user = client.users.get("user-deleted");
  assert.equal(user.tier, "pro");
});

test("trialing grower with null pro_expires_at is untouched", async () => {
  const client = createFakeClient([
    trialingUser("user-null-expiry", null),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 0);
  assert.equal(client.events.length, 0);
});

test("free-tier grower is untouched", async () => {
  const client = createFakeClient([
    trialingUser("user-free", "2026-03-01T00:00:00.000Z", { tier: "free" }),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 0);
  assert.equal(client.events.length, 0);
});

test("multiple expired trials are all downgraded in one run", async () => {
  const client = createFakeClient([
    trialingUser("user-a", "2026-03-01T00:00:00.000Z"),
    trialingUser("user-b", "2026-03-05T00:00:00.000Z"),
    trialingUser("user-c", "2026-04-01T00:00:00.000Z"),
  ]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.equal(result.downgradedCount, 2);
  assert.deepEqual(
    [...result.downgradedUserIds].sort(),
    ["user-a", "user-b"]
  );
  assert.equal(client.events.length, 2);

  // The unexpired user is untouched
  const userC = client.users.get("user-c");
  assert.equal(userC.tier, "pro");
  assert.equal(userC.subscription_status, "trialing");
});

test("accepts now as a Date object", async () => {
  const client = createFakeClient([
    trialingUser("user-expired", "2026-03-01T00:00:00.000Z"),
  ]);

  const result = await expireExpiredTrials(client, {
    now: new Date(NOW),
  });

  assert.equal(result.downgradedCount, 1);
  assert.equal(result.asOf, NOW);
});

test("defaults now to current time when omitted", async () => {
  const pastDate = new Date(Date.now() - 86_400_000).toISOString();
  const client = createFakeClient([
    trialingUser("user-expired", pastDate),
  ]);

  const result = await expireExpiredTrials(client);

  assert.equal(result.downgradedCount, 1);
  assert.ok(!Number.isNaN(new Date(result.asOf).getTime()));
});

test("rejects when the client query fails", async () => {
  const client = {
    query: async () => {
      throw new Error("connection refused");
    },
  };

  await assert.rejects(
    expireExpiredTrials(client, { now: NOW }),
    /connection refused/
  );
});

test("rejects on invalid now value", async () => {
  const client = createFakeClient([]);

  await assert.rejects(
    expireExpiredTrials(client, { now: "not-a-date" }),
    /Invalid now value/
  );
});

test("no-op run returns empty result with asOf", async () => {
  const client = createFakeClient([]);

  const result = await expireExpiredTrials(client, { now: NOW });

  assert.deepEqual(result, {
    downgradedCount: 0,
    downgradedUserIds: [],
    asOf: NOW,
  });
});
