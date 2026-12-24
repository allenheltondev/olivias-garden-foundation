import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncVeggieLoverBadges } from "../veggie-lover.mjs";

function fakeClient(entries, awarded = []) {
  const inserts = [];
  return {
    inserts,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) return { rows: entries, rowCount: entries.length };
      if (sql.includes("select id from badge_award_audit")) {
        const rows = awarded.includes(params[1]) ? [{ id: "x" }] : [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("insert into badge_award_audit")) {
        inserts.push({ badgeKey: params[1], snapshot: JSON.parse(params[3]) });
        awarded.push(params[1]);
        return { rows: [], rowCount: 1 };
      }
      throw new Error("unexpected sql");
    },
  };
}

const variety = (n) => ({ id: `g${n}`, variety_id: `v${n}`, canonical_id: "c", crop_name: "Tomato" });

describe("syncVeggieLoverBadges", () => {
  it("returns empty arrays below bronze", async () => {
    const c = fakeClient([variety(1), variety(2)]);
    const r = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(r, { distinctVarietyCount: 2, qualifiedBadgeKeys: [], awardedBadgeKeys: [] });
  });

  it("dedupes by variety id and normalized canonical+name", async () => {
    const rows = [
      variety(1), variety(1), variety(2), variety(3),
      { id: "a", variety_id: null, canonical_id: "c9", crop_name: " Cherry  Tomato " },
      { id: "b", variety_id: null, canonical_id: "c9", crop_name: "cherry tomato" },
      { id: "z", variety_id: null, canonical_id: null, crop_name: "Mystery" },
    ];
    const r = await syncVeggieLoverBadges(fakeClient(rows), "u");
    assert.equal(r.distinctVarietyCount, 4);
  });

  it("awards bronze once with the actual count in the snapshot", async () => {
    const c = fakeClient([1, 2, 3, 4, 5, 6].map(variety));
    const first = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(first.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(first.awardedBadgeKeys, ["veggie_lover_bronze"]);
    assert.equal(c.inserts[0].snapshot.supportingVarietyCount, 6);
    assert.equal(c.inserts[0].snapshot.proofCount, 6);
    const second = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(second.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(c.inserts.length, 1);
  });

  it("awards all tiers in order at 25", async () => {
    const c = fakeClient(Array.from({ length: 25 }, (_, i) => variety(i)));
    const r = await syncVeggieLoverBadges(c, "u");
    assert.deepEqual(r.awardedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver", "veggie_lover_gold"]);
  });

  it("rejects on database failure", async () => {
    await assert.rejects(syncVeggieLoverBadges({ query: async () => { throw new Error("boom"); } }, "u"), /boom/);
  });
});
