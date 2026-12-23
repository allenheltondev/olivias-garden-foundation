// Flower Power badge ladder (family: variety depth) — issue #123.
//
// Awards bronze/silver/gold badges for growers who cultivate distinct flower
// varieties with timestamped photo proof:
//   flower_power_bronze >= 3, flower_power_silver >= 8, flower_power_gold >= 15.
//
// Counting rules:
// - A crop entry counts only when it is canonically linked to a flower-category
//   crop (via canonical_id -> crops, or via variety_id -> crop_varieties ->
//   crops) and is supported by at least one evidence photo with status
//   'auto_approved' or 'needs_review' and a non-null exif_taken_at or
//   captured_at. created_at alone never qualifies; 'pending'/'rejected'
//   evidence, unlinked entries, and non-flower crops do not count.
// - Varieties are deduped by variety_id; when variety_id is absent but
//   canonical_id is present, the dedupe key is canonical_id + crop_name
//   normalized (trim, lowercase, collapse whitespace).
//
// The SQL below only fetches the raw facts for the user's crop entries; every
// counting rule is applied by the pure functions in this module so the count
// is deterministic and unit-testable without a database. Database/client
// failures propagate as rejections — there is no success-shaped error return.

export const FLOWER_POWER_TIERS = [
  { badgeKey: "flower_power_bronze", tier: "bronze", threshold: 3 },
  { badgeKey: "flower_power_silver", tier: "silver", threshold: 8 },
  { badgeKey: "flower_power_gold", tier: "gold", threshold: 15 },
];

const FLOWER_POWER_BADGE_KEYS = FLOWER_POWER_TIERS.map((t) => t.badgeKey);

const QUALIFYING_EVIDENCE_STATUSES = new Set(["auto_approved", "needs_review"]);

// Raw facts per crop entry: one row per (entry x linked evidence photo).
// Filtering happens in JS so every counting rule stays in one testable place.
const ENTRY_FACTS_SQL = `
select
  gcl.id as entry_id,
  gcl.variety_id as variety_id,
  gcl.canonical_id as canonical_id,
  gcl.crop_name as crop_name,
  canonical_crop.category as canonical_crop_category,
  variety_crop.category as variety_crop_category,
  evidence.id as evidence_id,
  evidence.status as evidence_status,
  evidence.exif_taken_at as evidence_exif_taken_at,
  evidence.captured_at as evidence_captured_at
from grower_crop_library gcl
left join crops canonical_crop on canonical_crop.id = gcl.canonical_id
left join crop_varieties cv on cv.id = gcl.variety_id
left join crops variety_crop on variety_crop.id = cv.crop_id
left join badge_evidence_submissions evidence on evidence.grower_crop_id = gcl.id
where gcl.user_id = $1`;

export function normalizeVarietyName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function isFlowerCategory(category) {
  return String(category ?? "").trim().toLowerCase() === "flower";
}

// created_at is deliberately not consulted: only exif_taken_at/captured_at
// prove when the photo was taken.
export function isQualifyingEvidence(status, exifTakenAt, capturedAt) {
  return (
    QUALIFYING_EVIDENCE_STATUSES.has(String(status ?? "").trim().toLowerCase()) &&
    (exifTakenAt != null || capturedAt != null)
  );
}

export function varietyDedupeKey({ varietyId, canonicalId, cropName }) {
  if (varietyId != null && varietyId !== "") return `variety:${varietyId}`;
  if (canonicalId != null && canonicalId !== "") {
    return `canonical:${canonicalId}:${normalizeVarietyName(cropName)}`;
  }
  return null;
}

// rows: one per (crop entry x linked evidence photo) as returned by
// ENTRY_FACTS_SQL. Returns the number of distinct deduped flower varieties
// that have at least one qualifying evidence photo.
export function countDistinctFlowerVarieties(rows) {
  const entries = new Map();
  for (const row of rows) {
    const entryId = String(row.entry_id);
    let entry = entries.get(entryId);
    if (!entry) {
      entry = {
        varietyId: row.variety_id == null ? null : String(row.variety_id),
        canonicalId: row.canonical_id == null ? null : String(row.canonical_id),
        cropName: row.crop_name,
        isFlower:
          isFlowerCategory(row.canonical_crop_category) ||
          isFlowerCategory(row.variety_crop_category),
        hasProof: false,
      };
      entries.set(entryId, entry);
    }
    if (
      row.evidence_id != null &&
      isQualifyingEvidence(
        row.evidence_status,
        row.evidence_exif_taken_at,
        row.evidence_captured_at
      )
    ) {
      entry.hasProof = true;
    }
  }

  const keys = new Set();
  for (const entry of entries.values()) {
    if (!entry.isFlower || !entry.hasProof) continue;
    const key = varietyDedupeKey(entry);
    if (key != null) keys.add(key);
  }
  return keys.size;
}

// Every qualified tier, in bronze/silver/gold order.
export function qualifiedBadgeKeys(distinctVarietyCount) {
  return FLOWER_POWER_TIERS.filter((t) => distinctVarietyCount >= t.threshold).map(
    (t) => t.badgeKey
  );
}

export async function syncFlowerPowerBadges(client, userId) {
  const { rows } = await client.query(ENTRY_FACTS_SQL, [userId]);
  const distinctVarietyCount = countDistinctFlowerVarieties(rows);
  const qualified = qualifiedBadgeKeys(distinctVarietyCount);

  const awardedBadgeKeys = [];
  if (qualified.length > 0) {
    const existing = await client.query(
      `select badge_key from badge_award_audit
       where user_id = $1
         and badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold')`,
      [userId]
    );
    const alreadyAwarded = new Set(existing.rows.map((r) => String(r.badge_key)));

    for (const tier of FLOWER_POWER_TIERS) {
      // Re-evaluating an existing award is a no-op, never a duplicate insert.
      if (!qualified.includes(tier.badgeKey) || alreadyAwarded.has(tier.badgeKey)) continue;

      // The snapshot records the award-time supporting count, not the tier
      // threshold, so the profile can show the evidence behind the award.
      const snapshot = {
        badgeFamily: "variety_depth",
        supportingVarietyCount: distinctVarietyCount,
        proofCount: distinctVarietyCount,
      };
      await client.query(
        `insert into badge_award_audit
           (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
         values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)`,
        [
          userId,
          tier.badgeKey,
          `Flower Power ${tier.tier} awarded: ${distinctVarietyCount} distinct flower varieties with timestamped photo proof`,
          JSON.stringify(snapshot),
        ]
      );
      awardedBadgeKeys.push(tier.badgeKey);
    }
  }

  return { distinctVarietyCount, qualifiedBadgeKeys: qualified, awardedBadgeKeys };
}

export { FLOWER_POWER_BADGE_KEYS };
