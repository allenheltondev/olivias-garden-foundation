import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  FLOWER_POWER_TIERS,
  summarizeFlowerVarieties,
  syncFlowerPowerBadges,
} from "../flower-power-badges.mjs";

let sequence = 0;

function proof(overrides = {}) {
  sequence += 1;
  const id = String(sequence).padStart(4, "0");
  return {
    grower_crop_id: `entry-${id}`,
    canonical_id: "zinnia-id",
    crop_name: "Zinnia",
    common_name: "Zinnia",
    variety_id: null,
    variety_name: null,
    catalog_varieties: [],
    photo_ref: `journal-photos/u/${id}`,
    proof_at: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)),
    proof_id: id,
    source: "journal_note",
    ...overrides,
  };
}

const distinctCrops = (count) =>
  Array.from({ length: count }, (_, i) =>
    proof({ canonical_id: `crop-${i}`, crop_name: `Flower ${i}`, common_name: `Flower ${i}` })
  );

/** Stands in for Postgres: serves proof rows and applies the award's `not exists`. */
function fakeClient(rows) {
  const awards = new Map();
  return {
    awards,
    rows,
    async query(sql, params) {
      if (!sql.includes("insert into badge_award_audit")) return { rows: this.rows };
      const [, badgeKey, , evidenceIds, snapshot] = params;
      if (!awards.has(badgeKey)) {
        awards.set(badgeKey, { evidenceIds: JSON.parse(evidenceIds), snapshot: JSON.parse(snapshot) });
      }
      return { rows: [] };
    },
  };
}

describe("summarizeFlowerVarieties", () => {
  it("counts a variety once however many entries and photos prove it", () => {
    const rows = [
      proof({ variety_id: "v1", variety_name: "Queen Lime" }),
      proof({ variety_id: "v1", variety_name: "Queen Lime", crop_name: "Front bed zinnia" }),
      proof({ canonical_id: "cosmos-id", crop_name: "Cosmos", common_name: "Cosmos" }),
      proof({ canonical_id: "cosmos-id", crop_name: " COSMOS ", common_name: "Cosmos" }),
    ];

    const summary = summarizeFlowerVarieties(rows);

    assert.equal(summary.varietyCount, 2);
    assert.equal(summary.proofCount, 4);
    assert.deepEqual(summary.varietyKeys, ["crop:cosmos-id", "variety:v1"]);
  });

  it("uses a normalized name when there is no variety id", () => {
    const summary = summarizeFlowerVarieties([
      proof({ crop_name: "Queen Lime Zinnia" }),
      proof({ crop_name: "zinnia - queen   lime" }),
      proof({ crop_name: "Queen Lime" }),
      proof({ crop_name: "Envy" }),
    ]);

    assert.deepEqual(summary.varietyKeys, ["name:zinnia-id:envy", "name:zinnia-id:queen lime"]);
  });

  it("matches a typed variety name to the catalog variety", () => {
    const catalog_varieties = [{ id: "v1", name: "Queen Lime" }];
    const summary = summarizeFlowerVarieties([
      proof({ variety_id: "v1", variety_name: "Queen Lime", catalog_varieties }),
      proof({ crop_name: "Queen Lime Zinnia", catalog_varieties }),
    ]);

    assert.deepEqual(summary.varietyKeys, ["variety:v1"]);
    assert.deepEqual(summary.varieties, ["Queen Lime (Zinnia)"]);
  });

  it("does not count an unnamed entry beside a named variety of the same crop", () => {
    const summary = summarizeFlowerVarieties([proof(), proof({ crop_name: "Envy" })]);

    assert.equal(summary.varietyCount, 1);
    assert.equal(summary.proofCount, 1);
  });

  it("lets one photo prove only one crop entry", () => {
    const rows = distinctCrops(3).map((row) => ({ ...row, photo_ref: "journal-photos/u/same" }));

    assert.equal(summarizeFlowerVarieties(rows).varietyCount, 1);
  });

  it("gives the same answer for any row order", () => {
    const rows = [
      ...distinctCrops(4),
      proof({ crop_name: "Envy", source: "evidence_submission" }),
      proof({ crop_name: "envy" }),
      proof({ photo_ref: "shared", canonical_id: "a", crop_name: "A", common_name: "A" }),
      proof({ photo_ref: "shared", canonical_id: "b", crop_name: "B", common_name: "B" }),
    ];

    assert.deepEqual(summarizeFlowerVarieties([...rows].reverse()), summarizeFlowerVarieties(rows));
  });

  it("is empty without proof", () => {
    const summary = summarizeFlowerVarieties([]);

    assert.equal(summary.varietyCount, 0);
    assert.equal(summary.latestProofAt, null);
  });
});

describe("syncFlowerPowerBadges", () => {
  it("defines the ladder from the issue", () => {
    assert.deepEqual(
      FLOWER_POWER_TIERS.map((t) => [t.badgeKey, t.minVarieties]),
      [["flower_power_bronze", 3], ["flower_power_silver", 8], ["flower_power_gold", 15]]
    );
  });

  for (const [count, expected] of [
    [2, []],
    [3, ["flower_power_bronze"]],
    [7, ["flower_power_bronze"]],
    [8, ["flower_power_bronze", "flower_power_silver"]],
    [14, ["flower_power_bronze", "flower_power_silver"]],
    [15, ["flower_power_bronze", "flower_power_silver", "flower_power_gold"]],
  ]) {
    it(`awards ${expected.length} tier(s) for ${count} varieties`, async () => {
      const client = fakeClient(distinctCrops(count));

      await syncFlowerPowerBadges(client, "user-1");

      assert.deepEqual([...client.awards.keys()], expected);
    });
  }

  it("progresses without rewriting earlier awards", async () => {
    const client = fakeClient(distinctCrops(3));
    await syncFlowerPowerBadges(client, "user-1");

    client.rows = distinctCrops(8);
    await syncFlowerPowerBadges(client, "user-1");
    await syncFlowerPowerBadges(client, "user-1");

    assert.equal(client.awards.size, 2);
    assert.equal(client.awards.get("flower_power_bronze").snapshot.varietyCount, 3);
    assert.equal(client.awards.get("flower_power_silver").snapshot.varietyCount, 8);
  });

  it("records the variety count and supporting evidence on the award", async () => {
    const rows = distinctCrops(3);
    rows[0].source = "evidence_submission";
    const client = fakeClient(rows);

    await syncFlowerPowerBadges(client, "user-1");

    const { snapshot, evidenceIds } = client.awards.get("flower_power_bronze");
    assert.equal(snapshot.badgeFamily, "variety_depth");
    assert.equal(snapshot.tier, "bronze");
    assert.equal(snapshot.varietyCount, 3);
    assert.equal(snapshot.proofCount, 3);
    assert.equal(snapshot.varieties.length, 3);
    assert.equal(snapshot.journalNoteIds.length, 2);
    assert.deepEqual(evidenceIds, [rows[0].proof_id]);
  });
});
