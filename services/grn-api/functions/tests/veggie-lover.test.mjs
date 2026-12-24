import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  syncVeggieLoverBadges,
  countDistinctVarieties,
  VEGGIE_LOVER_TIERS,
} from "../veggie-lover.mjs";

// ── in-memory client emulating the Postgres tables ──────────────────────────
//
// Implements exactly the query shapes issued by veggie-lover.mjs so tests can
// seed normalized table rows (crops, varieties, library entries, evidence,
// awards) and drive syncVeggieLoverBadges end to end without a database.

function createFakeClient(seed = {}) {
  const state = {
    crops: seed.crops ?? [],
    cropVarieties: seed.cropVarieties ?? [],
    library: seed.library ?? [],
    evidence: seed.evidence ?? [],
    awards: seed.awards ?? [],
  };
  const inserts = [];

  const client = {
    state,
    inserts,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

      if (normalized.startsWith("select") && normalized.includes("from grower_crop_library")) {
        const [userId] = params;
        const rows = [];
        for (const entry of state.library) {
          if (entry.user_id !== userId) continue;
          const canonicalCrop = state.crops.find((c) => c.id === entry.canonical_id) ?? null;
          const variety = state.cropVarieties.find((v) => v.id === entry.variety_id) ?? null;
          const varietyCrop = variety
            ? state.crops.find((c) => c.id === variety.crop_id) ?? null
            : null;
          const linked = state.evidence.filter(
            (e) => e.user_id === userId && e.grower_crop_id === entry.id
          );
          if (linked.length === 0) {
            rows.push({
              grower_crop_id: entry.id,
              variety_id: entry.variety_id ?? null,
              canonical_id: entry.canonical_id ?? null,
              crop_name: entry.crop_name,
              canonical_crop_category: canonicalCrop?.category ?? null,
              variety_crop_category: varietyCrop?.category ?? null,
              evidence_id: null,
              evidence_status: null,
              exif_taken_at: null,
              captured_at: null,
            });
          }
          for (const e of linked) {
            rows.push({
              grower_crop_id: entry.id,
              variety_id: entry.variety_id ?? null,
              canonical_id: entry.canonical_id ?? null,
              crop_name: entry.crop_name,
              canonical_crop_category: canonicalCrop?.category ?? null,
              variety_crop_category: varietyCrop?.category ?? null,
              evidence_id: e.id,
              evidence_status: e.status,
              exif_taken_at: e.exif_taken_at ?? null,
              captured_at: e.captured_at ?? null,
            });
          }
        }
        return { rows, rowCount: rows.length };
      }

      if (normalized.startsWith("select") && normalized.includes("from badge_award_audit")) {
        const [userId] = params;
        const rows = state.awards
          .filter((a) => a.user_id === userId)
          .map((a) => ({ badge_key: a.badge_key }));
        return { rows, rowCount: rows.length };
      }

      if (normalized.startsWith("insert into badge_award_audit")) {
        const [userId, badgeKey, reason, snapshotJson] = params;
        const row = {
          user_id: userId,
          badge_key: badgeKey,
          decision_reason: reason,
          award_snapshot: JSON.parse(snapshotJson),
        };
        state.awards.push(row);
        inserts.push(row);
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`Unexpected query in fake client: ${sql}`);
    },
  };

  return client;
}

// ── seed helpers ─────────────────────────────────────────────────────────────

