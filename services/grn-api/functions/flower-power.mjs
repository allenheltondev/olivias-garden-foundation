// Flower Power badge ladder: variety depth in flowers, backed by photo proof.

const FLOWER_POWER_TIERS = [
  { badgeKey: "flower_power_bronze", tier: "bronze", threshold: 3 },
  { badgeKey: "flower_power_silver", tier: "silver", threshold: 8 },
  { badgeKey: "flower_power_gold", tier: "gold", threshold: 15 },
];

function normalizeCropName(name) {
  return String(name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

// The canonical variety id wins; entries without one fall back to the catalog
// crop plus the normalized name the grower gave it.
function varietyKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  return `crop:${row.canonical_id}:${normalizeCropName(row.crop_name)}`;
}

async function countFlowerVarieties(client, userId) {
  const { rows } = await client.query(
    `select gcl.variety_id::text as variety_id, gcl.canonical_id::text as canonical_id, gcl.crop_name
     from grower_crop_library gcl
     left join crop_varieties cv on cv.id = gcl.variety_id
     join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
     where gcl.user_id = $1 and lower(trim(cr.category)) = 'flower'
       and exists (
         select 1 from badge_evidence_submissions bes
         where bes.user_id = $1 and bes.grower_crop_id = gcl.id
           and bes.status in ('auto_approved','needs_review')
           and coalesce(bes.exif_taken_at, bes.captured_at) is not null
       )`,
    [userId]
  );
  return new Set(rows.map(varietyKey)).size;
}

async function awardOnce(client, userId, { badgeKey, tier, threshold }, distinctVarietyCount) {
  const existing = await client.query(
    "select id from badge_award_audit where user_id = $1 and badge_key = $2 limit 1",
    [userId, badgeKey]
  );
  if (existing.rows.length > 0) return false;

  const snapshot = {
    badgeFamily: "variety_depth",
    tier,
    threshold,
    supportingVarietyCount: distinctVarietyCount,
    proofCount: distinctVarietyCount,
  };
  // "on conflict" covers a concurrent refresh that inserted after the check above.
  const inserted = await client.query(
    `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
     values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)
     on conflict do nothing`,
    [userId, badgeKey, `Flower Power ${tier} awarded: distinct flower varieties with timestamped photo proof`, JSON.stringify(snapshot)]
  );
  return inserted.rowCount > 0;
}

export async function syncFlowerPowerBadges(client, userId) {
  const distinctVarietyCount = await countFlowerVarieties(client, userId);
  const qualifiedBadgeKeys = [];
  const awardedBadgeKeys = [];

  for (const step of FLOWER_POWER_TIERS) {
    if (distinctVarietyCount < step.threshold) continue;
    qualifiedBadgeKeys.push(step.badgeKey);
    if (await awardOnce(client, userId, step, distinctVarietyCount)) {
      awardedBadgeKeys.push(step.badgeKey);
    }
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
