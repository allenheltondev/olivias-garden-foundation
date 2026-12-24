import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { handler } from "../profile-derived-worker.mjs";
import { syncVeggieLoverBadges } from "../veggie-lover.mjs";

const BRONZE = "veggie_lover_bronze";
const SILVER = "veggie_lover_silver";
const GOLD = "veggie_lover_gold";

// Stands in for the database: serves the crop-entry rows and remembers awards.
// Which entries the SQL filters out is not exercised here.
function fakeClient(entries) {
  const awards = new Map();
  return {
    entries,
    awards,
    async query(sql, params) {
      if (sql.trimStart().startsWith("select")) return { rows: this.entries, rowCount: this.entries.length };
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
  for (const [count, expected] of [
    [0, []],
    [4, []],
    [5, [BRONZE]],
    [11, [BRONZE]],
    [12, [BRONZE, SILVER]],
    [24, [BRONZE, SILVER]],
    [25, [BRONZE, SILVER, GOLD]],
  ]) {
    it(`qualifies ${expected.length} tier(s) at ${count} varieties`, async () => {
      const result = await syncVeggieLoverBadges(fakeClient(varieties(count)), "u1");
      assert.deepEqual(result, { distinctVarietyCount: count, qualifiedBadgeKeys: expected, awardedBadgeKeys: expected });
    });
  }

  it("dedupes by variety, else by canonical crop and normalized name", async () => {
    const client = fakeClient([
      { variety_id: "v1", canonical_id: "tomato", crop_name: "Roma" },
      { variety_id: "v1", canonical_id: "tomato", crop_name: "My Roma" },
      { variety_id: null, canonical_id: "tomato", crop_name: "  Green   Zebra " },
      { variety_id: null, canonical_id: "tomato", crop_name: "green\tzebra" },
      { variety_id: null, canonical_id: "tomato", crop_name: "Brandywine" },
      { variety_id: null, canonical_id: "pepper", crop_name: "Brandywine" },
    ]);
    const result = await syncVeggieLoverBadges(client, "u1");
    assert.equal(result.distinctVarietyCount, 4);
  });

  it("awards only the new tier as the count grows, and nothing on re-evaluation", async () => {
    const client = fakeClient(varieties(5));
    await syncVeggieLoverBadges(client, "u1");

    client.entries = varieties(13);
    const promoted = await syncVeggieLoverBadges(client, "u1");
    assert.deepEqual(promoted.qualifiedBadgeKeys, [BRONZE, SILVER]);
    assert.deepEqual(promoted.awardedBadgeKeys, [SILVER]);

    const again = await syncVeggieLoverBadges(client, "u1");
    assert.deepEqual(again.awardedBadgeKeys, []);
    assert.equal(client.awards.size, 2);
  });

  it("records the actual variety count, not the threshold", async () => {
    const client = fakeClient(varieties(14));
    await syncVeggieLoverBadges(client, "u1");
    for (const snapshot of client.awards.values()) {
      assert.equal(snapshot.supportingVarietyCount, 14);
      assert.equal(snapshot.proofCount, 14);
    }
  });

  it("rejects when the database fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };
    await assert.rejects(syncVeggieLoverBadges(client, "u1"), /connection lost/);
  });
});

describe("profile-derived worker", () => {
  it("syncs Veggie Lover badges for the profile user", async (t) => {
    t.after(() => mock.restoreAll());
    t.mock.method(console, "log", () => {});
    mock.method(pg.Client.prototype, "connect", async () => {});
    mock.method(pg.Client.prototype, "end", async () => {});
    const db = fakeClient(varieties(5));
    // Stop the refresh at the first query that is not part of the ladder.
    mock.method(pg.Client.prototype, "query", async (sql, params) => {
      if (/veggie_lover|crop_varieties cv on cv.id = gcl.variety_id/.test(`${sql} ${params}`)) return db.query(sql, params);
      throw new Error("next badge family");
    });

    await assert.rejects(handler({ detail: { userId: "u1" } }), /next badge family/);
    assert.deepEqual([...db.awards.keys()], [BRONZE]);
  });
});
