import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  syncVeggieLoverBadges,
  countDistinctVarieties,
  varietyDedupeKey,
  qualifiedTierKeys,
  VEGGIE_LOVER_TIERS,
} from "../veggie-lover.mjs";

// ── fake client ──────────────────────────────────────────────────────────────
// Emulates client.query(sql, params) against in-memory tables so the real
// module code (SQL shape aside) is exercised end to end.

function makeFakeClient({ candidateRows = [], existingAwards = [], failOn = null } = {}) {
  const awards = existingAwards.map((a) => ({ ...a }));
  const inserts = [];
  const queries = [];

  const client = {
    awards,
    inserts,
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (failOn && sql.includes(failOn)) {
        throw new Error(`boom: ${failOn}`);
      }
      if (sql.includes("insert into badge_award_audit")) {
        const [userId, badgeKey, decisionReason, snapshotJson] = params;
        const row = {
          user_id: userId,
          badge_key: badgeKey,
          decision_reason: decisionReason,
          award_snapshot: JSON.parse(snapshotJson),
        };
        awards.push(row);
        inserts.push(row);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("from badge_award_audit")) {
        const [userId] = params;
        const rows = awards
          .filter((a) => a.user_id === userId)
          .map((a) => ({ badge_key: a.badge_key }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("from grower_crop_library")) {
        return { rows: candidateRows, rowCount: candidateRows.length };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
  return client;
}

// ── row builders ─────────────────────────────────────────────────────────────

let seq = 0;
function vegRow(overrides = {}) {
  seq += 1;
  return {
    grower_crop_id: `gc-${seq}`,
    variety_id: `variety-${seq}`,
    canonical_id: `crop-${seq}`,
    crop_name: `Veggie ${seq}`,
    crop_category: "vegetable",
    has_proof: true,
    ...overrides,
  };
}

function provenVeggieRows(count) {
  return Array.from({ length: count }, () => vegRow());
}

// ── pure logic ───────────────────────────────────────────────────────────────

describe("varietyDedupeKey", () => {
  it("dedupes by variety_id when present", () => {
    const key = varietyDedupeKey({ variety_id: "v1", canonical_id: "c1", crop_name: "Tomato" });
    assert.equal(key, "variety:v1");
  });

  it("falls back to canonical_id + normalized crop_name when variety_id is absent", () => {
    const a = varietyDedupeKey({ variety_id: null, canonical_id: "c1", crop_name: "  Cherry   TOMATO " });
    const b = varietyDedupeKey({ variety_id: null, canonical_id: "c1", crop_name: "cherry tomato" });
    assert.equal(a, b);
    assert.equal(a, "canonical:c1:cherry tomato");
  });

  it("treats different normalized names on the same canonical crop as distinct", () => {
    const a = varietyDedupeKey({ variety_id: null, canonical_id: "c1", crop_name: "Tomato" });
    const b = varietyDedupeKey({ variety_id: null, canonical_id: "c1", crop_name: "Cherry Tomato" });
    assert.notEqual(a, b);
  });

  it("returns null for unlinked entries", () => {
    assert.equal(varietyDedupeKey({ variety_id: null, canonical_id: null, crop_name: "Mystery" }), null);
  });
});

describe("countDistinctVarieties", () => {
  it("counts each proven vegetable variety once", () => {
    assert.equal(countDistinctVarieties(provenVeggieRows(7)), 7);
  });

  it("dedupes repeated variety_id entries", () => {
    const rows = [
      vegRow({ variety_id: "v-shared" }),
      vegRow({ variety_id: "v-shared" }),
      vegRow({ variety_id: "v-other" }),
    ];
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("dedupes canonical fallback keys after normalization", () => {
    const rows = [
      vegRow({ variety_id: null, canonical_id: "c1", crop_name: "Tomato" }),
      vegRow({ variety_id: null, canonical_id: "c1", crop_name: "  tomato " }),
      vegRow({ variety_id: null, canonical_id: "c1", crop_name: "TOMATO" }),
    ];
    assert.equal(countDistinctVarieties(rows), 1);
  });

  it("excludes non-vegetable categories including flowers", () => {
    const rows = [
      vegRow({ crop_category: "flower" }),
      vegRow({ crop_category: "fruit" }),
      vegRow({ crop_category: "herb" }),
      vegRow({ crop_category: null }),
      vegRow(),
    ];
    assert.equal(countDistinctVarieties(rows), 1);
  });

  it("accepts the 'veggie' category spelling", () => {
    assert.equal(countDistinctVarieties([vegRow({ crop_category: "veggie" })]), 1);
  });

  it("excludes entries without qualifying proof", () => {
    const rows = [vegRow({ has_proof: false }), vegRow({ has_proof: null }), vegRow()];
    assert.equal(countDistinctVarieties(rows), 1);
  });

  it("excludes unlinked entries even with proof", () => {
    const rows = [vegRow({ variety_id: null, canonical_id: null })];
    assert.equal(countDistinctVarieties(rows), 0);
  });

  it("is deterministic regardless of row order", () => {
    const rows = provenVeggieRows(9);
    const reversed = [...rows].reverse();
    assert.equal(countDistinctVarieties(rows), countDistinctVarieties(reversed));
  });

  it("returns 0 for empty input", () => {
    assert.equal(countDistinctVarieties([]), 0);
    assert.equal(countDistinctVarieties(null), 0);
  });
});

describe("qualifiedTierKeys", () => {
  it("returns no keys below bronze", () => {
    assert.deepEqual(qualifiedTierKeys(0), []);
    assert.deepEqual(qualifiedTierKeys(4), []);
  });

  it("returns bronze at 5", () => {
    assert.deepEqual(qualifiedTierKeys(5), ["veggie_lover_bronze"]);
  });

  it("returns bronze+silver at 12 in ladder order", () => {
    assert.deepEqual(qualifiedTierKeys(12), ["veggie_lover_bronze", "veggie_lover_silver"]);
  });

  it("returns all three at 25 in ladder order", () => {
    assert.deepEqual(qualifiedTierKeys(25), [
      "veggie_lover_bronze",
      "veggie_lover_silver",
      "veggie_lover_gold",
    ]);
  });

  it("returns all three above gold", () => {
    assert.deepEqual(qualifiedTierKeys(100), [
      "veggie_lover_bronze",
      "veggie_lover_silver",
      "veggie_lover_gold",
    ]);
  });

  it("keeps thresholds at 5/12/25 in bronze/silver/gold order", () => {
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

// ── syncVeggieLoverBadges ─────────────────────────────────────────────────────

describe("syncVeggieLoverBadges", () => {
  it("returns the actual count with empty arrays below bronze", async () => {
    const client = makeFakeClient({ candidateRows: provenVeggieRows(3) });
    const result = await syncVeggieLoverBadges(client, "user-1");
    assert.equal(result.distinctVarietyCount, 3);
    assert.deepEqual(result.qualifiedBadgeKeys, []);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.inserts.length, 0);
  });

  it("awards bronze at exactly 5 distinct varieties", async () => {
    const client = makeFakeClient({ candidateRows: provenVeggieRows(5) });
    const result = await syncVeggieLoverBadges(client, "user-1");
    assert.equal(result.distinctVarietyCount, 5);
    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
    assert.equal(client.inserts.length, 1);
  });

  it("awards every qualified tier in bronze/silver/gold order", async () => {
    const client = makeFakeClient({ candidateRows: provenVeggieRows(30) });
    const result = await syncVeggieLoverBadges(client, "user-1");
    assert.equal(result.distinctVarietyCount, 30);
    assert.deepEqual(result.qualifiedBadgeKeys, [
      "veggie_lover_bronze",
      "veggie_lover_silver",
      "veggie_lover_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, [
      "veggie_lover_bronze",
      "veggie_lover_silver",
      "veggie_lover_gold",
    ]);
    assert.deepEqual(
      client.inserts.map((i) => i.badge_key),
      ["veggie_lover_bronze", "veggie_lover_silver", "veggie_lover_gold"]
    );
  });

  it("stores supportingVarietyCount and proofCount equal to the actual count, not the threshold", async () => {
    const client = makeFakeClient({ candidateRows: provenVeggieRows(13) });
    await syncVeggieLoverBadges(client, "user-1");
    assert.equal(client.inserts.length, 2);
    for (const insert of client.inserts) {
      assert.equal(insert.award_snapshot.supportingVarietyCount, 13);
      assert.equal(insert.award_snapshot.proofCount, 13);
    }
  });

  it("counts only proven, linked, vegetable varieties", async () => {
    const rows = [
      ...provenVeggieRows(5),
      vegRow({ crop_category: "flower" }), // non-vegetable
      vegRow({ has_proof: false }), // no qualifying proof
      vegRow({ variety_id: null, canonical_id: null }), // unlinked
      vegRow({ variety_id: "v-dup" }),
      vegRow({ variety_id: "v-dup" }), // duplicate variety
    ];
    const client = makeFakeClient({ candidateRows: rows });
    const result = await syncVeggieLoverBadges(client, "user-1");
    // 5 + 1 (v-dup deduped to one) = 6
    assert.equal(result.distinctVarietyCount, 6);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
  });

  it("re-evaluating an existing award is a no-op with no duplicate insert", async () => {
    const client = makeFakeClient({ candidateRows: provenVeggieRows(5) });
    const first = await syncVeggieLoverBadges(client, "user-1");
    assert.deepEqual(first.awardedBadgeKeys, ["veggie_lover_bronze"]);

    const second = await syncVeggieLoverBadges(client, "user-1");
    assert.equal(second.distinctVarietyCount, 5);
    assert.deepEqual(second.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(client.inserts.length, 1);
  });

  it("progresses to higher tiers without re-awarding lower ones", async () => {
    const client = makeFakeClient({ candidateRows: provenVeggieRows(5) });
    await syncVeggieLoverBadges(client, "user-1");

    client.queries.length = 0;
    const grown = makeFakeClient({
      candidateRows: provenVeggieRows(12),
      existingAwards: client.awards,
    });
    const result = await syncVeggieLoverBadges(grown, "user-1");
    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_silver"]);
    assert.equal(grown.inserts.length, 1);
    assert.equal(grown.inserts[0].badge_key, "veggie_lover_silver");
  });

  it("scopes awards to the given user", async () => {
    const client = makeFakeClient({
      candidateRows: provenVeggieRows(5),
      existingAwards: [{ user_id: "someone-else", badge_key: "veggie_lover_bronze" }],
    });
    const result = await syncVeggieLoverBadges(client, "user-1");
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
  });

  it("rejects when the database client fails", async () => {
    const client = makeFakeClient({
      candidateRows: provenVeggieRows(5),
      failOn: "from grower_crop_library",
    });
    await assert.rejects(syncVeggieLoverBadges(client, "user-1"), /boom/);
  });

  it("rejects when the award insert fails", async () => {
    const client = makeFakeClient({
      candidateRows: provenVeggieRows(5),
      failOn: "insert into badge_award_audit",
    });
    await assert.rejects(syncVeggieLoverBadges(client, "user-1"), /boom/);
  });
});
