import assert from "node:assert/strict";
import test from "node:test";
import { syncFlowerPowerBadges } from "../flower-power.mjs";

function fakeClient(proofRows, existing = []) {
  const inserts = [];
  const have = new Set(existing);
  return {
    inserts,
    query: async (sql, params) => {
      if (sql.includes("from grower_crop_library")) return { rows: proofRows, rowCount: proofRows.length };
      if (sql.startsWith("select badge_key")) {
        return { rows: [...have].map((badge_key) => ({ badge_key })), rowCount: have.size };
      }
      inserts.push({ key: params[1], snapshot: JSON.parse(params[3]) });
      have.add(params[1]);
      return { rows: [], rowCount: 1 };
    },
  };
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "c", crop_name: "Rose" }));

test("below bronze awards nothing and reports the count", async () => {
  const c = fakeClient(rows(2));
  assert.deepEqual(await syncFlowerPowerBadges(c, "u"), { distinctVarietyCount: 2, qualifiedBadgeKeys: [], awardedBadgeKeys: [] });
  assert.equal(c.inserts.length, 0);
});

test("dedupes by variety_id and by normalized canonical+name fallback", async () => {
  const c = fakeClient([
    { variety_id: "v1", canonical_id: "c", crop_name: "A" },
    { variety_id: "v1", canonical_id: "c", crop_name: "B" },
    { variety_id: null, canonical_id: "c", crop_name: "  Sun   Flower " },
    { variety_id: null, canonical_id: "c", crop_name: "sun flower" },
    { variety_id: null, canonical_id: null, crop_name: "x" },
  ]);
  assert.equal((await syncFlowerPowerBadges(c, "u")).distinctVarietyCount, 2);
});

test("awards every qualified tier once with the actual count in the snapshot", async () => {
  const c = fakeClient(rows(9));
  const r = await syncFlowerPowerBadges(c, "u");
  assert.deepEqual(r.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
  assert.deepEqual(r.awardedBadgeKeys, r.qualifiedBadgeKeys);
  for (const i of c.inserts) assert.deepEqual([i.snapshot.supportingVarietyCount, i.snapshot.proofCount], [9, 9]);
  const again = await syncFlowerPowerBadges(c, "u");
  assert.deepEqual(again.awardedBadgeKeys, []);
  assert.equal(c.inserts.length, 2);
});

test("progression awards only the new tier", async () => {
  const c = fakeClient(rows(15), ["flower_power_bronze"]);
  const r = await syncFlowerPowerBadges(c, "u");
  assert.deepEqual(r.awardedBadgeKeys, ["flower_power_silver", "flower_power_gold"]);
});

test("database errors reject", async () => {
  await assert.rejects(syncFlowerPowerBadges({ query: async () => { throw new Error("boom"); } }, "u"), /boom/);
});
