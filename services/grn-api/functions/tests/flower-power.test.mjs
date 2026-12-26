import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { syncFlowerPowerBadges } from "../flower-power.mjs";
import { handler } from "../profile-derived-worker.mjs";

// Fake client: `entries` are the rows the qualification query returns (the SQL
// does the category/evidence filtering); awards are kept like the audit table.
function fakeClient(entries, existingKeys = []) {
  const awards = new Map(existingKeys.map((key) => [key, null]));
  return {
    awards,
    async query(sql, params) {
      if (sql.includes("from grower_crop_library")) return { rows: entries, rowCount: entries.length };
      assert.match(sql, /insert into badge_award_audit/);
      const [, badgeKey, , snapshot] = params;
      if (awards.has(badgeKey)) return { rows: [], rowCount: 0 };
      awards.set(badgeKey, JSON.parse(snapshot));
      return { rows: [], rowCount: 1 };
    },
  };
}

const varieties = (count) =>
  Array.from({ length: count }, (_, i) => ({ variety_id: `v${i}`, canonical_id: "rose", crop_name: "Rose" }));

const ALL_KEYS = ["flower_power_bronze", "flower_power_silver", "flower_power_gold"];

describe("syncFlowerPowerBadges", () => {
  for (const [count, tiers] of [[0, 0], [2, 0], [3, 1], [7, 1], [8, 2], [14, 2], [15, 3], [20, 3]]) {
    it(`qualifies ${tiers} tier(s) for ${count} varieties`, async () => {
      const client = fakeClient(varieties(count));
      const result = await syncFlowerPowerBadges(client, "u1");

      assert.deepEqual(result, {
        distinctVarietyCount: count,
        qualifiedBadgeKeys: ALL_KEYS.slice(0, tiers),
        awardedBadgeKeys: ALL_KEYS.slice(0, tiers),
      });
      for (const snapshot of client.awards.values()) {
        assert.equal(snapshot.supportingVarietyCount, count);
        assert.equal(snapshot.proofCount, count);
      }
    });
  }

  it("dedupes by variety_id, else canonical_id plus normalized crop_name", async () => {
    const entries = [
      { variety_id: "v1", canonical_id: "rose", crop_name: "Peace Rose" },
      { variety_id: "v1", canonical_id: "rose", crop_name: "Another name" },
      { variety_id: null, canonical_id: "tulip", crop_name: "Queen  of\tNight" },
      { variety_id: null, canonical_id: "tulip", crop_name: "  queen of night " },
      { variety_id: null, canonical_id: "iris", crop_name: "Queen of Night" },
    ];

    const forward = await syncFlowerPowerBadges(fakeClient(entries), "u1");
    const reversed = await syncFlowerPowerBadges(fakeClient([...entries].reverse()), "u1");

    assert.equal(forward.distinctVarietyCount, 3);
    assert.deepEqual(reversed, forward);
  });

  it("is a no-op for existing awards and only reports new tiers", async () => {
    const client = fakeClient(varieties(8), ["flower_power_bronze"]);

    const first = await syncFlowerPowerBadges(client, "u1");
    assert.deepEqual(first.awardedBadgeKeys, ["flower_power_silver"]);
    assert.deepEqual(first.qualifiedBadgeKeys, ALL_KEYS.slice(0, 2));

    const second = await syncFlowerPowerBadges(client, "u1");
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(client.awards.size, 2);
  });

  it("rejects when the database fails", async () => {
    const client = { query: async () => { throw new Error("connection lost"); } };
    await assert.rejects(syncFlowerPowerBadges(client, "u1"), /connection lost/);
  });
});

describe("profile-derived worker", () => {
  it("syncs Flower Power badges for the profile user", async (t) => {
    const calls = [];
    mock.method(pg.Client.prototype, "connect", async () => {});
    mock.method(pg.Client.prototype, "end", async () => {});
    mock.method(pg.Client.prototype, "query", async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("left join crop_varieties cv on cv.id = gcl.variety_id")) {
        return { rows: varieties(3), rowCount: 3 };
      }
      // One zero-valued row satisfies every other derived computation.
      const zeros = {
        completed_grows: 0, successful_harvests: 0, active_days_last_90: 0, seasonal_consistency: 0,
        variety_breadth: 0, badge_credibility: 0, avg_trust: 0,
      };
      return { rows: [zeros], rowCount: 1 };
    });
    t.mock.method(console, "log", () => {});
    t.after(() => mock.restoreAll());

    await handler({ "detail-type": "user.profile.updated", detail: { userId: "u1" } });

    const award = calls.find((c) => c.params?.[1] === "flower_power_bronze");
    assert.ok(award, "expected a flower_power_bronze insert");
    assert.equal(award.params[0], "u1");
  });
});
