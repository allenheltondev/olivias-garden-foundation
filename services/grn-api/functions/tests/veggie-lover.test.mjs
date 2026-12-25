import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { handler } from "../profile-derived-worker.mjs";
import { syncVeggieLoverBadges } from "../veggie-lover.mjs";

const BRONZE = "veggie_lover_bronze";
const SILVER = "veggie_lover_silver";
const GOLD = "veggie_lover_gold";

// Stands in for the database: the evidence query returns `rows`, awards are kept in memory.
function fakeClient(rows) {
  const awards = new Map();
  return {
    awards,
    rows,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) return { rows: this.rows, rowCount: this.rows.length };
      if (sql.startsWith("select id from badge_award_audit")) {
        const found = awards.has(params[1]) ? [{ id: params[1] }] : [];
        return { rows: found, rowCount: found.length };
      }
      if (sql.startsWith("insert into badge_award_audit")) {
        awards.set(params[1], JSON.parse(params[3]));
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

function varieties(count) {
  return Array.from({ length: count }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "c", crop_name: "Tomato" }));
}

describe("syncVeggieLoverBadges", () => {
  it("counts distinct varieties by variety id, then crop and normalized name", async () => {
    const rows = [
      { variety_id: "v1", canonical_id: "c1", crop_name: "Tomato" },
      { variety_id: "v1", canonical_id: "c1", crop_name: "Renamed tomato" },
      { variety_id: null, canonical_id: "c1", crop_name: "  Sun   Gold " },
      { variety_id: null, canonical_id: "c1", crop_name: "sun gold" },
      { variety_id: null, canonical_id: "c2", crop_name: "sun gold" },
    ];

    const forward = await syncVeggieLoverBadges(fakeClient(rows), "u1");
    const reversed = await syncVeggieLoverBadges(fakeClient([...rows].reverse()), "u1");

    assert.equal(forward.distinctVarietyCount, 3);
    assert.deepEqual(reversed, forward);
  });

  it("applies the 5/12/25 thresholds in bronze, silver, gold order", async () => {
    const cases = [
      [0, []],
      [4, []],
      [5, [BRONZE]],
      [11, [BRONZE]],
      [12, [BRONZE, SILVER]],
      [24, [BRONZE, SILVER]],
      [25, [BRONZE, SILVER, GOLD]],
    ];
    for (const [count, keys] of cases) {
      const result = await syncVeggieLoverBadges(fakeClient(varieties(count)), "u1");
      assert.deepEqual(result, { distinctVarietyCount: count, qualifiedBadgeKeys: keys, awardedBadgeKeys: keys });
    }
  });

  it("awards each tier once and records the count at award time", async () => {
    const client = fakeClient(varieties(6));
    await syncVeggieLoverBadges(client, "u1");

    const again = await syncVeggieLoverBadges(client, "u1");
    assert.deepEqual(again.qualifiedBadgeKeys, [BRONZE]);
    assert.deepEqual(again.awardedBadgeKeys, []);

    client.rows = varieties(13);
    const progressed = await syncVeggieLoverBadges(client, "u1");
    assert.deepEqual(progressed.awardedBadgeKeys, [SILVER]);
    assert.equal(client.awards.get(BRONZE).supportingVarietyCount, 6);
    assert.equal(client.awards.get(SILVER).supportingVarietyCount, 13);
    assert.equal(client.awards.get(SILVER).proofCount, 13);
  });

  it("does not report an award that lost an insert race", async () => {
    const client = {
      async query(sql) {
        if (sql.includes("from grower_crop_library")) return { rows: varieties(5), rowCount: 5 };
        return { rows: [], rowCount: 0 };
      },
    };

    const result = await syncVeggieLoverBadges(client, "u1");

    assert.deepEqual(result.awardedBadgeKeys, []);
  });

  it("rejects when the database fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };

    await assert.rejects(syncVeggieLoverBadges(client, "u1"), /connection lost/);
  });
});

describe("profile derived worker", () => {
  it("syncs Veggie Lover for the profile user before the other badge queries", async (t) => {
    const fake = fakeClient(varieties(5));
    t.after(() => mock.restoreAll());
    mock.method(console, "log", () => {});
    mock.method(pg.Client.prototype, "connect", async () => {});
    mock.method(pg.Client.prototype, "end", async () => {});
    mock.method(pg.Client.prototype, "query", async (sql, params) => {
      if (sql.includes("cr.category = 'vegetable'")) assert.deepEqual(params, ["u1"]);
      else if (!sql.includes("badge_award_audit") || !params?.[1]?.startsWith("veggie_lover_")) {
        throw new Error("later badge query failed");
      }
      return fake.query(sql, params);
    });

    await assert.rejects(handler({ detail: { userId: "u1" } }), /later badge query failed/);

    assert.deepEqual([...fake.awards.keys()], [BRONZE]);
  });
});
