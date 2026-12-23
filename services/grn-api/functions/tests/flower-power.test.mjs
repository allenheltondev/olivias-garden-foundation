import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { syncFlowerPowerBadges } from "../flower-power.mjs";
import { handler } from "../profile-derived-worker.mjs";

// Stands in for Postgres: serves the eligible library rows and keeps the awards.
// Eligibility itself (category, evidence status, timestamps) is decided in SQL.
function fakeClient(rows) {
  const awards = new Map();
  return {
    rows,
    awards,
    async query(sql, params) {
      if (sql.trimStart().startsWith("insert into badge_award_audit")) {
        const [, badgeKey, , snapshot] = params;
        if (awards.has(badgeKey)) return { rows: [], rowCount: 0 };
        awards.set(badgeKey, JSON.parse(snapshot));
        return { rows: [], rowCount: 1 };
      }
      return { rows: this.rows, rowCount: this.rows.length };
    },
  };
}

const varieties = (count) =>
  Array.from({ length: count }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "c1", crop_name: "Zinnia" }));

const BRONZE = "flower_power_bronze";
const SILVER = "flower_power_silver";
const GOLD = "flower_power_gold";

describe("syncFlowerPowerBadges", () => {
  it("dedupes by variety_id, then by canonical_id and normalized crop name", async () => {
    const rows = [
      { variety_id: "v1", canonical_id: "c1", crop_name: "Zinnia" },
      { variety_id: "v1", canonical_id: null, crop_name: "Another name" },
      { variety_id: null, canonical_id: "c1", crop_name: "  Giant   Red " },
      { variety_id: null, canonical_id: "c1", crop_name: "giant\tred" },
      { variety_id: null, canonical_id: "c2", crop_name: "Giant Red" },
    ];
    for (const ordered of [rows, [...rows].reverse()]) {
      const result = await syncFlowerPowerBadges(fakeClient(ordered), "u1");
      assert.equal(result.distinctVarietyCount, 3);
    }
  });

  for (const [count, keys] of [
    [0, []],
    [2, []],
    [3, [BRONZE]],
    [7, [BRONZE]],
    [8, [BRONZE, SILVER]],
    [14, [BRONZE, SILVER]],
    [15, [BRONZE, SILVER, GOLD]],
  ]) {
    it(`qualifies ${keys.length} tier(s) at ${count} varieties`, async () => {
      const client = fakeClient(varieties(count));
      assert.deepEqual(await syncFlowerPowerBadges(client, "u1"), {
        distinctVarietyCount: count,
        qualifiedBadgeKeys: keys,
        awardedBadgeKeys: keys,
      });
      assert.deepEqual([...client.awards.keys()], keys);
    });
  }

  it("awards only the new tier as the count grows and keeps award-time counts", async () => {
    const client = fakeClient(varieties(4));
    await syncFlowerPowerBadges(client, "u1");

    assert.deepEqual((await syncFlowerPowerBadges(client, "u1")).awardedBadgeKeys, []);

    client.rows = varieties(9);
    assert.deepEqual(await syncFlowerPowerBadges(client, "u1"), {
      distinctVarietyCount: 9,
      qualifiedBadgeKeys: [BRONZE, SILVER],
      awardedBadgeKeys: [SILVER],
    });
    assert.equal(client.awards.get(BRONZE).supportingVarietyCount, 4);
    assert.equal(client.awards.get(SILVER).supportingVarietyCount, 9);
    assert.equal(client.awards.get(SILVER).proofCount, 9);
  });

  it("rejects when the client fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };
    await assert.rejects(syncFlowerPowerBadges(client, "u1"), /connection lost/);
  });
});

describe("profile derived worker", () => {
  it("syncs Flower Power for the profile user even if a later badge query fails", async (t) => {
    const client = fakeClient(varieties(3));
    t.mock.method(console, "log", () => {});
    t.mock.method(pg.Client.prototype, "connect", async () => {});
    t.mock.method(pg.Client.prototype, "end", async () => {});
    const query = mock.method(pg.Client.prototype, "query", async (sql, params) => {
      if (sql.includes("grower_crop_library gcl") && sql.includes("'flower'")) return client.query(sql, params);
      if (sql.trimStart().startsWith("insert into badge_award_audit")) return client.query(sql, params);
      throw new Error("later query failed");
    });
    t.after(() => query.mock.restore());

    await assert.rejects(handler({ detail: { userId: "profile-user" } }), /later query failed/);
    assert.deepEqual(query.mock.calls[0].arguments[1], ["profile-user"]);
    assert.deepEqual([...client.awards.keys()], [BRONZE]);
  });
});
