import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncFlowerPowerBadges } from "../flower-power.mjs";

function makeClient(proofRows, existing = new Set()) {
  const inserts = [];
  return {
    inserts,
    async query(sql, params) {
      if (/insert into badge_award_audit/.test(sql)) {
        const key = params[1];
        if (existing.has(key)) return { rows: [], rowCount: 0 };
        existing.add(key);
        inserts.push({ key, snapshot: JSON.parse(params[3]) });
        return { rows: [], rowCount: 1 };
      }
      return { rows: proofRows, rowCount: proofRows.length };
    },
  };
}

const varieties = (n) => Array.from({ length: n }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "c", crop_name: "Zinnia" }));

describe("syncFlowerPowerBadges", () => {
  it("awards nothing below bronze", async () => {
    const c = makeClient(varieties(2));
    assert.deepEqual(await syncFlowerPowerBadges(c, "u"), { distinctVarietyCount: 2, qualifiedBadgeKeys: [], awardedBadgeKeys: [] });
  });

  it("dedupes by variety_id and by normalized canonical fallback", async () => {
    const rows = [
      ...varieties(2), ...varieties(2),
      { variety_id: null, canonical_id: "c1", crop_name: "  Sun  Flower " },
      { variety_id: null, canonical_id: "c1", crop_name: "sun flower" },
      { variety_id: null, canonical_id: null, crop_name: "unlinked" },
    ];
    const r = await syncFlowerPowerBadges(makeClient(rows), "u");
    assert.equal(r.distinctVarietyCount, 3);
    assert.deepEqual(r.awardedBadgeKeys, ["flower_power_bronze"]);
  });

  it("awards all qualified tiers with supporting count snapshot", async () => {
    const c = makeClient(varieties(9));
    const r = await syncFlowerPowerBadges(c, "u");
    assert.deepEqual(r.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(r.awardedBadgeKeys, r.qualifiedBadgeKeys);
    for (const i of c.inserts) {
      assert.equal(i.snapshot.supportingVarietyCount, 9);
      assert.equal(i.snapshot.proofCount, 9);
    }
  });

  it("is a no-op for existing awards and awards only the new tier", async () => {
    const existing = new Set(["flower_power_bronze"]);
    const r = await syncFlowerPowerBadges(makeClient(varieties(8), existing), "u");
    assert.deepEqual(r.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(r.awardedBadgeKeys, ["flower_power_silver"]);
    const again = await syncFlowerPowerBadges(makeClient(varieties(8), existing), "u");
    assert.deepEqual(again.awardedBadgeKeys, []);
  });

  it("rejects on client failure", async () => {
    await assert.rejects(syncFlowerPowerBadges({ query: async () => { throw new Error("db"); } }, "u"), /db/);
  });
});
