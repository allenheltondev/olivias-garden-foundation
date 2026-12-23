import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  FLOWER_POWER_TIERS,
  countDistinctFlowerVarieties,
  isFlowerCategory,
  isQualifyingEvidence,
  normalizeVarietyName,
  qualifiedBadgeKeys,
  syncFlowerPowerBadges,
  varietyDedupeKey,
} from "../flower-power.mjs";

// ── fake client ──────────────────────────────────────────────────────────────
// Emulates the subset of the schema that flower-power.mjs touches
// (grower_crop_library, crops, crop_varieties, badge_evidence_submissions,
// badge_award_audit) so the module can be exercised end to end without a
// database. query() pattern-matches the module's own SQL statements.

function createFakeClient(seed) {
  const tables = {
    crops: seed.crops ?? [],
    crop_varieties: seed.cropVarieties ?? [],
    grower_crop_library: seed.entries ?? [],
    badge_evidence_submissions: seed.evidence ?? [],
    badge_award_audit: seed.awards ?? [],
  };
  const queries = [];

  return {
    tables,
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

      if (normalized.startsWith("select") && normalized.includes("from grower_crop_library")) {
        const [userId] = params;
        const rows = [];
        for (const entry of tables.grower_crop_library) {
          if (entry.user_id !== userId) continue;
          const canonicalCrop = tables.crops.find((c) => c.id === entry.canonical_id) ?? null;
          const variety = tables.crop_varieties.find((v) => v.id === entry.variety_id) ?? null;
          const varietyCrop = variety
            ? tables.crops.find((c) => c.id === variety.crop_id) ?? null
            : null;
          const linked = tables.badge_evidence_submissions.filter(
            (e) => e.grower_crop_id === entry.id
          );
          const evidenceRows = linked.length > 0 ? linked : [null];
          for (const evidence of evidenceRows) {
            rows.push({
              entry_id: entry.id,
              variety_id: entry.variety_id ?? null,
              canonical_id: entry.canonical_id ?? null,
              crop_name: entry.crop_name,
              canonical_crop_category: canonicalCrop ? canonicalCrop.category : null,
              variety_crop_category: varietyCrop ? varietyCrop.category : null,
              evidence_id: evidence ? evidence.id : null,
              evidence_status: evidence ? evidence.status : null,
              evidence_exif_taken_at: evidence ? evidence.exif_taken_at ?? null : null,
              evidence_captured_at: evidence ? evidence.captured_at ?? null : null,
            });
          }
        }
        return { rows, rowCount: rows.length };
      }

      if (normalized.startsWith("select") && normalized.includes("from badge_award_audit")) {
        const [userId] = params;
        const rows = tables.badge_award_audit
          .filter(
            (a) =>
              a.user_id === userId &&
              ["flower_power_bronze", "flower_power_silver", "flower_power_gold"].includes(
                a.badge_key
              )
          )
          .map((a) => ({ badge_key: a.badge_key }));
        return { rows, rowCount: rows.length };
      }

      if (normalized.startsWith("insert into badge_award_audit")) {
        const [userId, badgeKey, decisionReason, snapshotJson] = params;
        tables.badge_award_audit.push({
          user_id: userId,
          badge_key: badgeKey,
          decision_reason: decisionReason,
          award_snapshot: JSON.parse(snapshotJson),
        });
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`fake client cannot handle SQL: ${normalized}`);
    },
  };
}

// ── fixtures ─────────────────────────────────────────────────────────────────

const USER_ID = "11111111-1111-1111-1111-111111111111";

function flowerCrop(id) {
  return { id, category: "flower" };
}

function vegetableCrop(id) {
  return { id, category: "vegetable" };
}

