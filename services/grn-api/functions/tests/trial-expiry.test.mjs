import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// In-memory client emulating the single-statement conditional update + event insert.
function fakeClient(users) {
  const events = [];
  return {
    users,
    events,
    async query(sql, [asOf, correlationId]) {
      assert.match(sql, /update users/);
      assert.match(sql, /subscription_status = 'trialing'/);
      assert.match(sql, /insert into pro_analytics_events/);
      const cutoff = new Date(asOf).getTime();
      const hit = users.filter(
        (u) =>
          u.tier === "pro" &&
          u.subscription_status === "trialing" &&
          u.pro_expires_at &&
          new Date(u.pro_expires_at).getTime() <= cutoff &&
          !u.deleted_at
      );
      for (const u of hit) {
        u.tier = "free";
        u.subscription_status = "none";
        u.pro_expires_at = null;
        events.push({ user_id: u.id, event_name: "subscription.trial_expired", event_source: "trial_expiry_job", correlationId });
      }
      return { rows: hit.map((u) => ({ user_id: u.id })), rowCount: hit.length };
    },
  };
}

const NOW = "2025-06-01T00:00:00.000Z";
const mk = (id, over) => ({ id, tier: "pro", subscription_status: "trialing", pro_expires_at: "2025-05-31T00:00:00Z", deleted_at: null, ...over });

describe("expireExpiredTrials", () => {
  it("downgrades an expired trial and records one event", async () => {
    const c = fakeClient([mk("u1")]);
    const r = await expireExpiredTrials(c, { now: new Date(NOW), correlationId: "cid" });
    assert.deepEqual(r, { downgradedCount: 1, downgradedUserIds: ["u1"], asOf: NOW });
    assert.equal(c.users[0].tier, "free");
    assert.equal(c.users[0].subscription_status, "none");
    assert.equal(c.users[0].pro_expires_at, null);
    assert.equal(c.events.length, 1);
    assert.equal(c.events[0].event_source, "trial_expiry_job");
  });

  it("leaves unexpired trials untouched", async () => {
    const c = fakeClient([mk("u1", { pro_expires_at: "2025-06-02T00:00:00Z" })]);
    const r = await expireExpiredTrials(c, { now: NOW });
    assert.equal(r.downgradedCount, 0);
    assert.deepEqual(r.downgradedUserIds, []);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("leaves converted (active paid) growers untouched", async () => {
    const c = fakeClient([mk("u1", { subscription_status: "active" })]);
    const r = await expireExpiredTrials(c, { now: NOW });
    assert.equal(r.downgradedCount, 0);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("is a no-op on a second run", async () => {
    const c = fakeClient([mk("u1"), mk("u2")]);
    await expireExpiredTrials(c, { now: NOW });
    const r = await expireExpiredTrials(c, { now: NOW });
    assert.equal(r.downgradedCount, 0);
    assert.equal(c.events.length, 2);
  });

  it("rejects when the client fails", async () => {
    const c = { query: async () => { throw new Error("db down"); } };
    await assert.rejects(expireExpiredTrials(c, { now: NOW }), /db down/);
  });
});
