// Veggie Lover badge ladder (proof-based variety depth).
//
// Counts distinct vegetable varieties a grower has successfully grown with
// proof: each counted variety needs a crop entry canonically linked to a
// vegetable-category crop plus at least one timestamped photo evidence
// (status auto_approved/needs_review with exif_taken_at or captured_at).
// Varieties are deduped by variety_id, falling back to canonical_id +
// normalized crop_name when variety_id is absent.
//
// Tiers: bronze >= 5, silver >= 12, gold >= 25 distinct varieties.

export const VEGGIE_LOVER_TIERS = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

// Seeded spelling is 'vegetable'; 'veggie' is also accepted.
const VEGETABLE_CATEGORIES = new Set(["vegetable", "veggie"]);

const CANDIDATE_ROWS_SQL = `
  select gcl.id as grower_crop_id,
         gcl.variety_id,
         gcl.canonical_id,
         gcl.crop_name,
         cr.category as crop_category,
         exists (
           select 1
           from badge_evidence_submissions bes
           where bes.grower_crop_id = gcl.id
             and bes.status in ('auto_approved', 'needs_review')
             and (bes.exif_taken_at is not null or bes.captured_at is not null)
         ) as has_proof
  from grower_crop_library gcl
  left join crop_varieties cv on cv.id = gcl.variety_id
  left join crops cr on cr.id = coalesce(cv.crop_id, gcl.canonical_id)
  where gcl.user_id = $1
`;

const EXISTING_AWARDS_SQL = `
  select badge_key
  from badge_award_audit
  where user_id = $1
    and badge_key in ('veggie_lover_bronze', 'veggie_lover_silver', 'veggie_lover_gold')
`;

const INSERT_AWARD_SQL = `
  insert into badge_award_audit
    (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
  values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)
`;

// trim, lowercase, collapse internal whitespace
function normalizeCropName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function rowField(row, ...names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null) return row[name];
  }
  return null;
}

function isVegetableCategory(row) {
  const category = rowField(row, "crop_category", "cropCategory", "category");
  return VEGETABLE_CATEGORIES.has(String(category ?? "").trim().toLowerCase());
}

function hasProof(row) {
  const flag = rowField(row, "has_proof", "hasProof");
  return flag === true || flag === 1 || flag === "t" || flag === "true";
}

// Dedupe key: variety_id when present, otherwise canonical_id + normalized
// crop_name. Unlinked entries (neither present) return null and never count.
export function varietyDedupeKey(row) {
  const varietyId = rowField(row, "variety_id", "varietyId");
  if (varietyId) return `variety:${varietyId}`;
  const canonicalId = rowField(row, "canonical_id", "canonicalId");
  if (canonicalId) {
    const cropName = rowField(row, "crop_name", "cropName");
    return `canonical:${canonicalId}:${normalizeCropName(cropName)}`;
  }
  return null;
}

// Deterministic count of distinct proven vegetable varieties.
export function countDistinctVarieties(rows) {
  const keys = new Set();
  for (const row of rows ?? []) {
    if (!isVegetableCategory(row)) continue;
    if (!hasProof(row)) continue;
    const key = varietyDedupeKey(row);
    if (key !== null) keys.add(key);
  }
  return keys.size;
}

export function qualifiedTierKeys(distinctVarietyCount) {
  return VEGGIE_LOVER_TIERS.filter((t) => distinctVarietyCount >= t.threshold).map(
    (t) => t.badgeKey
  );
}

export async function syncVeggieLoverBadges(client, userId) {
  const { rows } = await client.query(CANDIDATE_ROWS_SQL, [userId]);
  const distinctVarietyCount = countDistinctVarieties(rows);
  const qualifiedBadgeKeys = qualifiedTierKeys(distinctVarietyCount);

  if (qualifiedBadgeKeys.length === 0) {
    return { distinctVarietyCount, qualifiedBadgeKeys: [], awardedBadgeKeys: [] };
  }

  const existing = await client.query(EXISTING_AWARDS_SQL, [userId]);
  const existingKeys = new Set(
    (existing.rows ?? []).map((r) => rowField(r, "badge_key", "badgeKey"))
  );

  const awardedBadgeKeys = [];
  for (const tier of VEGGIE_LOVER_TIERS) {
    if (!qualifiedBadgeKeys.includes(tier.badgeKey)) continue;
    if (existingKeys.has(tier.badgeKey)) continue;

    // Snapshot records the award-time supporting count, not the tier threshold.
    const snapshot = {
      badgeFamily: "variety_depth",
      tier: tier.tier,
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    await client.query(INSERT_AWARD_SQL, [
      userId,
      tier.badgeKey,
      `Veggie Lover ${tier.tier} awarded: ${distinctVarietyCount} distinct vegetable varieties with timestamped photo proof`,
      JSON.stringify(snapshot),
    ]);
    awardedBadgeKeys.push(tier.badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