// Builds `count` distinct flower varieties (canonical-linked, no variety_id),
// each with one auto_approved photo carrying exif_taken_at.
function flowerEntriesWithProof(count, { startIndex = 0 } = {}) {
  const crops = [];
  const entries = [];
  const evidence = [];
  for (let i = 0; i < count; i++) {
    const n = startIndex + i;
    const cropId = `crop-${n}`;
    const entryId = `entry-${n}`;
    crops.push(flowerCrop(cropId));
    entries.push({
      id: entryId,
      user_id: USER_ID,
      canonical_id: cropId,
      variety_id: null,
      crop_name: `Flower ${n}`,
    });
    evidence.push({
      id: `evidence-${n}`,
      grower_crop_id: entryId,
      status: "auto_approved",
      exif_taken_at: "2024-05-01T10:00:00Z",
      captured_at: null,
    });
  }
  return { crops, entries, evidence };
}

// ── pure function tests ──────────────────────────────────────────────────────

describe("normalizeVarietyName", () => {
  it("trims, lowercases, and collapses whitespace", () => {
    assert.equal(normalizeVarietyName("  SunFlower \t "), "sunflower");
    assert.equal(normalizeVarietyName("Black   Eyed\nSusan"), "black eyed susan");
  });

  it("handles null and undefined", () => {
    assert.equal(normalizeVarietyName(null), "");
    assert.equal(normalizeVarietyName(undefined), "");
  });
});

describe("isFlowerCategory", () => {
  it("matches the flower category case-insensitively", () => {
    assert.equal(isFlowerCategory("flower"), true);
    assert.equal(isFlowerCategory(" Flower "), true);
  });

  it("rejects other categories and null", () => {
    assert.equal(isFlowerCategory("vegetable"), false);
    assert.equal(isFlowerCategory("fruit"), false);
    assert.equal(isFlowerCategory(null), false);
    assert.equal(isFlowerCategory(undefined), false);
  });
});

describe("isQualifyingEvidence", () => {
  it("accepts auto_approved/needs_review with exif_taken_at or captured_at", () => {
    assert.equal(isQualifyingEvidence("auto_approved", "2024-05-01T10:00:00Z", null), true);
    assert.equal(isQualifyingEvidence("needs_review", null, "2024-05-01T10:00:00Z"), true);
  });

  it("rejects pending/rejected evidence", () => {
    assert.equal(isQualifyingEvidence("pending", "2024-05-01T10:00:00Z", null), false);
    assert.equal(isQualifyingEvidence("rejected", "2024-05-01T10:00:00Z", null), false);
  });

  it("rejects evidence with only created_at (no exif_taken_at/captured_at)", () => {
    assert.equal(isQualifyingEvidence("auto_approved", null, null), false);
  });
});

describe("varietyDedupeKey", () => {
  it("prefers variety_id when present", () => {
    assert.equal(
      varietyDedupeKey({ varietyId: "v1", canonicalId: "c1", cropName: "Sunflower" }),
      "variety:v1"
    );
  });

  it("falls back to canonical_id + normalized crop_name", () => {
    assert.equal(
      varietyDedupeKey({ varietyId: null, canonicalId: "c1", cropName: " SunFlower  " }),
      "canonical:c1:sunflower"
    );
  });

  it("returns null for unlinked entries", () => {
    assert.equal(varietyDedupeKey({ varietyId: null, canonicalId: null, cropName: "x" }), null);
  });
});

