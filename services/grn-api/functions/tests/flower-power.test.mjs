import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncFlowerPowerBadges } from "../flower-power.mjs";

function fakeClient(varietyKeys, existing = []) {
  const awards = new Set(existing);
  const inserts = [];
  return {
    inserts,
    async query(sql, params) {
      if (/insert into badge_award_audit/.test(sql)) {
        const [, key, , snapshot] = params;
        if (awards.has(key)) return { rows: [], rowCount: 0 };
        awards.add(key);
        inserts.push({ key, snapshot: JSON.parse(snapshot) });
        return { rows: [{ id: key }], rowCount: 1 };
      }
      return { rows: varietyKeys.map((variety_key) => ({ variety_key })), rowCount: varietyKeys.length };
    },
  };
}

const keys = (n) => Array.from({ length: n }, (_, i) => `v:${i}`);

describe("syncFlowerPowerBadges", () => {
  it("awards nothing below bronze", async () => {
    const c = fakeClient(keys(2));
    assert.deepEqual(await syncFlowerPowerBadges(c, "u"), {
      distinctVarietyCount: 2, qualifiedBadgeKeys: [], awardedBadgeKeys: [],
    });
  });

  it("dedupes keys and awards bronze with the actual count", async () => {
    const c = fakeClient([...keys(4), "v:1"]);
    const r = await syncFlowerPowerBadges(c, "u");
    assert.equal(r.distinctVarietyCount, 4);
    assert.deepEqual(r.awardedBadgeKeys, ["flower_power_bronze"]);
    assert.equal(c.inserts[0].snapshot.supportingVarietyCount, 4);
    assert.equal(c.inserts[0].snapshot.proofCount, 4);
  });

  it("awards every qualified tier in order at 15", async () => {
    const r = await syncFlowerPowerBadges(fakeClient(keys(15)), "u");
    assert.deepEqual(r.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver", "flower_power_gold"]);
    assert.deepEqual(r.awardedBadgeKeys, r.qualifiedBadgeKeys);
  });

  it("re-evaluation is a no-op for existing awards", async () => {
    const c = fakeClient(keys(9), ["flower_power_bronze"]);
    const r = await syncFlowerPowerBadges(c, "u");
    assert.deepEqual(r.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(r.awardedBadgeKeys, ["flower_power_silver"]);
    const again = await syncFlowerPowerBadges(c, "u");
    assert.deepEqual(again.awardedBadgeKeys, []);
  });

  it("rejects on client failure", async () => {
    await assert.rejects(syncFlowerPowerBadges({ query: async () => { throw new Error("db"); } }, "u"), /db/);
  });
});
