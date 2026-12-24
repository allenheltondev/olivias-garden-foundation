import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncVeggieLoverBadges } from "../veggie-lover.mjs";

function fakeClient(count) {
  const awards = new Map();
  return {
    awards,
    async query(sql, params) {
      if (/insert into badge_award_audit/.test(sql)) {
        const key = params[1];
        if (awards.has(key)) return { rows: [], rowCount: 0 };
        awards.set(key, JSON.parse(params[3]));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [{ distinct_variety_count: count }], rowCount: 1 };
    },
  };
}

describe("syncVeggieLoverBadges", () => {
  it("awards nothing below bronze", async () => {
    const c = fakeClient(4);
    const r = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(r, { distinctVarietyCount: 4, qualifiedBadgeKeys: [], awardedBadgeKeys: [] });
    assert.equal(c.awards.size, 0);
  });

  it("awards all qualified tiers in order with supporting count", async () => {
    const c = fakeClient(12);
    const r = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(r.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(r.awardedBadgeKeys, r.qualifiedBadgeKeys);
    assert.equal(c.awards.get("veggie_lover_silver").supportingVarietyCount, 12);
    assert.equal(c.awards.get("veggie_lover_bronze").proofCount, 12);
  });

  it("is a no-op on re-evaluation and only awards new tiers", async () => {
    const c = fakeClient(5);
    await syncVeggieLoverBadges(c, "u");
    const again = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(again.awardedBadgeKeys, []);
    assert.deepEqual(again.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    const c2 = fakeClient(25);
    c2.awards.set("veggie_lover_bronze", {});
    const up = await syncVeggieLoverBadges(c2, "u");
    assert.deepEqual(up.awardedBadgeKeys, ["veggie_lover_silver", "veggie_lover_gold"]);
  });

  it("rejects on client failure", async () => {
    await assert.rejects(syncVeggieLoverBadges({ query: async () => { throw new Error("db"); } }, "u"));
  });
});