describe("countDistinctFlowerVarieties", () => {
  function row(overrides) {
    return {
      entry_id: "e1",
      variety_id: null,
      canonical_id: "c1",
      crop_name: "Sunflower",
      canonical_crop_category: "flower",
      variety_crop_category: null,
      evidence_id: "ev1",
      evidence_status: "auto_approved",
      evidence_exif_taken_at: "2024-05-01T10:00:00Z",
      evidence_captured_at: null,
      ...overrides,
    };
  }

  it("counts one variety per distinct dedupe key", () => {
    const rows = [row({ entry_id: "e1" }), row({ entry_id: "e2", canonical_id: "c2" })];
    assert.equal(countDistinctFlowerVarieties(rows), 2);
  });

  it("dedupes entries sharing the same variety_id", () => {
    const rows = [
      row({ entry_id: "e1", variety_id: "v1" }),
      row({ entry_id: "e2", variety_id: "v1" }),
    ];
    assert.equal(countDistinctFlowerVarieties(rows), 1);
  });

  it("dedupes by canonical_id + normalized crop_name when variety_id is absent", () => {
    const rows = [
      row({ entry_id: "e1", crop_name: "Sunflower" }),
      row({ entry_id: "e2", crop_name: "  SUNFLOWER " }),
      row({ entry_id: "e3", crop_name: "Marigold" }),
    ];
    assert.equal(countDistinctFlowerVarieties(rows), 2);
  });

  it("does not count entries without qualifying proof", () => {
    const rows = [row({ evidence_id: null, evidence_status: null, evidence_exif_taken_at: null })];
    assert.equal(countDistinctFlowerVarieties(rows), 0);
  });

  it("does not count pending/rejected or created_at-only evidence", () => {
    const rows = [
      row({ entry_id: "e1", evidence_status: "pending" }),
      row({ entry_id: "e2", evidence_status: "rejected" }),
      row({ entry_id: "e3", evidence_exif_taken_at: null, evidence_captured_at: null }),
    ];
    assert.equal(countDistinctFlowerVarieties(rows), 0);
  });

  it("does not count non-flower or unlinked entries", () => {
    const rows = [
      row({ entry_id: "e1", canonical_crop_category: "vegetable" }),
      row({
        entry_id: "e2",
        canonical_id: null,
        variety_id: null,
        canonical_crop_category: null,
        variety_crop_category: null,
      }),
    ];
    assert.equal(countDistinctFlowerVarieties(rows), 0);
  });

  it("counts varieties linked through variety_id -> flower crop", () => {
    const rows = [
      row({
        entry_id: "e1",
        canonical_id: null,
        variety_id: "v1",
        canonical_crop_category: null,
        variety_crop_category: "flower",
      }),
    ];
    assert.equal(countDistinctFlowerVarieties(rows), 1);
  });

  it("counts an entry once when several evidence photos exist, one qualifying", () => {
    const rows = [
      row({ entry_id: "e1", evidence_id: "ev1", evidence_status: "pending" }),
      row({ entry_id: "e1", evidence_id: "ev2", evidence_status: "auto_approved" }),
      row({ entry_id: "e1", evidence_id: "ev3", evidence_status: "needs_review" }),
    ];
    assert.equal(countDistinctFlowerVarieties(rows), 1);
  });

  it("is deterministic regardless of row order", () => {
    const rows = [
      row({ entry_id: "e1", canonical_id: "c1", crop_name: "Sunflower" }),
      row({ entry_id: "e2", canonical_id: "c2", crop_name: "Marigold" }),
      row({ entry_id: "e3", canonical_id: "c1", crop_name: "sunflower" }),
    ];
    const reversed = [...rows].reverse();
    assert.equal(countDistinctFlowerVarieties(rows), countDistinctFlowerVarieties(reversed));
    assert.equal(countDistinctFlowerVarieties(rows), 2);
  });
});

