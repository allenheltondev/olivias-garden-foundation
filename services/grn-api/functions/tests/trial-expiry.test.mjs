import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// In-memory client emulating the single conditional UPDATE + event INSERT.
function fakeDb(users) {
  const events = [];
  return {
    users,
    events,
    async query(sql, [asOf, correlationId]) {
      assert.match(sql, /update users/);
      assert.match(sql, /pro_analytics_events/);
      const t = new Date(asOf).getTime();
      const hit = users.filter(
        (u) => u.tier === "pro" && u.subscription_status === "trialing" &&
          u.pro_expires_at && new Date(u.pro_expires_at).getTime() <= t && !u.deleted_at,
      );
      for (const u of hit) {
        u.tier = "free"; u.subscription_status = "none"; u.pro_expires_at = null;
        events.push({ user_id: u.id, event_name: "subscription.trial_expired", event_source: "trial_expiry_job", correlationId });
      }
      return { rows: hit.map((u) => ({ id: u.id })), rowCount: hit.length };
    },
  };
}

const now = new Date("2025-06-01T00:00:00Z");
const user = (id, o) => ({ id, tier: "pro", subscription_status: "trialing", pro_expires_at: "2025-05-01T00:00:00Z", deleted_at: null, ...o });

describe("expireExpiredTrials", () => {
  it("downgrades expired trials and records one event", async () => {
    const db = fakeDb([user("a")]);
    const r = await expireExpiredTrials(db, { now, correlationId: "c1" });
    assert.deepEqual(r, { downgradedCount: 1, downgradedUserIds: ["a"], asOf: now.toISOString() });
    assert.equal(db.users[0].tier, "free");
    assert.equal(db.users[0].subscription_status, "none");
    assert.equal(db.users[0].pro_expires_at, null);
    assert.equal(db.events.length, 1);
    assert.equal(db.events[0].event_source, "trial_expiry_job");
  });

  it("leaves unexpired trials untouched", async () => {
    const db = fakeDb([user("a", { pro_expires_at: "2025-07-01T00:00:00Z" })]);
    const r = await expireExpiredTrials(db, { now });
    assert.equal(r.downgradedCount, 0);
    assert.deepEqual(r.downgradedUserIds, []);
    assert.equal(db.users[0].tier, "pro");
    assert.equal(db.events.length, 0);
  });

  it("leaves converted (active paid) growers untouched", async () => {
    const db = fakeDb([user("a", { subscription_status: "active" })]);
    const r = await expireExpiredTrials(db, { now });
    assert.equal(r.downgradedCount, 0);
    assert.equal(db.users[0].tier, "pro");
    assert.equal(db.events.length, 0);
  });

  it("is a no-op on a second run", async () => {
    const db = fakeDb([user("a"), user("b")]);
    const first = await expireExpiredTrials(db, { now: now.toISOString() });
    const second = await expireExpiredTrials(db, { now });
    assert.equal(first.downgradedCount, 2);
    assert.equal(second.downgradedCount, 0);
    assert.equal(db.events.length, 2);
  });

  it("rejects when the client fails", async () => {
    const client = { query: async () => { throw new Error("db down"); } };
    await assert.rejects(expireExpiredTrials(client, { now }), /db down/);
  });
});
