// Veggie Lover badge ladder (variety depth family).
//
// Awards veggie_lover_bronze / veggie_lover_silver / veggie_lover_gold when a
// grower has enough *distinct* vegetable varieties with timestamped photo
// proof. Counting rules (deterministic, deduped):
//   - the grower crop entry must be canonically linked to a vegetable-category
//     crop (crops.category = 'vegetable'; 'veggie' also accepted), either
//     directly via canonical_id or through variety_id -> crop_varieties;
//   - at least one linked evidence photo with status 'auto_approved' or
//     'needs_review' and a real capture timestamp (exif_taken_at or
//     captured_at; created_at alone does not count);
//   - dedupe by variety_id, falling back to canonical_id + normalized
//     crop_name (trim, lowercase, collapse whitespace) when variety_id is
//     absent. Unlinked entries never count.
//
// The client is injected (`client.query(sql, params)` -> {rows, rowCount}) so
// this module stays importable without a database. Database/client failures
// reject the returned promise; there is no success-shaped error return.

export const VEGGIE_LOVER_TIERS = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

const VEGETABLE_CATEGORIES = new Set(["vegetable", "veggie"]);
const COUNTED_EVIDENCE_STATUSES = new Set(["auto_approved", "needs_review"]);

const BADGE_FAMILY = "variety_depth";

// One row per (grower crop entry x linked evidence photo). Rule evaluation
// happens in JS so the counting logic is explicit and deterministic; the SQL
// only resolves the canonical links.
const VARIETY_PROOF_SQL = `
select
  gcl.id::text as grower_crop_id,
  gcl.variety_id::text as variety_id,
  gcl.canonical_id::text as canonical_id,
  gcl.crop_name,
  c.category as canonical_crop_category,
  vc.category as variety_crop_category,
  bes.id::text as evidence_id,
  bes.status::text as evidence_status,
  bes.exif_taken_at,
  bes.captured_at
from grower_crop_library gcl
left join crops c on c.id = gcl.canonical_id
left join crop_varieties cv on cv.id = gcl.variety_id
left join crops vc on vc.id = cv.crop_id
left join badge_evidence_submissions bes
  on bes.grower_crop_id = gcl.id and bes.user_id = gcl.user_id
where gcl.user_id = $1`;

const EXISTING_AWARDS_SQL = `
select badge_key
from badge_award_audit
where user_id = $1
  and badge_key in ('veggie_lover_bronze', 'veggie_lover_silver', 'veggie_lover_gold')`;

const INSERT_AWARD_SQL = `
insert into badge_award_audit
  (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
values
  ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)`;

function normalizeCropName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function isVegetableCategory(category) {
  return VEGETABLE_CATEGORIES.has(String(category ?? "").trim().toLowerCase());
}

function hasCountableProof(row) {
  if (!COUNTED_EVIDENCE_STATUSES.has(String(row.evidence_status ?? ""))) return false;
  // created_at alone never counts: a real capture timestamp is required.
  return row.exif_taken_at != null || row.captured_at != null;
}

// Dedupe key for a linked entry: variety_id wins; otherwise the canonical
// crop plus the normalized crop name. Unlinked entries return null.
function varietyDedupeKey(row) {
  if (row.variety_id != null) return `variety:${row.variety_id}`;
  if (row.canonical_id != null) {
    return `canonical:${row.canonical_id}|${normalizeCropName(row.crop_name)}`;
  }
  return null;
}

// The category check follows the canonical link first (canonical_id -> crops),
// falling back to the variety's crop when only variety_id is present.
function resolvedCropCategory(row) {
  if (row.canonical_id != null) return row.canonical_crop_category;
  if (row.variety_id != null) return row.variety_crop_category;
  return null;
}

// Collapse the joined rows into the set of distinct, proof-backed vegetable
// varieties and return the deduped count.
export function countDistinctVarieties(rows) {
  const provenCropIds = new Set();
  for (const row of rows) {
    if (row.evidence_id == null) continue;
    if (!hasCountableProof(row)) continue;
    provenCropIds.add(row.grower_crop_id);
  }

  const seen = new Set();
  for (const row of rows) {
    if (!provenCropIds.has(row.grower_crop_id)) continue;
    if (!isVegetableCategory(resolvedCropCategory(row))) continue;
    const key = varietyDedupeKey(row);
    if (key == null || seen.has(key)) continue;
    seen.add(key);
  }

  return seen.size;
}

export async function syncVeggieLoverBadges(client, userId) {
  const { rows } = await client.query(VARIETY_PROOF_SQL, [userId]);
  const distinctVarietyCount = countDistinctVarieties(rows);

  const qualifiedBadgeKeys = VEGGIE_LOVER_TIERS
    .filter((t) => distinctVarietyCount >= t.threshold)
    .map((t) => t.badgeKey);

  const awardedBadgeKeys = [];
  if (qualifiedBadgeKeys.length === 0) {
    return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
  }

  const existing = await client.query(EXISTING_AWARDS_SQL, [userId]);
  const alreadyAwarded = new Set(existing.rows.map((r) => r.badge_key));

  for (const tier of VEGGIE_LOVER_TIERS) {
    if (distinctVarietyCount < tier.threshold) continue;
    if (alreadyAwarded.has(tier.badgeKey)) continue;

    const snapshot = {
      badgeFamily: BADGE_FAMILY,
      tier: tier.tier,
      threshold: tier.threshold,
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    await client.query(INSERT_AWARD_SQL, [
      userId,
      tier.badgeKey,
      `Veggie Lover ${tier.tier} awarded: ${distinctVarietyCount} distinct vegetable varieties with timestamped photo proof (threshold ${tier.threshold})`,
      JSON.stringify(snapshot),
    ]);
    awardedBadgeKeys.push(tier.badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