describe("qualifiedBadgeKeys", () => {
  it("returns no keys below bronze", () => {
    assert.deepEqual(qualifiedBadgeKeys(0), []);
    assert.deepEqual(qualifiedBadgeKeys(2), []);
  });

  it("returns keys in bronze/silver/gold order at each threshold", () => {
    assert.deepEqual(qualifiedBadgeKeys(3), ["flower_power_bronze"]);
    assert.deepEqual(qualifiedBadgeKeys(7), ["flower_power_bronze"]);
    assert.deepEqual(qualifiedBadgeKeys(8), ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(qualifiedBadgeKeys(14), ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(qualifiedBadgeKeys(15), [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
    assert.deepEqual(qualifiedBadgeKeys(100), [
      "flower_power_bronze",
      "flower_power_silver",
      "flower_power_gold",
    ]);
  });

  it("uses the 3/8/15 thresholds from the tier table", () => {
    assert.deepEqual(
      FLOWER_POWER_TIERS.map((t) => [t.badgeKey, t.threshold]),
      [
        ["flower_power_bronze", 3],
        ["flower_power_silver", 8],
        ["flower_power_gold", 15],
      ]
    );
  });
});

// ── syncFlowerPowerBadges end-to-end (fake client) ───────────────────────────

describe("syncFlowerPowerBadges", () => {
  it("returns the actual count with empty arrays below bronze and inserts nothing", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(2);
    const client = createFakeClient({ crops, entries, evidence });

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.deepEqual(result, {
      distinctVarietyCount: 2,
      qualifiedBadgeKeys: [],
      awardedBadgeKeys: [],
    });
    assert.equal(client.tables.badge_award_audit.length, 0);
  });

  it("awards bronze at 3 varieties and snapshots the supporting count, not the threshold", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(5);
    const client = createFakeClient({ crops, entries, evidence });

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.equal(result.distinctVarietyCount, 5);
    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze"]);

    assert.equal(client.tables.badge_award_audit.length, 1);
    const award = client.tables.badge_award_audit[0];
    assert.equal(award.badge_key, "flower_power_bronze");
    assert.equal(award.award_snapshot.supportingVarietyCount, 5);
    assert.equal(award.award_snapshot.proofCount, 5);
  });

  it("awards every qualified tier in bronze/silver/gold order", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(15);
    const client = createFakeClient({ crops, entries, evidence });

    const result = await syncFlowerPowerBadges(client, USER_ID);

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
    assert.deepEqual(
      client.tables.badge_award_audit.map((a) => a.badge_key),
      ["flower_power_bronze", "flower_power_silver", "flower_power_gold"]
    );
    for (const award of client.tables.badge_award_audit) {
      assert.equal(award.award_snapshot.supportingVarietyCount, 15);
      assert.equal(award.award_snapshot.proofCount, 15);
    }
  });

  it("re-evaluating an existing award is a no-op with no duplicate insert", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(8);
    const client = createFakeClient({ crops, entries, evidence });

    const first = await syncFlowerPowerBadges(client, USER_ID);
    assert.deepEqual(first.awardedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    const afterFirst = client.tables.badge_award_audit.length;

    const second = await syncFlowerPowerBadges(client, USER_ID);
    assert.equal(second.distinctVarietyCount, 8);
    assert.deepEqual(second.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(client.tables.badge_award_audit.length, afterFirst);
  });

  it("awards only newly qualified tiers when a lower tier already exists", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(8);
    const client = createFakeClient({
      crops,
      entries,
      evidence,
      awards: [
        {
          user_id: USER_ID,
          badge_key: "flower_power_bronze",
          award_snapshot: { supportingVarietyCount: 3, proofCount: 3 },
        },
      ],
    });

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.deepEqual(result.qualifiedBadgeKeys, ["flower_power_bronze", "flower_power_silver"]);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_silver"]);
    assert.equal(client.tables.badge_award_audit.length, 2);
  });

  it("counts only flower varieties with qualifying proof toward the total", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(3);
    // Add noise that must not count: a vegetable with proof, a flower with
    // pending evidence only, a flower with created_at-only evidence, and an
    // unlinked entry with proof.
    crops.push(vegetableCrop("crop-veg"));
    entries.push(
      {
        id: "entry-veg",
        user_id: USER_ID,
        canonical_id: "crop-veg",
        variety_id: null,
        crop_name: "Tomato",
      },
      {
        id: "entry-pending",
        user_id: USER_ID,
        canonical_id: crops[0].id,
        variety_id: null,
        crop_name: "Pending Flower",
      },
      {
        id: "entry-noexif",
        user_id: USER_ID,
        canonical_id: crops[1].id,
        variety_id: null,
        crop_name: "No Exif Flower",
      },
      {
        id: "entry-unlinked",
        user_id: USER_ID,
        canonical_id: null,
        variety_id: null,
        crop_name: "Mystery Plant",
      }
    );
    evidence.push(
      {
        id: "ev-veg",
        grower_crop_id: "entry-veg",
        status: "auto_approved",
        exif_taken_at: "2024-05-01T10:00:00Z",
      },
      { id: "ev-pending", grower_crop_id: "entry-pending", status: "pending", exif_taken_at: "2024-05-01T10:00:00Z" },
      { id: "ev-noexif", grower_crop_id: "entry-noexif", status: "auto_approved", exif_taken_at: null, captured_at: null },
      {
        id: "ev-unlinked",
        grower_crop_id: "entry-unlinked",
        status: "auto_approved",
        exif_taken_at: "2024-05-01T10:00:00Z",
      }
    );
    const client = createFakeClient({ crops, entries, evidence });

    const result = await syncFlowerPowerBadges(client, USER_ID);

    assert.equal(result.distinctVarietyCount, 3);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze"]);
  });

  it("dedupes multiple entries for the same variety toward one count", async () => {
    const { crops, entries, evidence } = flowerEntriesWithProof(2);
    // A second entry for the same canonical crop + normalized name, plus a
    // duplicate entry sharing a variety_id.
    crops.push({ id: "crop-shared", category: "flower" });
    entries.push(
      {
        id: "entry-dup-name",
        user_id: USER_ID,
        canonical_id: crops[0].id,
        variety_id: null,
        crop_name: `  ${entries[0].crop_name.toUpperCase()}  `,
      },
      {
        id: "entry-dup-variety-a",
        user_id: USER_ID,
        canonical_id: "crop-shared",
        variety_id: "variety-shared",
        crop_name: "Shared",
      },
      {
        id: "entry-dup-variety-b",
        user_id: USER_ID,
        canonical_id: "crop-shared",
        variety_id: "variety-shared",
        crop_name: "Shared",
      }
    );
    evidence.push(
      {
        id: "ev-dup-name",
        grower_crop_id: "entry-dup-name",
        status: "auto_approved",
        exif_taken_at: "2024-05-01T10:00:00Z",
      },
      {
        id: "ev-dup-va",
        grower_crop_id: "entry-dup-variety-a",
        status: "auto_approved",
        exif_taken_at: "2024-05-01T10:00:00Z",
      },
      {
        id: "ev-dup-vb",
        grower_crop_id: "entry-dup-variety-b",
        status: "auto_approved",
        exif_taken_at: "2024-05-01T10:00:00Z",
      }
    );
    const client = createFakeClient({ crops, entries, evidence });

    const result = await syncFlowerPowerBadges(client, USER_ID);

    // 2 original + 1 shared variety (two entries dedupe to one) = 3.
    assert.equal(result.distinctVarietyCount, 3);
    assert.deepEqual(result.awardedBadgeKeys, ["flower_power_bronze"]);
  });

  it("rejects when the client fails", async () => {
    const client = {
      async query() {
        throw new Error("connection reset");
      },
    };
    await assert.rejects(syncFlowerPowerBadges(client, USER_ID), /connection reset/);
  });
});

// ── worker wiring regression guard ──────────────────────────────────────────

describe("profile-derived-worker wiring", () => {
  it("calls syncFlowerPowerBadges from the badge-sync path", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const workerSource = await readFile(path.join(here, "..", "profile-derived-worker.mjs"), "utf8");

    assert.match(workerSource, /import\s*\{\s*syncFlowerPowerBadges\s*\}\s*from\s*"\.\/flower-power\.mjs"/);
    const syncBadgesBody = workerSource.match(/async function syncBadges\(client, userId\) \{([\s\S]*?)\n\}/);
    assert.ok(syncBadgesBody, "syncBadges must exist in the worker");
    assert.match(syncBadgesBody[1], /await syncFlowerPowerBadges\(client, userId\);/);
  });
});
