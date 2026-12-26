import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncVeggieLoverBadges } from "../veggie-lover.mjs";

const BRONZE = "veggie_lover_bronze";
const SILVER = "veggie_lover_silver";
const GOLD = "veggie_lover_gold";

// Stands in for Postgres: serves the eligible crop rows and records awards.
// The eligibility filters themselves live in SQL and are not exercised here.
function fakeClient(cropRows = []) {
  const awards = new Map();
  return {
    awards,
    cropRows,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) {
        return { rows: this.cropRows, rowCount: this.cropRows.length };
      }
      assert.match(sql, /insert into badge_award_audit/);
      const [, badgeKey, , snapshot] = params;
      if (awards.has(badgeKey)) return { rows: [], rowCount: 0 };
      awards.set(badgeKey, JSON.parse(snapshot));
      return { rows: [], rowCount: 1 };
    },
  };
}

const varieties = (n) =>
  Array.from({ length: n }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "tomato", crop_name: "Tomato" }));

describe("syncVeggieLoverBadges", () => {
  for (const [count, keys] of [
    [0, []],
    [4, []],
    [5, [BRONZE]],
    [11, [BRONZE]],
    [12, [BRONZE, SILVER]],
    [24, [BRONZE, SILVER]],
    [25, [BRONZE, SILVER, GOLD]],
  ]) {
    it(`awards ${keys.length} tier(s) for ${count} varieties`, async () => {
      const client = fakeClient(varieties(count));
      const result = await syncVeggieLoverBadges(client, "u1");
      assert.deepEqual(result, { distinctVarietyCount: count, qualifiedBadgeKeys: keys, awardedBadgeKeys: keys });
      assert.deepEqual([...client.awards.keys()], keys);
      for (const snapshot of client.awards.values()) {
        assert.equal(snapshot.supportingVarietyCount, count);
        assert.equal(snapshot.proofCount, count);
      }
    });
  }

  it("dedupes by variety id, then by canonical id and normalized crop name", async () => {
    const rows = [
      { variety_id: "v1", canonical_id: "tomato", crop_name: "Tomato" },
      { variety_id: "v1", canonical_id: "tomato", crop_name: "My other tomato" },
      { variety_id: null, canonical_id: "kale", crop_name: "Lacinato  Kale" },
      { variety_id: null, canonical_id: "kale", crop_name: "  lacinato\tkale " },
      { variety_id: null, canonical_id: "kale", crop_name: "Red Russian" },
      { variety_id: null, canonical_id: "chard", crop_name: "Red Russian" },
    ];
    for (const input of [rows, [...rows].reverse()]) {
      const result = await syncVeggieLoverBadges(fakeClient(input), "u1");
      assert.equal(result.distinctVarietyCount, 4);
    }
  });

  it("awards only the new tier on progression and keeps the earlier snapshot", async () => {
    const client = fakeClient(varieties(5));
    await syncVeggieLoverBadges(client, "u1");

    const again = await syncVeggieLoverBadges(client, "u1");
    assert.deepEqual(again.qualifiedBadgeKeys, [BRONZE]);
    assert.deepEqual(again.awardedBadgeKeys, []);

    client.cropRows = varieties(13);
    const upgraded = await syncVeggieLoverBadges(client, "u1");
    assert.deepEqual(upgraded.qualifiedBadgeKeys, [BRONZE, SILVER]);
    assert.deepEqual(upgraded.awardedBadgeKeys, [SILVER]);
    assert.equal(client.awards.get(BRONZE).supportingVarietyCount, 5);
    assert.equal(client.awards.get(SILVER).supportingVarietyCount, 13);
  });

  it("rejects when the database fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };
    await assert.rejects(syncVeggieLoverBadges(client, "u1"), /connection lost/);
  });
});
