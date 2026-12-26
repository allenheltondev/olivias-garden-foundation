import { describe, it } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { syncFlowerPowerBadges } from "../flower-power.mjs";
import { handler } from "../profile-derived-worker.mjs";

const USER_ID = "11111111-1111-1111-1111-111111111111";

function varieties(count) {
  return Array.from({ length: count }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "c1", crop_name: "Zinnia" }));
}

// Stands in for the database: serves the eligible-entry rows and keeps awards.
function fakeClient(entries, { awards = new Map(), insertRowCount = 1 } = {}) {
  return {
    awards,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) return { rows: entries, rowCount: entries.length };
      if (sql.startsWith("select id from badge_award_audit")) {
        const rows = awards.has(params[1]) ? [{ id: params[1] }] : [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("insert into badge_award_audit")) {
        if (insertRowCount > 0) {
          assert.ok(!awards.has(params[1]), `duplicate insert for ${params[1]}`);
          awards.set(params[1], JSON.parse(params[3]));
        }
        return { rows: [], rowCount: insertRowCount };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

describe("syncFlowerPowerBadges counting", () => {
  it("counts a variety once however many entries share its variety id", async () => {
    const client = fakeClient([
      { variety_id: "v1", canonical_id: "c1", crop_name: "Zinnia" },
      { variety_id: "v1", canonical_id: null, crop_name: "My zinnia" },
      { variety_id: "v2", canonical_id: "c1", crop_name: "Zinnia" },
    ]);

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.equal(result.distinctVarietyCount, 2);
  });

  it("falls back to catalog crop plus normalized name without a variety id", async () => {
    const client = fakeClient([
      { variety_id: null, canonical_id: "c1", crop_name: "Giant  Dahlia" },
      { variety_id: null, canonical_id: "c1", crop_name: "  giant\tdahlia " },
      { variety_id: null, canonical_id: "c2", crop_name: "giant dahlia" },
      { variety_id: null, canonical_id: "c1", crop_name: "Pompon Dahlia" },
    ]);

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.equal(result.distinctVarietyCount, 3);
  });
});

describe("syncFlowerPowerBadges tiers", () => {
  const cases = [
    [0, []],
    [2, []],
    [3, ["flower_power_bronze"]],
    [7, ["flower_power_bronze"]],
    [8, ["flower_power_bronze", "flower_power_silver"]],
    [14, ["flower_power_bronze", "flower_power_silver"]],
    [15, ["flower_power_bronze", "flower_power_silver", "flower_power_gold"]],
  ];

  for (const [count, keys] of cases) {
    it(`${count} varieties qualify for ${keys.length} tier(s)`, async () => {
      const client = fakeClient(varieties(count));

      const result = await syncFlowerPowerBadges(client, USER_ID);

      assert.deepEqual(result, { distinctVarietyCount: count, qualifiedBadgeKeys: keys, awardedBadgeKeys: keys });
      for (const key of keys) {
        const snapshot = client.awards.get(key);
        assert.equal(snapshot.supportingVarietyCount, count);
        assert.equal(snapshot.proofCount, count);
      }
    });
  }

  it("awards only the new tier on progression and nothing on replay", async () => {
    const awards = new Map();
    await syncFlowerPowerBadges(fakeClient(varieties(3), { awards }), USER_ID);

    const progressed = await syncFlowerPowerBadges(fakeClient(varieties(8), { awards }), USER_ID);
    assert.deepEqual(progressed.awardedBadgeKeys, ["flower_power_silver"]);
    assert.equal(awards.get("flower_power_bronze").supportingVarietyCount, 3);

    const replay = await syncFlowerPowerBadges(fakeClient(varieties(8), { awards }), USER_ID);
    assert.deepEqual(replay.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(replay.awardedBadgeKeys, []);
  });

  it("does not report an award that a concurrent refresh inserted first", async () => {
    const client = fakeClient(varieties(3), { insertRowCount: 0 });

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.deepEqual(result.awardedBadgeKeys, []);
  });

  it("rejects when the database fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };

    await assert.rejects(syncFlowerPowerBadges(client, USER_ID), /connection lost/);
  });
});

describe("profile derived worker", () => {
  it("evaluates Flower Power for the profile user during badge sync", async (t) => {
    const flowerQueries = [];
    t.mock.method(pg.Client.prototype, "connect", async () => {});
    t.mock.method(pg.Client.prototype, "end", async () => {});
    t.mock.method(pg.Client.prototype, "query", async (sql, params) => {
      if (sql.includes("lower(trim(cr.category)) = 'flower'")) {
        flowerQueries.push(params);
        return { rows: [], rowCount: 0 };
      }
      // Every other query in the refresh gets one row of zeroes.
      const zeroes = {
        completed_grows: 0, successful_harvests: 0, active_days_last_90: 0, seasonal_consistency: 0,
        variety_breadth: 0, badge_credibility: 0, diversity: 0, active_quarters: 0, completed_shares: 0,
        total_claims: 0, avg_trust: 0, completed_count: 0, disrupted_count: 0, total_count: 0,
        weight_volume: 0, herb_count: 0, pollinator_count: 0, water_wise_count: 0, compost_count: 0,
        spring_count: 0, fall_count: 0,
      };
      return { rows: sql.startsWith("select id from badge_award_audit") ? [] : [zeroes], rowCount: 0 };
    });
    t.mock.method(console, "log", () => {});

    const response = await handler({ "detail-type": "user.profile.updated", detail: { userId: USER_ID } });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(flowerQueries, [[USER_ID]]);
  });

  it("evaluates Flower Power even when a later badge query fails", async (t) => {
    const flowerQueries = [];
    t.mock.method(pg.Client.prototype, "connect", async () => {});
    t.mock.method(pg.Client.prototype, "end", async () => {});
    t.mock.method(pg.Client.prototype, "query", async (sql, params) => {
      if (!sql.includes("lower(trim(cr.category)) = 'flower'")) throw new Error("later query failed");
      flowerQueries.push(params);
      return { rows: [], rowCount: 0 };
    });
    t.mock.method(console, "log", () => {});

    await assert.rejects(handler({ detail: { userId: USER_ID } }), /later query failed/);
    assert.deepEqual(flowerQueries, [[USER_ID]]);
  });
});
