import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncFlowerPowerBadges, FLOWER_POWER_TIERS } from "../flower-power.mjs";

// ── mock client factory ──────────────────────────────────────────────────────
// Simulates the SQL queries made by syncFlowerPowerBadges so we can test the
// orchestration logic (tier thresholds, idempotency, snapshot shape) without
// a live database.

function createMockClient({ distinctCount = 0, existingAwards = [] } = {}) {
  const insertedAwards = [];
  const queries = [];

  const client = {
    queries,
    insertedAwards,
    async query(sql, params) {
      queries.push({ sql, params });

      // Distinct variety count query
      if (sql.includes("distinct_variety_count")) {
        return { rows: [{ distinct_variety_count: distinctCount }], rowCount: 1 };
      }

      // Existing awards lookup
      if (sql.includes("from badge_award_audit") && sql.includes("select badge_key")) {
        return {
          rows: existingAwards.map((key) => ({ badge_key: key })),
          rowCount: existingAwards.length,
        };
      }

      // Award insert
      if (sql.includes("insert into badge_award_audit")) {
        const [userId, badgeKey, reason, snapshotJson] = params;
        insertedAwards.push({
          userId,
          badgeKey,
          reason,
          snapshot: JSON.parse(snapshotJson),
        });
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
  };

  return client;
}

// ── tier definition tests ────────────────────────────────────────────────────

describe("FLOWER_POWER_TIERS", () => {
  it("defines bronze/silver/gold in order with correct thresholds", () => {
    assert.equal(FLOWER_POWER_TIERS.length, 3);
    assert.deepEqual(
      FLOWER_POWER_TIERS.map((t) => t.badgeKey),
      ["flower_power_bronze", "flower_power_silver", "flower_power_gold"]
    );
    assert.deepEqual(
      FLOWER_POWER_TIERS.map((t) => t.threshold),
      [3, 8, 15]
    );
    assert.deepEqual(
      FLOWER_POWER_TIERS.map((t) => t.tier),
      ["bronze", "silver", "gold"]
    );
  });
});

// ── below bronze threshold ───────────────────────────────────────────────────

describe("syncFlowerPowerBadges below bronze", () => {
  it("returns empty arrays and actual count when count is 0", async () => {
    const client = createMockClient({ distinctCount: 0 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 0);
    assert.deepEqual(result.qualifiedBadgeKeys, []);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.insertedAwards.length, 0);
  });

  it("returns empty arrays and actual count when count is 2 (below bronze)", async () => {
    const client = createMockClient({ distinctCount: 2 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 2);
    assert.deepEqual(result.qualifiedBadgeKeys, []);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.insertedAwards.length, 0);
  });
});

// ── bronze tier ──────────────────────────────────────────────────────────────

describe("syncFlowerPowerBadges bronze tier", () => {
  it("awards bronze at exactly 3 varieties", async () => {
    const client = createMockClient({ distinctCount: 3 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 3);
    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze"]);
    assert.equal(client.insertedAwards.length, 1);
    assert.equal(client.insertedAwards[0].badgeKey, "flower_power_bronze");
  });

  it("awards only bronze when count is between 3 and 7", async () => {
    const client = createMockClient({ distinctCount: 5 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze"]);
    assert.equal(client.insertedAwards.length, 1);
  });

  it("includes supportingVarietyCount and proofCount in snapshot equal to distinct count", async () => {
    const client = createMockClient({ distinctCount: 4 });
    await syncFlowerPowerBadges(client, "user-1");

    assert.equal(client.insertedAwards.length, 1);
    const snapshot = client.insertedAwards[0].snapshot;
    assert.equal(snapshot.supportingVarietyCount, 4);
    assert.equal(snapshot.proofCount, 4);
    assert.equal(snapshot.badgeFamily, "variety_depth");
    assert.equal(snapshot.tier, "bronze");
  });
});

// ── silver tier ──────────────────────────────────────────────────────────────

describe("syncFlowerPowerBadges silver tier", () => {
  it("awards bronze and silver at exactly 8 varieties", async () => {
    const client = createMockClient({ distinctCount: 8 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 8);
    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
    ]);
    assert.equal(client.insertedAwards.length, 2);
  });

  it("snapshot uses actual count (8), not tier threshold, for both awards", async () => {
    const client = createMockClient({ distinctCount: 8 });
    await syncFlowerPowerBadges(client, "user-1");

    for (const award of client.insertedAwards) {
      assert.equal(award.snapshot.supportingVarietyCount, 8);
      assert.equal(award.snapshot.proofCount, 8);
    }
  });
});

// ── gold tier ────────────────────────────────────────────────────────────────

describe("syncFlowerPowerBadges gold tier", () => {
  it("awards all three tiers at 15+ varieties", async () => {
    const client = createMockClient({ distinctCount: 15 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.equal(client.insertedAwards.length, 3);
  });

  it("awards all three tiers above gold threshold with actual count in snapshots", async () => {
    const client = createMockClient({ distinctCount: 20 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 20);
    assert.equal(client.insertedAwards.length, 3);
    for (const award of client.insertedAwards) {
      assert.equal(award.snapshot.supportingVarietyCount, 20);
      assert.equal(award.snapshot.proofCount, 20);
    }
  });

  it("keys are returned in bronze/silver/gold order", async () => {
    const client = createMockClient({ distinctCount: 15 });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
  });
});

// ── idempotency / no duplicate awards ────────────────────────────────────────

describe("syncFlowerPowerBadges idempotency", () => {
  it("does not re-insert bronze when it already exists", async () => {
    const client = createMockClient({
      distinctCount: 5,
      existingAwards: ["flower_power_bronze"],
    });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.insertedAwards.length, 0);
  });

  it("awards nothing new when count qualifies only for already-awarded tiers", async () => {
    const client = createMockClient({
      distinctCount: 10,
      existingAwards: ["flower_power_bronze", "flower_power_silver"],
    });
    const result = await syncFlowerPowerBadges(client, "user-1");

    // 10 >= 8 (silver) but < 15 (gold), so only bronze+silver qualify
    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.insertedAwards.length, 0);
  });

  it("awards gold when bronze and silver exist and count reaches 15", async () => {
    const client = createMockClient({
      distinctCount: 15,
      existingAwards: ["flower_power_bronze", "flower_power_silver"],
    });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_gold"]);
    assert.equal(client.insertedAwards.length, 1);
    assert.equal(client.insertedAwards[0].badgeKey, "flower_power_gold");
    assert.equal(client.insertedAwards[0].snapshot.supportingVarietyCount, 15);
  });

  it("re-evaluating with all tiers existing is a complete no-op", async () => {
    const client = createMockClient({
      distinctCount: 20,
      existingAwards: [
        "flower_power_bronze",
        "flower_power_silver",
        "flower_power_gold",
      ],
    });
    const result = await syncFlowerPowerBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 20);
    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.insertedAwards.length, 0);
  });
});

// ── error propagation ────────────────────────────────────────────────────────

describe("syncFlowerPowerBadges error handling", () => {
  it("rejects when the count query fails", async () => {
    const client = {
      async query() {
        throw new Error("connection refused");
      },
    };
    await assert.rejects(
      () => syncFlowerPowerBadges(client, "user-1"),
      /connection refused/
    );
  });

  it("rejects when the award insert fails", async () => {
    const client = createMockClient({ distinctCount: 5 });
    const originalQuery = client.query.bind(client);
    client.query = async (sql, params) => {
      if (sql.includes("insert into badge_award_audit")) {
        throw new Error("unique constraint violated");
      }
      return originalQuery(sql, params);
    };
    await assert.rejects(
      () => syncFlowerPowerBadges(client, "user-1"),
      /unique constraint/
    );
  });
});

// ── determinism ──────────────────────────────────────────────────────────────

describe("syncFlowerPowerBadges determinism", () => {
  it("produces identical results for repeated calls with same inputs", async () => {
    const clientA = createMockClient({ distinctCount: 8 });
    const clientB = createMockClient({ distinctCount: 8 });

    const resultA = await syncFlowerPowerBadges(clientA, "user-1");
    const resultB = await syncFlowerPowerBadges(clientB, "user-1");

    assert.deepEqual(resultA, resultB);
    assert.deepEqual(
      clientA.insertedAwards.map((a) => a.badgeKey),
      clientB.insertedAwards.map((a) => a.badgeKey)
    );
  });

  it("passes userId through to all queries", async () => {
    const client = createMockClient({ distinctCount: 3 });
    await syncFlowerPowerBadges(client, "user-42");

    for (const q of client.queries) {
      assert.ok(
        q.params.includes("user-42"),
        `query missing userId param: ${q.sql.slice(0, 80)}`
      );
    }
  });
});
