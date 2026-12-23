import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  countDistinctVarieties,
  normalizeCropName,
  syncFlowerPowerBadges,
  varietyDedupeKey,
} from "../flower-power.mjs";

// ── in-memory fake client ────────────────────────────────────────────────────
// Emulates the semantics of the three statements flower-power.mjs issues
// against tables shaped like the real schema (ddl.sql), so the module's
// dedupe / tier / idempotency behavior is exercised end to end.

function createFakeClient(seed) {
  const state = {
    crops: seed.crops ?? [],             // { id, category }
    cropVarieties: seed.cropVarieties ?? [], // { id, crop_id }
    entries: seed.entries ?? [],         // { id, user_id, canonical_id, variety_id, crop_name }
    evidence: seed.evidence ?? [],       // { user_id, grower_crop_id, status, exif_taken_at, captured_at }
    awards: seed.awards ?? [],           // { user_id, badge_key, award_snapshot }
  };
  const calls = [];

  const cropCategory = (id) => state.crops.find((c) => c.id === id)?.category ?? null;
  const isFlower = (category) => (category ?? "").toLowerCase().includes("flower");

  const candidateRows = (userId) =>
    state.entries
      .filter((e) => e.user_id === userId)
      .filter((e) => e.canonical_id != null || e.variety_id != null)
      .filter((e) => {
        const canonicalCategory = e.canonical_id != null ? cropCategory(e.canonical_id) : null;
        const variety = e.variety_id != null
          ? state.cropVarieties.find((v) => v.id === e.variety_id)
          : null;
        const varietyCategory = variety ? cropCategory(variety.crop_id) : null;
        return isFlower(canonicalCategory) || isFlower(varietyCategory);
      })
      .filter((e) =>
        state.evidence.some(
          (bes) =>
            bes.grower_crop_id === e.id &&
            bes.user_id === userId &&
            (bes.status === "auto_approved" || bes.status === "needs_review") &&
            (bes.exif_taken_at != null || bes.captured_at != null)
        )
      )
      .map((e) => ({
        variety_id: e.variety_id ?? null,
        canonical_id: e.canonical_id ?? null,
        crop_name: e.crop_name,
      }));

  return {
    state,
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      const normalized = sql.replace(/\s+/g, " ").toLowerCase();

      if (normalized.includes("from grower_crop_library")) {
        const rows = candidateRows(params[0]);
        return { rows, rowCount: rows.length };
      }

      if (normalized.includes("select badge_key from badge_award_audit")) {
        const rows = state.awards
          .filter((a) => a.user_id === params[0] && a.badge_key.startsWith("flower_power_"))
          .map((a) => ({ badge_key: a.badge_key }));
        return { rows, rowCount: rows.length };
      }

      if (normalized.includes("insert into badge_award_audit")) {
        const [userId, badgeKey, reason, snapshot] = params;
        const exists = state.awards.some((a) => a.user_id === userId && a.badge_key === badgeKey);
        if (exists) return { rows: [], rowCount: 0 };
        state.awards.push({ user_id: userId, badge_key: badgeKey, decision_reason: reason, award_snapshot: JSON.parse(snapshot) });
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`fake client does not recognize query: ${normalized.slice(0, 80)}`);
    },
  };
}

// ── fixtures ────────────────────────────────────────────────────────────────

const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

let seq = 0;
const id = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

function flowerCrop(category = "flower") {
  const cropId = id();
  return { crop: { id: cropId, category }, cropId };
}

// n distinct flower entries, each with one qualifying evidence photo
function flowerEntriesWithProof(n, { status = "auto_approved", timestamp = "exif" } = {}) {
  const crops = [];
  const entries = [];
  const evidence = [];
  for (let i = 0; i < n; i++) {
    const { crop, cropId } = flowerCrop();
    const entryId = id();
    crops.push(crop);
    entries.push({ id: entryId, user_id: USER, canonical_id: cropId, variety_id: null, crop_name: `Flower ${i}` });
    evidence.push({
      user_id: USER,
      grower_crop_id: entryId,
      status,
      exif_taken_at: timestamp === "exif" ? "2024-06-01T00:00:00Z" : null,
      captured_at: timestamp === "captured" ? "2024-06-01T00:00:00Z" : null,
    });
  }
  return { crops, entries, evidence };
}