const USER = "user-1";
let idCounter = 0;
function nextId(prefix) {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

function proofRow(overrides = {}) {
  const row = {
    grower_crop_id: nextId("gcl"),
    variety_id: null,
    canonical_id: "crop-1",
    crop_name: "Tomato",
    canonical_crop_category: "vegetable",
    variety_crop_category: null,
    evidence_id: nextId("ev"),
    evidence_status: "auto_approved",
    exif_taken_at: "2024-06-01T00:00:00Z",
    captured_at: null,
    ...overrides,
  };
  // Keep the category columns coherent with the link columns, mirroring what
  // the SQL joins produce: no link means no joined category.
  if (row.canonical_id == null) row.canonical_crop_category = null;
  if (row.variety_id == null) row.variety_crop_category = null;
  return row;
}

// Builds a seeded fake client with `count` distinct proof-backed vegetable
// varieties (one library entry + one approved photo each).
function clientWithVarieties(count, { category = "vegetable" } = {}) {
  const crops = [];
  const cropVarieties = [];
  const library = [];
  const evidence = [];
  for (let i = 0; i < count; i++) {
    const crop = { id: nextId("crop"), category };
    const variety = { id: nextId("var"), crop_id: crop.id };
    const entry = {
      id: nextId("gcl"),
      user_id: USER,
      canonical_id: crop.id,
      crop_name: `Crop ${i}`,
      variety_id: variety.id,
    };
    crops.push(crop);
    cropVarieties.push(variety);
    library.push(entry);
    evidence.push({
      id: nextId("ev"),
      user_id: USER,
      grower_crop_id: entry.id,
      status: "auto_approved",
      exif_taken_at: "2024-06-01T00:00:00Z",
      captured_at: null,
    });
  }
  return createFakeClient({ crops, cropVarieties, library, evidence });
}

// ── countDistinctVarieties: deterministic, deduped counting ─────────────────

describe("countDistinctVarieties", () => {
  it("counts distinct proof-backed vegetable varieties", () => {
    const rows = [
      proofRow({ canonical_id: "crop-1", crop_name: "Tomato" }),
      proofRow({ canonical_id: "crop-2", crop_name: "Carrot" }),
      proofRow({ canonical_id: "crop-3", crop_name: "Lettuce" }),
    ];
    assert.equal(countDistinctVarieties(rows), 3);
  });

  it("dedupes by variety_id across entries", () => {
    const rows = [
      proofRow({ grower_crop_id: "gcl-1", variety_id: "var-1" }),
      proofRow({ grower_crop_id: "gcl-2", variety_id: "var-1" }),
      proofRow({ grower_crop_id: "gcl-3", variety_id: "var-2" }),
    ];
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("falls back to canonical_id + normalized crop_name when variety_id is absent", () => {
    const rows = [
      proofRow({ grower_crop_id: "gcl-1", canonical_id: "crop-1", crop_name: "  Heirloom   TOMATO " }),
      proofRow({ grower_crop_id: "gcl-2", canonical_id: "crop-1", crop_name: "heirloom tomato" }),
      proofRow({ grower_crop_id: "gcl-3", canonical_id: "crop-1", crop_name: "Heirloom Tomato" }),
      proofRow({ grower_crop_id: "gcl-4", canonical_id: "crop-2", crop_name: "heirloom tomato" }),
    ];
    // gcl-1/2/3 share canonical_id + normalized name; gcl-4 differs by canonical_id.
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("ignores unlinked entries (no variety_id and no canonical_id)", () => {
    const rows = [
      proofRow({ canonical_id: null, variety_id: null, crop_name: "Tomato" }),
      proofRow({ canonical_id: "crop-1", crop_name: "Tomato" }),
    ];
    assert.equal(countDistinctVarieties(rows), 1);
  });

  it("ignores non-vegetable categories including flowers", () => {
    const rows = [
      proofRow({ canonical_id: "crop-1", canonical_crop_category: "flower" }),
      proofRow({ canonical_id: "crop-2", canonical_crop_category: "fruit" }),
      proofRow({ canonical_id: "crop-3", canonical_crop_category: null }),
      proofRow({ canonical_id: "crop-4", canonical_crop_category: "vegetable" }),
      proofRow({ canonical_id: "crop-5", canonical_crop_category: "veggie" }),
    ];
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("resolves the category through the variety's crop when only variety_id is linked", () => {
    const rows = [
      proofRow({
        canonical_id: null,
        canonical_crop_category: null,
        variety_id: "var-1",
        variety_crop_category: "vegetable",
      }),
      proofRow({
        canonical_id: null,
        canonical_crop_category: null,
        variety_id: "var-2",
        variety_crop_category: "flower",
      }),
    ];
    assert.equal(countDistinctVarieties(rows), 1);
  });

  it("requires an approved-or-review status on the evidence", () => {
    const rows = [
      proofRow({ canonical_id: "crop-1", evidence_status: "pending" }),
      proofRow({ canonical_id: "crop-2", evidence_status: "rejected" }),
      proofRow({ canonical_id: "crop-3", evidence_status: "needs_review" }),
      proofRow({ canonical_id: "crop-4", evidence_status: "auto_approved" }),
    ];
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("requires exif_taken_at or captured_at; created_at alone never counts", () => {
    const rows = [
      proofRow({ canonical_id: "crop-1", exif_taken_at: null, captured_at: null }),
      proofRow({ canonical_id: "crop-2", exif_taken_at: null, captured_at: "2024-06-01T00:00:00Z" }),
      proofRow({ canonical_id: "crop-3", exif_taken_at: "2024-06-01T00:00:00Z", captured_at: null }),
    ];
    assert.equal(countDistinctVarieties(rows), 2);
  });

  it("ignores entries without any linked evidence", () => {
    const rows = [
      proofRow({ evidence_id: null, evidence_status: null, exif_taken_at: null }),
      proofRow(),
    ];
    assert.equal(countDistinctVarieties(rows), 1);
  });

  it("is deterministic regardless of row order", () => {
    const rows = [
      proofRow({ grower_crop_id: "gcl-1", variety_id: "var-1" }),
      proofRow({ grower_crop_id: "gcl-2", variety_id: "var-1" }),
      proofRow({ grower_crop_id: "gcl-3", canonical_id: "crop-1", crop_name: " A  B " }),
      proofRow({ grower_crop_id: "gcl-4", canonical_id: "crop-1", crop_name: "a b" }),
      proofRow({ grower_crop_id: "gcl-5", canonical_crop_category: "flower" }),
      proofRow({ grower_crop_id: "gcl-6", evidence_status: "pending" }),
    ];
    const forward = countDistinctVarieties(rows);
    const reversed = countDistinctVarieties([...rows].reverse());
    const shuffled = countDistinctVarieties([rows[2], rows[0], rows[5], rows[1], rows[4], rows[3]]);
    assert.equal(forward, 2);
    assert.equal(reversed, forward);
    assert.equal(shuffled, forward);
  });
});

// ── syncVeggieLoverBadges: tier progression and idempotency ──────────────────

describe("syncVeggieLoverBadges", () => {
  it("returns the actual count with empty arrays below bronze", async () => {
    const client = clientWithVarieties(4);
    const result = await syncVeggieLoverBadges(client, USER);
    assert.deepEqual(result, {
      distinctVarietyCount: 4,
      qualifiedBadgeKeys: [],
      awardedBadgeKeys: [],
    });
    assert.equal(client.inserts.length, 0);
  });

  it("awards bronze at exactly 5 distinct varieties", async () => {
    const client = clientWithVarieties(5);
    const result = await syncVeggieLoverBadges(client, USER);
    assert.equal(result.distinctVarietyCount, 5);
    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_bronze"]);
  });

  it("awards every qualified tier in bronze/silver/gold order", async () => {
    const client = clientWithVarieties(30);
    const result = await syncVeggieLoverBadges(client, USER);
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
  });

  it("records the award-time supporting count in the snapshot, not the threshold", async () => {
    const client = clientWithVarieties(30);
    await syncVeggieLoverBadges(client, USER);
    assert.equal(client.inserts.length, 3);
    for (const insert of client.inserts) {
      assert.equal(insert.award_snapshot.supportingVarietyCount, 30);
      assert.equal(insert.award_snapshot.proofCount, 30);
    }
  });

  it("re-evaluating an existing award is a no-op, not a duplicate insert", async () => {
    const client = clientWithVarieties(5);
    const first = await syncVeggieLoverBadges(client, USER);
    assert.deepEqual(first.awardedBadgeKeys, ["veggie_lover_bronze"]);

    const second = await syncVeggieLoverBadges(client, USER);
    assert.deepEqual(second.qualifiedBadgeKeys, ["veggie_lover_bronze"]);
    assert.deepEqual(second.awardedBadgeKeys, []);
    assert.equal(client.inserts.length, 1);
    assert.equal(
      client.state.awards.filter((a) => a.badge_key === "veggie_lover_bronze").length,
      1
    );
  });

  it("progresses through tiers without re-awarding earned tiers", async () => {
    const client = clientWithVarieties(5);
    await syncVeggieLoverBadges(client, USER);

    // Grow to 13 distinct varieties: silver is newly awarded, bronze is not.
    for (let i = 0; i < 8; i++) {
      const crop = { id: nextId("crop"), category: "vegetable" };
      const variety = { id: nextId("var"), crop_id: crop.id };
      const entry = {
        id: nextId("gcl"),
        user_id: USER,
        canonical_id: crop.id,
        crop_name: `Extra ${i}`,
        variety_id: variety.id,
      };
      client.state.crops.push(crop);
      client.state.cropVarieties.push(variety);
      client.state.library.push(entry);
      client.state.evidence.push({
        id: nextId("ev"),
        user_id: USER,
        grower_crop_id: entry.id,
        status: "auto_approved",
        exif_taken_at: "2024-06-01T00:00:00Z",
        captured_at: null,
      });
    }

    const result = await syncVeggieLoverBadges(client, USER);
    assert.equal(result.distinctVarietyCount, 13);
    assert.deepEqual(result.qualifiedBadgeKeys, ["veggie_lover_bronze", "veggie_lover_silver"]);
    assert.deepEqual(result.awardedBadgeKeys, ["veggie_lover_silver"]);
    assert.equal(client.inserts.length, 2);
  });

  it("does not count flowers, pending evidence, or unlinked entries toward tiers", async () => {
    const client = clientWithVarieties(4);
    // Add a flower with proof, a pending-evidence vegetable, and an unlinked entry.
    const flower = { id: nextId("crop"), category: "flower" };
    const flowerEntry = {
      id: nextId("gcl"),
      user_id: USER,
      canonical_id: flower.id,
      crop_name: "Sunflower",
      variety_id: null,
    };
    client.state.crops.push(flower);
    client.state.library.push(flowerEntry);
    client.state.evidence.push({
      id: nextId("ev"),
      user_id: USER,
      grower_crop_id: flowerEntry.id,
      status: "auto_approved",
      exif_taken_at: "2024-06-01T00:00:00Z",
      captured_at: null,
    });

    const pendingEntry = {
      id: nextId("gcl"),
      user_id: USER,
      canonical_id: client.state.crops[0].id,
      crop_name: "Pending Crop",
      variety_id: null,
    };
    client.state.library.push(pendingEntry);
    client.state.evidence.push({
      id: nextId("ev"),
      user_id: USER,
      grower_crop_id: pendingEntry.id,
      status: "pending",
      exif_taken_at: "2024-06-01T00:00:00Z",
      captured_at: null,
    });

    client.state.library.push({
      id: nextId("gcl"),
      user_id: USER,
      canonical_id: null,
      crop_name: "Unlinked Tomato",
      variety_id: null,
    });

    const result = await syncVeggieLoverBadges(client, USER);
    assert.equal(result.distinctVarietyCount, 4);
    assert.deepEqual(result.qualifiedBadgeKeys, []);
    assert.deepEqual(result.awardedBadgeKeys, []);
  });

  it("rejects when the database client fails", async () => {
    const failing = {
      async query() {
        throw new Error("connection reset");
      },
    };
    await assert.rejects(syncVeggieLoverBadges(failing, USER), /connection reset/);
  });

  it("exposes the 5/12/25 thresholds in bronze/silver/gold order", () => {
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

// ── worker wiring ────────────────────────────────────────────────────────────

describe("profile-derived-worker wiring", () => {
  const workerSource = readFileSync(
    new URL("../profile-derived-worker.mjs", import.meta.url),
    "utf8"
  );

  it("imports syncVeggieLoverBadges from veggie-lover.mjs", () => {
    assert.match(workerSource, /import\s*\{\s*syncVeggieLoverBadges\s*\}\s*from\s*"\.\/veggie-lover\.mjs"/);
  });

  it("calls syncVeggieLoverBadges from the badge sync path", () => {
    const syncBadgesBody = workerSource.match(
      /async function syncBadges\(client, userId\) \{([\s\S]*?)\n\}/
    );
    assert.ok(syncBadgesBody, "syncBadges must exist in the worker");
    assert.match(syncBadgesBody[1], /await syncVeggieLoverBadges\(client, userId\);/);
  });
});
