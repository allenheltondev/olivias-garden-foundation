import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  VEGGIE_LOVER_TIERS,
  countDistinctVarieties,
  normalizeCropName,
  syncVeggieLoverBadges,
  varietyDedupeKey,
} from "../veggie-lover.mjs";

// ── fake client ──────────────────────────────────────────────────────────────
// Emulates the two badge_award_audit access patterns (select-existing and
// insert) with in-memory state, and returns canned qualifying entries for the
// variety counting query.

function createFakeClient({ qualifyingEntries = [], existingAwards = [], failOn = null } = {}) {
  const awards = existingAwards.map((a) => ({ ...a }));
  const inserts = [];

  const client = {
    awards,
    inserts,
    async query(sql, params = []) {
      if (failOn && sql.includes(failOn)) {
        throw new Error(`boom: ${failOn}`);
      }
      if (sql.includes("from grower_crop_library")) {
        return { rows: qualifyingEntries, rowCount: qualifyingEntries.length };
      }
      if (sql.includes("select id from badge_award_audit")) {
        const [userId, badgeKey] = params;
        const rows = awards.filter((a) => a.userId === userId && a.badgeKey === badgeKey);
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("insert into badge_award_audit")) {
        const [userId, badgeKey, , snapshotJson] = params;
        const award = { userId, badgeKey, snapshot: JSON.parse(snapshotJson) };
        awards.push(award);
        inserts.push(award);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return client;
}

function entry(overrides) {
  return { grower_crop_id: "gc-1", variety_id: null, canonical_id: null, crop_name: "Tomato", ...overrides };
}

function entriesWithDistinctVarietyIds(n) {
  return Array.from({ length: n }, (_, i) =>
    entry({ grower_crop_id: `gc-${i}`, variety_id: `variety-${i}` })
  );
}

// ── normalizeCropName ─────────────────────────────────────────────────────────

describe("normalizeCropName", () => {
  it("trims, lowercases, and collapses whitespace", () => {
    assert.equal(normalizeCropName("  Cherry   Tomato "), "cherry tomato");
    assert.equal(normalizeCropName("TOMATO"), "tomato");
    assert.equal(normalizeCropName("a\t\nb\tc"), "a b c");
  });

  it("handles null/undefined as empty string", () => {
    assert.equal(normalizeCropName(null), "");
    assert.equal(normalizeCropName(undefined), "");
  });
});

// ── varietyDedupeKey / countDistinctVarieties ────────────────────────────────

describe("varietyDedupeKey", () => {
  it("prefers variety_id when present", () => {
    assert.equal(
      varietyDedupeKey(entry({ variety_id: "v1", canonical_id: "c1" })),
      "variety:v1"
    );
  });

  it("falls back to canonical_id + normalized crop_name", () => {
    assert.equal(
      varietyDedupeKey(entry({ canonical_id: "c1", crop_name: "  Heirloom   Tomato" })),
      "canonical:c1:heirloom tomato"
    );
  });

  it("returns null when neither link is present", () => {
    assert.equal(varietyDedupeKey(entry({})), null);
  });
});

describe("countDistinctVarieties", () => {
  it("dedupes entries sharing a variety_id", () => {
    const entries = [
      entry({ grower_crop_id: "gc-1", variety_id: "v1" }),
      entry({ grower_crop_id: "gc-2", variety_id: "v1" }),
      entry({ grower_crop_id: "gc-3", variety_id: "v2" }),
    ];
    assert.equal(countDistinctVarieties(entries), 2);
  });

  it("dedupes canonical entries by normalized crop_name", () => {
    const entries = [
      entry({ grower_crop_id: "gc-1", canonical_id: "c1", crop_name: "Tomato" }),
      entry({ grower_crop_id: "gc-2", canonical_id: "c1", crop_name: "  TOMATO " }),
      entry({ grower_crop_id: "gc-3", canonical_id: "c1", crop_name: "tomato" }),
      entry({ grower_crop_id: "gc-4", canonical_id: "c2", crop_name: "Tomato" }),
    ];
    assert.equal(countDistinctVarieties(entries), 2);
  });

  it("ignores entries with no dedupe key", () => {
    assert.equal(countDistinctVarieties([entry({}), entry({})]), 0);
  });

  it("is deterministic regardless of row order", () => {
    const entries = [
      entry({ grower_crop_id: "gc-1", variety_id: "v1" }),
      entry({ grower_crop_id: "gc-2", canonical_id: "c1", crop_name: "Kale" }),
      entry({ grower_crop_id: "gc-3", variety_id: "v1" }),
      entry({ grower_crop_id: "gc-4", canonical_id: "c1", crop_name: " kale " }),
    ];
    const reversed = [...entries].reverse();
    assert.equal(countDistinctVarieties(entries), 2);
    assert.equal(countDistinctVarieties(reversed), 2);
  });
});

// ── syncVeggieLoverBadges ────────────────────────────────────────────────────

describe("syncVeggieLoverBadges thresholds", () => {
  it("returns the actual count with empty arrays below bronze", async () => {
    const client = createFakeClient({ qualifyingEntries: entriesWithDistinctVarietyIds(4) });
    const result = await syncVeggieLoverBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 4);
    assert.deepEqual(result.qualifiedBadgeKeys, []);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.inserts.length, 0);
  });

  it("awards bronze at exactly 5 distinct varieties", async () => {
    const client = createFakeClient({ qualifyingEntries: entriesWithDistinctVarietyIds(5) });
    const result = await syncVeggieLoverBadges(client, "user-1");

    assert.equal(result.distinctVarietyCount, 5);
    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
    assert.equal(client.inserts.length, 1);
  });

  it("awards bronze and silver at 12 in bronze/silver/gold order", async () => {
    const client = createFakeClient({ qualifyingEntries: entriesWithDistinctVarietyIds(12) });
    const result = await syncVeggieLoverBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(
      client.inserts.map((i) => i.badgeKey),
      ["veggie_lover_bronze", "veggie_lover_silver"]
    );
  });

  it("awards all three tiers at 25", async () => {
    const client = createFakeClient({ qualifyingEntries: entriesWithDistinctVarietyIds(25) });
    const result = await syncVeggieLoverBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, [
      "veggie_lover_bronze",
      "veggie_lover_silver",
      "veggie_lover_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, result.qualifiedBadgeKeys);
    assert.equal(client.inserts.length, 3);
  });

  it("keeps tier thresholds at 5/12/25", () => {
    assert.deepEqual(
      VEGGIE_LOVER_TIERS.map((t) => [t.badgeKey, t.threshold]),
      [
        ["veggie_lover_bronze", 5],
        ["veggie_lover_silver", 12],
        ["veggie_lover_gold", 25],
      ]
    );
  });
});

describe("syncVeggieLoverBadges award snapshots", () => {
  it("stores supportingVarietyCount and proofCount equal to the distinct count, not the threshold", async () => {
    const client = createFakeClient({ qualifyingEntries: entriesWithDistinctVarietyIds(30) });
    await syncVeggieLoverBadges(client, "user-1");

    assert.equal(client.inserts.length, 3);
    for (const insert of client.inserts) {
      assert.equal(insert.snapshot.supportingVarietyCount, 30);
      assert.equal(insert.snapshot.proofCount, 30);
    }
    const gold = client.inserts.find((i) => i.badgeKey === "veggie_lover_gold");
    assert.equal(gold.snapshot.threshold, 25);
    assert.notEqual(gold.snapshot.supportingVarietyCount, gold.snapshot.threshold);
  });
});

describe("syncVeggieLoverBadges idempotency", () => {
  it("re-evaluating an existing award is a no-op with no duplicate insert", async () => {
    const client = createFakeClient({ qualifyingEntries: entriesWithDistinctVarietyIds(12) });

    const first = await syncVeggieLoverBadges(client, "user-1");
    assert.deepEqual(first.awardedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);

    const second = await syncVeggieLoverBadges(client, "user-1");
    assert.equal(second.distinctVarietyCount, 12);
    assert.deepEqual(second.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(client.inserts.length, 2, "no new inserts on re-evaluation");
    assert.equal(client.awards.length, 2, "no duplicate award rows");
  });

  it("awards only the tiers not already held", async () => {
    const client = createFakeClient({
      qualifyingEntries: entriesWithDistinctVarietyIds(12),
      existingAwards: [{ userId: "user-1", badgeKey: "veggie_lover_bronze", snapshot: {} }],
    });
    const result = await syncVeggieLoverBadges(client, "user-1");

    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_silver"]);
    assert.equal(client.inserts.length, 1);
  });

  it("scopes existing-award checks to the given user", async () => {
    const client = createFakeClient({
      qualifyingEntries: entriesWithDistinctVarietyIds(5),
      existingAwards: [{ userId: "user-2", badgeKey: "veggie_lover_bronze", snapshot: {} }],
    });
    const result = await syncVeggieLoverBadges(client, "user-1");

    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
  });

  it("counts deduped varieties, not raw entries", async () => {
    const qualifyingEntries = [
      ...entriesWithDistinctVarietyIds(4),
      entry({ grower_crop_id: "gc-dup-1", variety_id: "variety-0" }),
      entry({ grower_crop_id: "gc-dup-2", variety_id: "variety-1" }),
      entry({ grower_crop_id: "gc-c1", canonical_id: "c1", crop_name: "Kale" }),
      entry({ grower_crop_id: "gc-c2", canonical_id: "c1", crop_name: " KALE " }),
    ];
    const client = createFakeClient({ qualifyingEntries });
    const result = await syncVeggieLoverBadges(client, "user-1");

    // 4 distinct variety_ids + 1 canonical key = 5
    assert.equal(result.distinctVarietyCount, 5);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
  });
});

describe("syncVeggieLoverBadges error handling", () => {
  it("rejects when the client query fails", async () => {
    const client = createFakeClient({ failOn: "from grower_crop_library" });
    await assert.rejects(syncVeggieLoverBadges(client, "user-1"), /boom/);
  });

  it("rejects when the award insert fails", async () => {
    const client = createFakeClient({
      qualifyingEntries: entriesWithDistinctVarietyIds(5),
      failOn: "insert into badge_award_audit",
    });
    await assert.rejects(syncVeggieLoverBadges(client, "user-1"), /boom/);
  });
});
