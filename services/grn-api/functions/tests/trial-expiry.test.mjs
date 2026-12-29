import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// In-memory client emulating the single atomic statement's semantics.
function fakeClient(users) {
  const events = [];
  return {
    users,
    events,
    async query(sql, [asOf, correlationId]) {
      assert.match(sql, /update users/);
      assert.match(sql, /subscription_status = 'trialing'/);
      const at = new Date(asOf);
      const hit = users.filter(
        (u) => u.tier === "pro" && u.subscription_status === "trialing" && u.pro_expires_at &&
          new Date(u.pro_expires_at) <= at && !u.deleted_at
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

const now = new Date("2025-06-01T00:00:00Z");
const mk = (id, over) => ({ id, tier: "pro", subscription_status: "trialing", pro_expires_at: "2025-05-31T00:00:00Z", deleted_at: null, ...over });

describe("expireExpiredTrials", () => {
  it("downgrades expired trial and records one event", async () => {
    const c = fakeClient([mk("a")]);
    const r = await expireExpiredTrials(c, { now, correlationId: "cid" });
    assert.deepEqual(r, { downgradedCount: 1, downgradedUserIds: ["a"], asOf: now.toISOString() });
    assert.equal(c.users[0].tier, "free");
    assert.equal(c.users[0].subscription_status, "none");
    assert.equal(c.users[0].pro_expires_at, null);
    assert.equal(c.events.length, 1);
    assert.equal(c.events[0].event_source, "trial_expiry_job");
  });

  it("leaves unexpired trial untouched", async () => {
    const c = fakeClient([mk("a", { pro_expires_at: "2025-06-02T00:00:00Z" })]);
    const r = await expireExpiredTrials(c, { now });
    assert.equal(r.downgradedCount, 0);
    assert.deepEqual(r.downgradedUserIds, []);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("leaves converted (active paid) users untouched", async () => {
    const c = fakeClient([mk("a", { subscription_status: "active" })]);
    const r = await expireExpiredTrials(c, { now });
    assert.equal(r.downgradedCount, 0);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("double run is a no-op", async () => {
    const c = fakeClient([mk("a"), mk("b")]);
    await expireExpiredTrials(c, { now });
    const r = await expireExpiredTrials(c, { now });
    assert.equal(r.downgradedCount, 0);
    assert.equal(c.events.length, 2);
  });

  it("rejects on client failure", async () => {
    await assert.rejects(
      expireExpiredTrials({ query: async () => { throw new Error("db down"); } }, { now }),
      /db down/
    );
  });
});
