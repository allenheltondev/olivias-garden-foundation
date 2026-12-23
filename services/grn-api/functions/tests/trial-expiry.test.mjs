import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { downgradeExpiredTrials, DOWNGRADE_EXPIRED_TRIALS_SQL } from "../trial-expiry.mjs";

// In-memory stand-in for the single-statement SQL: it applies the same
// conditional update and appends events only for rows it changed.
function fakeClient(users) {
  const events = [];
  return {
    users,
    events,
    async query(sql, [now, correlationId]) {
      assert.equal(sql, DOWNGRADE_EXPIRED_TRIALS_SQL);
      const rows = [];
      for (const u of users) {
        if (
          u.subscription_status === "trialing" &&
          u.tier === "pro" &&
          u.pro_expires_at && u.pro_expires_at <= now &&
          !u.deleted_at
        ) {
          u.tier = "free";
          u.subscription_status = "none";
          events.push({ user_id: u.id, event_name: "pro.trial_expired", correlationId });
          rows.push({ user_id: u.id });
        }
      }
      return { rows };
    },
  };
}

const now = new Date("2025-06-01T00:00:00Z");
const past = new Date("2025-05-01T00:00:00Z");
const future = new Date("2025-07-01T00:00:00Z");

describe("trial expiry job", () => {
  it("downgrades an expired trial and records an event", async () => {
    const c = fakeClient([{ id: "a", tier: "pro", subscription_status: "trialing", pro_expires_at: past }]);
    assert.deepEqual(await downgradeExpiredTrials(c, now, "cid"), ["a"]);
    assert.equal(c.users[0].tier, "free");
    assert.equal(c.events.length, 1);
    assert.equal(c.events[0].event_name, "pro.trial_expired");
  });

  it("leaves unexpired trials untouched", async () => {
    const c = fakeClient([{ id: "a", tier: "pro", subscription_status: "trialing", pro_expires_at: future }]);
    assert.deepEqual(await downgradeExpiredTrials(c, now, "cid"), []);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("leaves converted (active paid) growers untouched", async () => {
    const c = fakeClient([{ id: "a", tier: "pro", subscription_status: "active", pro_expires_at: past }]);
    assert.deepEqual(await downgradeExpiredTrials(c, now, "cid"), []);
    assert.equal(c.users[0].tier, "pro");
    assert.equal(c.events.length, 0);
  });

  it("is a no-op on a second run", async () => {
    const c = fakeClient([{ id: "a", tier: "pro", subscription_status: "trialing", pro_expires_at: past }]);
    await downgradeExpiredTrials(c, now, "cid");
    assert.deepEqual(await downgradeExpiredTrials(c, now, "cid2"), []);
    assert.equal(c.events.length, 1);
  });

  it("uses a conditional update guarded on trialing status and expiry", () => {
    assert.match(DOWNGRADE_EXPIRED_TRIALS_SQL, /subscription_status = 'trialing'/);
    assert.match(DOWNGRADE_EXPIRED_TRIALS_SQL, /pro_expires_at <= \$1/);
  });
});
