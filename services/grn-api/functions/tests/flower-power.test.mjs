import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { syncFlowerPowerBadges } from "../flower-power.mjs";

// In-memory stand-in for the two tables the ladder touches. Eligibility
// filtering (category, evidence status, timestamps) happens in SQL, so these
// rows represent entries that already passed it.
function fakeClient(cropRows, existingKeys = []) {
  const awards = new Map(existingKeys.map((key) => [key, null]));
  return {
    awards,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) {
        return { rows: cropRows, rowCount: cropRows.length };
      }
      if (sql.startsWith("select id from badge_award_audit")) {
        const rows = awards.has(params[1]) ? [{ id: params[1] }] : [];
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith("insert into badge_award_audit")) {
        if (awards.has(params[1])) return { rows: [], rowCount: 0 };
        awards.set(params[1], JSON.parse(params[3]));
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

const varieties = (count) =>
  Array.from({ length: count }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "c1", crop_name: "Zinnia" }));

const ALL_KEYS = ["flower_power_bronze", "flower_power_silver", "flower_power_gold"];

describe("syncFlowerPowerBadges", () => {
  for (const [count, tiers] of [[0, 0], [2, 0], [3, 1], [7, 1], [8, 2], [14, 2], [15, 3], [20, 3]]) {
    it(`qualifies ${tiers} tier(s) for ${count} varieties`, async () => {
      const result = await syncFlowerPowerBadges(fakeClient(varieties(count)), "u1");

      assert.deepEqual(result, {
        distinctVarietyCount: count,
        qualifiedBadgeKeys: ALL_KEYS.slice(0, tiers),
        awardedBadgeKeys: ALL_KEYS.slice(0, tiers),
      });
    });
  }

  it("dedupes by variety_id, then by crop and normalized name", async () => {
    const client = fakeClient([
      { variety_id: "v1", canonical_id: "c1", crop_name: "Zinnia" },
      { variety_id: "v1", canonical_id: "c1", crop_name: "My other zinnia" },
      { variety_id: null, canonical_id: "c1", crop_name: "State  Fair" },
      { variety_id: null, canonical_id: "c1", crop_name: "  state\tfair " },
      { variety_id: null, canonical_id: "c2", crop_name: "State Fair" },
      { variety_id: null, canonical_id: null, crop_name: "Mystery bloom" },
    ]);

    const result = await syncFlowerPowerBadges(client, "u1");

    assert.equal(result.distinctVarietyCount, 3);
  });

  it("records the actual variety count, not the tier threshold", async () => {
    const client = fakeClient(varieties(9));

    await syncFlowerPowerBadges(client, "u1");

    for (const key of ["flower_power_bronze", "flower_power_silver"]) {
      assert.equal(client.awards.get(key).supportingVarietyCount, 9);
      assert.equal(client.awards.get(key).proofCount, 9);
    }
  });

  it("awards only the new tier on progression and nothing on replay", async () => {
    const client = fakeClient(varieties(8), ["flower_power_bronze"]);

    const progressed = await syncFlowerPowerBadges(client, "u1");
    const replayed = await syncFlowerPowerBadges(client, "u1");

    assert.deepEqual(progressed.awardedBadgeKeys, ["flower_power_silver"]);
    assert.deepEqual(replayed.awardedBadgeKeys, []);
    assert.deepEqual(replayed.qualifiedBadgeKeys, ALL_KEYS.slice(0, 2));
    assert.equal(client.awards.size, 2);
  });

  it("does not report an award that lost an insert race", async () => {
    const client = fakeClient(varieties(3));
    const query = client.query;
    client.query = async (sql, params) =>
      sql.startsWith("insert") ? { rows: [], rowCount: 0 } : query(sql, params);

    const result = await syncFlowerPowerBadges(client, "u1");

    assert.deepEqual(result.awardedBadgeKeys, []);
  });

  it("rejects when the client fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };

    await assert.rejects(() => syncFlowerPowerBadges(client, "u1"), /connection lost/);
  });
});
