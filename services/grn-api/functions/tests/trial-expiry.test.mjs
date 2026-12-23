import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expireExpiredTrials } from "../trial-expiry.mjs";

// In-memory fake that interprets the job's single statement semantically.
function makeClient(users) {
  const events = [];
  return {
    users,
    events,
    async query(sql, [asOf, correlationId]) {
      assert.match(sql, /update users/);
      assert.match(sql, /insert into pro_analytics_events/);
      const cutoff = new Date(asOf);
      const rows = [];
      for (const u of users) {
        if (
          u.tier === "pro" && u.subscription_status === "trialing" &&
          u.pro_expires_at && new Date(u.pro_expires_at) <= cutoff && !u.deleted_at
        ) {
          u.tier = "free";
          u.subscription_status = "none";
          u.pro_expires_at = null;
          events.push({ user_id: u.id, event_name: "subscription.trial_expired", event_source: "trial_expiry_job", correlationId });
          rows.push({ id: u.id });
        }
      }
      return { rows, rowCount: rows.length };
    },
  };
}

const NOW = "2025-06-01T00:00:00.000Z";
const user = (id, o = {}) => ({
  id, tier: "pro", subscription_status: "trialing",
  pro_expires_at: "2025-05-01T00:00:00Z", deleted_at: null, ...o,
});

describe("expireExpiredTrials", () => {
  it("downgrades an expired trial and records one event", async () => {
    const c = makeClient([user("u1")]);
    const r = await expireExpiredTrials(c, { now: new Date(NOW), correlationId: "c1" });
    assert.deepEqual(r, { downgradedCount: 1, downgradedUserIds: ["u1"], asOf: NOW });
    assert.equal(c.users[0].tier, "free");
    assert.equal(c.users[0].subscription_status, "none");
    assert.equal(c.users[0].pro_expires_at, null);
    assert.equal(c.events.length, 1);
    assert.equal(c.events[0].event_source, "trial_expiry_job");
  });

  it("leaves unexpired trials untouched", async () => {
    const c = makeClient([user("u1", { pro_expires_at: "2025-07-01T00:00:00Z" })]);
    const r = await expireExpiredTrials(c, { now: NOW });
    assert.equal(r.downgradedCount, 0);
    assert.deepEqual(r.downgradedUserIds, []);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("leaves converted (active paid) growers untouched", async () => {
    const c = makeClient([user("u1", { subscription_status: "active" })]);
    const r = await expireExpiredTrials(c, { now: NOW });
    assert.equal(r.downgradedCount, 0);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("second run is a no-op", async () => {
    const c = makeClient([user("u1"), user("u2")]);
    const first = await expireExpiredTrials(c, { now: NOW });
    const second = await expireExpiredTrials(c, { now: NOW });
    assert.equal(first.downgradedCount, 2);
    assert.equal(second.downgradedCount, 0);
    assert.equal(c.events.length, 2);
  });

  it("rejects on client failure", async () => {
    const client = { query: async () => { throw new Error("db down"); } };
    await assert.rejects(expireExpiredTrials(client, { now: NOW }), /db down/);
  });

  it("sends eligibility conditions in the UPDATE itself", async () => {
    let sql;
    await expireExpiredTrials({ query: async (s) => { sql = s; return { rows: [], rowCount: 0 }; } }, { now: NOW });
    for (const frag of ["tier = 'pro'", "subscription_status = 'trialing'", "pro_expires_at <= ", "deleted_at is null"]) {
      assert.ok(sql.includes(frag), frag);
    }
  });
});
