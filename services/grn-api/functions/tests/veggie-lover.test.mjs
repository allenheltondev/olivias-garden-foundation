import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncVeggieLoverBadges } from "../veggie-lover.mjs";

function fakeClient(varietyKeys, existing = []) {
  const inserts = [];
  return {
    inserts,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) return { rows: varietyKeys.map((k) => ({ variety_key: k })), rowCount: varietyKeys.length };
      if (sql.includes("select badge_key from badge_award_audit")) return { rows: existing.map((k) => ({ badge_key: k })), rowCount: existing.length };
      if (sql.includes("insert into badge_award_audit")) { inserts.push(params); return { rows: [], rowCount: 1 }; }
      throw new Error("unexpected sql");
    },
  };
}
const keys = (n) => Array.from({ length: n }, (_, i) => `v:${i}`);

describe("syncVeggieLoverBadges", () => {
  it("awards nothing below bronze", async () => {
    const c = fakeClient(keys(4));
    assert.deepEqual(await syncVeggieLoverBadges(c, "u"), { distinctVarietyCount: 4, qualifiedBadgeKeys: [], awardedBadgeKeys: [] });
    assert.equal(c.inserts.length, 0);
  });

  it("dedupes keys and awards bronze with supporting count", async () => {
    const c = fakeClient([...keys(5), "v:0"]);
    const r = await syncVeggieLoverBadges(c, "u");
    assert.equal(r.distinctVarietyCount, 5);
    assert.deepEqual(r.awardedBadgeKeys, ["veggie_lover_bronze"]);
    const snap = JSON.parse(c.inserts[0][3]);
    assert.equal(snap.supportingVarietyCount, 5);
    assert.equal(snap.proofCount, 5);
  });

  it("awards only missing tiers and is a no-op when re-run", async () => {
    const c = fakeClient(keys(13), ["veggie_lover_bronze"]);
    const r = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(r.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(r.awardedBadgeKeys, ["veggie_lover_silver"]);
    assert.equal(JSON.parse(c.inserts[0][3]).supportingVarietyCount, 13);
    const again = await syncVeggieLoverBadges(fakeClient(keys(13), ["veggie_lover_bronze", "veggie_lover_silver"]), "u");
    assert.deepEqual(again.awardedBadgeKeys, []);
  });

  it("rejects on database failure", async () => {
    await assert.rejects(syncVeggieLoverBadges({ query: async () => { throw new Error("db down"); } }, "u"), /db down/);
  });
});
