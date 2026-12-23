// Flower Power badge ladder: proof-based flower variety depth.

export const FLOWER_POWER_TIERS = [
  { badgeKey: "flower_power_bronze", tier: "bronze", threshold: 3 },
  { badgeKey: "flower_power_silver", tier: "silver", threshold: 8 },
  { badgeKey: "flower_power_gold", tier: "gold", threshold: 15 },
];

// One row per (crop entry, qualifying evidence photo). Only flower-category crops
// with a canonical link and a timestamped, accepted photo are returned.
const PROOF_SQL = `
  select distinct gcl.variety_id::text as variety_id,
         coalesce(gcl.canonical_id, cv.crop_id)::text as canonical_id,
         gcl.crop_name as crop_name
  from grower_crop_library gcl
  join badge_evidence_submissions bes
    on bes.grower_crop_id = gcl.id and bes.user_id = gcl.user_id
  left join crop_varieties cv on cv.id = gcl.variety_id
  join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
  where gcl.user_id = $1
    and lower(trim(coalesce(cr.category, ''))) in ('flower', 'flowers')
    and bes.status in ('auto_approved', 'needs_review')
    and coalesce(bes.exif_taken_at, bes.captured_at) is not null
`;

function normalizeName(name) {
  return String(name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function varietyKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  if (row.canonical_id) return `canonical:${row.canonical_id}:${normalizeName(row.crop_name)}`;
  return null;
}

export function countDistinctVarieties(rows) {
  const keys = new Set();
  for (const row of rows) {
    const key = varietyKey(row);
    if (key) keys.add(key);
  }
  return keys.size;
}

export async function syncFlowerPowerBadges(client, userId) {
  const proof = await client.query(PROOF_SQL, [userId]);
  const distinctVarietyCount = countDistinctVarieties(proof.rows ?? []);

  const qualified = FLOWER_POWER_TIERS.filter((t) => distinctVarietyCount >= t.threshold);
  const qualifiedBadgeKeys = qualified.map((t) => t.badgeKey);
  const awardedBadgeKeys = [];

  for (const t of qualified) {
    const snapshot = {
      badgeFamily: "variety_depth",
      tier: t.tier,
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    const result = await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       select $1::uuid, $2::text, now(), null, $3::text, '[]'::jsonb, $4::jsonb
       where not exists (select 1 from badge_award_audit where user_id = $1::uuid and badge_key = $2::text)`,
      [
        userId,
        t.badgeKey,
        `Flower Power ${t.tier} awarded: ${distinctVarietyCount} distinct flower varieties with photo proof`,
        JSON.stringify(snapshot),
      ]
    );
    if (result.rowCount > 0) awardedBadgeKeys.push(t.badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
