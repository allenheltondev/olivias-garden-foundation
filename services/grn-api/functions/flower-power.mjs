// Flower Power badge ladder (proof-based variety depth).
//
// Tiers: bronze >= 3, silver >= 8, gold >= 15 distinct flower varieties with proof.
// A variety counts only when the grower_crop_library entry is canonically linked
// to a flower-category crop AND has at least one evidence photo with status
// 'auto_approved' or 'needs_review' and a real capture timestamp (exif_taken_at
// or captured_at — created_at alone does not count).
//
// Dedupe: by variety_id when present; otherwise by canonical_id + normalized
// crop_name (trim, lowercase, collapse whitespace).

export const FLOWER_POWER_TIERS = [
  { badgeKey: "flower_power_bronze", tier: "bronze", threshold: 3 },
  { badgeKey: "flower_power_silver", tier: "silver", threshold: 8 },
  { badgeKey: "flower_power_gold", tier: "gold", threshold: 15 },
];

// Count distinct flower varieties with qualifying photo proof for a user.
// Returns the deduped variety count. Deterministic: same inputs, same count.
async function countDistinctFlowerVarieties(client, userId) {
  const { rows } = await client.query(
    `with flower_crops as (
       select gcl.id as grower_crop_id,
              gcl.variety_id,
              gcl.canonical_id,
              gcl.crop_name
       from grower_crop_library gcl
       join crops c on c.id = gcl.canonical_id
       where gcl.user_id = $1
         and gcl.canonical_id is not null
         and lower(coalesce(c.category, '')) = 'flower'
     ),
     proven_crops as (
       select distinct fc.grower_crop_id, fc.variety_id, fc.canonical_id, fc.crop_name
       from flower_crops fc
       where exists (
         select 1 from badge_evidence_submissions bes
         where bes.grower_crop_id = fc.grower_crop_id
           and bes.user_id = $1
           and bes.status in ('auto_approved', 'needs_review')
           and (bes.exif_taken_at is not null or bes.captured_at is not null)
       )
     )
     select count(*)::int as distinct_variety_count
     from (
       select distinct
         case
           when variety_id is not null then 'variety:' || variety_id::text
           else 'canonical:' || canonical_id::text || ':' ||
                lower(regexp_replace(trim(crop_name), '\\s+', ' ', 'g'))
         end as dedupe_key
       from proven_crops
     ) deduped`,
    [userId]
  );
  return rows[0]?.distinct_variety_count ?? 0;
}

// Load existing flower_power awards for idempotent re-evaluation.
async function loadExistingAwards(client, userId) {
  const { rows } = await client.query(
    `select badge_key from badge_award_audit
     where user_id = $1 and badge_key = any($2::text[])`,
    [userId, FLOWER_POWER_TIERS.map((t) => t.badgeKey)]
  );
  return new Set(rows.map((r) => r.badge_key));
}

/**
 * Sync Flower Power badges for a user. Idempotent: re-evaluating an existing
 * award is a no-op. Database/client failures reject the promise.
 *
 * @param {{query: (sql: string, params?: any[]) => Promise<{rows: any[], rowCount: number}>}} client
 * @param {string} userId
 * @returns {Promise<{distinctVarietyCount: number, qualifiedBadgeKeys: string[], awardedBadgeKeys: string[]}>}
 */
export async function syncFlowerPowerBadges(client, userId) {
  const distinctVarietyCount = await countDistinctFlowerVarieties(client, userId);

  const qualifiedBadgeKeys = FLOWER_POWER_TIERS
    .filter((t) => distinctVarietyCount >= t.threshold)
    .map((t) => t.badgeKey);

  if (qualifiedBadgeKeys.length === 0) {
    return { distinctVarietyCount, qualifiedBadgeKeys: [], awardedBadgeKeys: [] };
  }

  const existing = await loadExistingAwards(client, userId);
  const awardedBadgeKeys = [];

  for (const tier of FLOWER_POWER_TIERS) {
    if (distinctVarietyCount < tier.threshold) continue;
    if (existing.has(tier.badgeKey)) continue;

    const snapshot = {
      badgeFamily: "variety_depth",
      tier: tier.tier,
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

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