// ── pure helpers ────────────────────────────────────────────────────────────

describe("normalizeCropName", () => {
  it("trims, lowercases, and collapses whitespace", () => {
    assert.equal(normalizeCropName("  SunFlower   Giant \t "), "sunflower giant");
    assert.equal(normalizeCropName("Cosmos"), "cosmos");
    assert.equal(normalizeCropName(null), "");
    assert.equal(normalizeCropName(undefined), "");
  });
});

describe("varietyDedupeKey", () => {
  it("prefers variety_id when present", () => {
    assert.equal(
      varietyDedupeKey({ variety_id: "v1", canonical_id: "c1", crop_name: "X" }),
      "variety:v1"
    );
  });

  it("falls back to canonical_id + normalized crop_name", () => {
    assert.equal(
      varietyDedupeKey({ variety_id: null, canonical_id: "c1", crop_name: "  Sun Flower " }),
      "crop:c1:sun flower"
    );
  });

  it("returns null for unlinked entries", () => {
    assert.equal(varietyDedupeKey({ variety_id: null, canonical_id: null, crop_name: "X" }), null);
  });
});

describe("countDistinctVarieties", () => {
  it("dedupes by variety_id across multiple entries", () => {
    const rows = [
      { variety_id: "v1", canonical_id: "c1", crop_name: "A" },
      { variety_id: "v1", canonical_id: "c1", crop_name: "A" },
      { variety_id: "v2", canonical_id: "c2", crop_name: "B" },
    ];
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("dedupes fallback keys by canonical_id + normalized crop_name", () => {
    const rows = [
      { variety_id: null, canonical_id: "c1", crop_name: "Sunflower" },
      { variety_id: null, canonical_id: "c1", crop_name: "  sunflower  " },
      { variety_id: null, canonical_id: "c1", crop_name: "SUNFLOWER" },
      { variety_id: null, canonical_id: "c1", crop_name: "Sunflower Giant" },
      { variety_id: null, canonical_id: "c2", crop_name: "Sunflower" },
    ];
    assert.equal(countDistinctVarieties(rows), 3);
  });

  it("is deterministic regardless of row order", () => {
    const rows = [
      { variety_id: "v1", canonical_id: null, crop_name: "A" },
      { variety_id: null, canonical_id: "c1", crop_name: "B" },
      { variety_id: null, canonical_id: "c1", crop_name: "b" },
    ];
    const reversed = [...rows].reverse();
    assert.equal(countDistinctVarieties(rows), countDistinctVarieties(reversed));
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("ignores unlinked rows", () => {
    assert.equal(countDistinctVarieties([{ variety_id: null, canonical_id: null, crop_name: "X" }]), 0);
    assert.equal(countDistinctVarieties([]), 0);
  });
});

// ── syncFlowerPowerBadges ───────────────────────────────────────────────────

describe("syncFlowerPowerBadges counting", () => {
  it("returns the actual count with empty arrays below bronze", async () => {
    const client = createFakeClient(flowerEntriesWithProof(2));
    const result = await syncFlowerPowerBadges(client, USER);
    assert.deepEqual(result, {
      distinctVarietyCount: 2,
      qualifiedBadgeKeys: [],
      awardedBadgeKeys: [],
    });
    assert.equal(client.state.awards.length, 0);
  });

  it("counts only canonically linked flower entries with qualifying proof", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(3);
    const vegCrop = { id: id(), category: "vegetable" };
    const unlinkedEntry = id();
    const vegEntry = id();
    const pendingEntry = id();
    const createdOnlyEntry = id();
    const otherUserEntry = id();
    crops.push(vegCrop);
    entries.push(
      { id: unlinkedEntry, user_id: USER, canonical_id: null, variety_id: null, crop_name: "Mystery" },
      { id: vegEntry, user_id: USER, canonical_id: vegCrop.id, variety_id: null, crop_name: "Tomato" },
      { id: pendingEntry, user_id: USER, canonical_id: crops[0].id, variety_id: null, crop_name: "Flower 0" },
      { id: createdOnlyEntry, user_id: USER, canonical_id: crops[1].id, variety_id: null, crop_name: "Flower 1" },
      { id: otherUserEntry, user_id: OTHER, canonical_id: crops[2].id, variety_id: null, crop_name: "Flower 2" }
    );
    evidence.push(
      { user_id: USER, grower_crop_id: unlinkedEntry, status: "auto_approved", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null },
      { user_id: USER, grower_crop_id: vegEntry, status: "auto_approved", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null },
      { user_id: USER, grower_crop_id: pendingEntry, status: "pending", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null },
      { user_id: USER, grower_crop_id: pendingEntry, status: "rejected", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null },
      // created_at-only evidence: neither exif_taken_at nor captured_at set
      { user_id: USER, grower_crop_id: createdOnlyEntry, status: "auto_approved", exif_taken_at: null, captured_at: null },
      { user_id: OTHER, grower_crop_id: otherUserEntry, status: "auto_approved", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null }
    );

    const client = createFakeClient({ crops, entries, evidence });
    const result = await syncFlowerPowerBadges(client, USER);
    // 3 valid flowers, but two of them also have disqualifying extra entries;
    // pending/rejected/created_at-only/unlinked/veg/other-user must not add counts.
    assert.equal(result.distinctVarietyCount, 3);
    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
  });

  it("accepts needs_review evidence and captured_at timestamps", async () => {
    const client = createFakeClient(flowerEntriesWithProof(3, { status: "needs_review", timestamp: "captured" }));
    const result = await syncFlowerPowerBadges(client, USER);
    assert.equal(result.distinctVarietyCount, 3);
    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
  });

  it("counts entries linked via variety_id to a flower crop", async () => {
    const { crop, cropId } = flowerCrop();
    const varietyId = id();
    const entryId = id();
    const client = createFakeClient({
      crops: [crop],
      cropVarieties: [{ id: varietyId, crop_id: cropId }],
      entries: [
        { id: entryId, user_id: USER, canonical_id: null, variety_id: varietyId, crop_name: "Sunflower" },
        { id: id(), user_id: USER, canonical_id: null, variety_id: varietyId, crop_name: "Sunflower" },
        { id: id(), user_id: USER, canonical_id: null, variety_id: varietyId, crop_name: "Sunflower" },
      ],
      evidence: [
        { user_id: USER, grower_crop_id: entryId, status: "auto_approved", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null },
      ],
    });
    // one evidence-backed entry; the other two share the same variety_id but
    // have no proof, so the variety still counts exactly once.
    const result = await syncFlowerPowerBadges(client, USER);
    assert.equal(result.distinctVarietyCount, 1);
  });

  it("dedupes duplicate entries for the same variety", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(3);
    // duplicate the first entry (same canonical crop + same normalized name)
    const dupId = id();
    entries.push({ id: dupId, user_id: USER, canonical_id: entries[0].canonical_id, variety_id: null, crop_name: "  flower   0 " });
    evidence.push({ user_id: USER, grower_crop_id: dupId, status: "auto_approved", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null });

    const client = createFakeClient({ crops, entries, evidence });
    const result = await syncFlowerPowerBadges(client, USER);
    assert.equal(result.distinctVarietyCount, 3);
  });
});

describe("syncFlowerPowerBadges tier progression", () => {
  it("awards bronze only at 3 varieties", async () => {
    const client = createFakeClient(flowerEntriesWithProof(3));
    const result = await syncFlowerPowerBadges(client, USER);
    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze"]);
  });

  it("awards bronze and silver at 8 varieties, in order", async () => {
    const client = createFakeClient(flowerEntriesWithProof(8));
    const result = await syncFlowerPowerBadges(client, USER);
    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
  });

  it("awards all three tiers at 15 varieties, in bronze/silver/gold order", async () => {
    const client = createFakeClient(flowerEntriesWithProof(15));
    const result = await syncFlowerPowerBadges(client, USER);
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
    assert.deepEqual(client.state.awards.map((a) => a.badge_key), [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
  });

  it("records supportingVarietyCount and proofCount equal to the distinct count, not the threshold", async () => {
    const client = createFakeClient(flowerEntriesWithProof(9));
    await syncFlowerPowerBadges(client, USER);
    for (const award of client.state.awards) {
      assert.equal(award.award_snapshot.supportingVarietyCount, 9);
      assert.equal(award.award_snapshot.proofCount, 9);
    }
  });

  it("progresses without duplicate awards when re-evaluated", async () => {
    const seed = flowerEntriesWithProof(3);
    const client = createFakeClient(seed);

    const first = await syncFlowerPowerBadges(client, USER);
    assert.deepEqual(first.awardedBadgeKeys, ["flower_power_bronze"]);

    // re-evaluate with no new data: no-op, not an error or duplicate insert
    const second = await syncFlowerPowerBadges(client, USER);
    assert.equal(second.distinctVarietyCount, 3);
    assert.deepEqual(second.qualifiedBadgeKeys, ["flower_power_bronze"]);
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(client.state.awards.length, 1);

    // grow to silver: only the new tier is awarded
    const more = flowerEntriesWithProof(5);
    seed.crops.push(...more.crops);
    seed.entries.push(...more.entries);
    seed.evidence.push(...more.evidence);
    const third = await syncFlowerPowerBadges(client, USER);
    assert.equal(third.distinctVarietyCount, 8);
    assert.deepEqual(third.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(third.awardedBadgeKeys, ["flower_power_silver"]);
    assert.equal(client.state.awards.length, 2);
  });

  it("treats a pre-existing award as already earned (no duplicate insert)", async () => {
    const seed = flowerEntriesWithProof(15);
    seed.awards = [
      { user_id: USER, badge_key: "flower_power_bronze", award_snapshot: { supportingVarietyCount: 3, proofCount: 3 } },
      { user_id: USER, badge_key: "flower_power_silver", award_snapshot: { supportingVarietyCount: 8, proofCount: 8 } },
      { user_id: USER, badge_key: "flower_power_gold", award_snapshot: { supportingVarietyCount: 15, proofCount: 15 } },
    ];
    const client = createFakeClient(seed);
    const result = await syncFlowerPowerBadges(client, USER);
    assert.deepEqual(result.qualifiedBadgeKeys, [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.deepEqual(result.awardedBadgeKeys, []);
    assert.equal(client.state.awards.length, 3);
  });

  it("does not award tiers for another user's data", async () => {
    const seed = flowerEntriesWithProof(15);
    const client = createFakeClient(seed);
    const result = await syncFlowerPowerBadges(client, OTHER);
    assert.deepEqual(result, { distinctVarietyCount: 0, qualifiedBadgeKeys: [], awardedBadgeKeys: [] });
    assert.equal(client.state.awards.length, 0);
  });
});

describe("syncFlowerPowerBadges error handling", () => {
  it("rejects when the database client fails", async () => {
    const client = {
      async query() {
        throw new Error("connection reset");
      },
    };
    await assert.rejects(syncFlowerPowerBadges(client, USER), /connection reset/);
  });

  it("rejects when the award insert fails", async () => {
    const client = createFakeClient(flowerEntriesWithProof(3));
    const original = client.query.bind(client);
    client.query = async (sql, params) => {
      if (sql.replace(/\s+/g, " ").toLowerCase().includes("insert into badge_award_audit")) {
        throw new Error("insert failed");
      }
      return original(sql, params);
    };
    await assert.rejects(syncFlowerPowerBadges(client, USER), /insert failed/);
  });
});
