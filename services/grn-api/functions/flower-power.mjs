// Flower Power badge ladder: variety depth across flower crops with photo proof.

const FLOWER_POWER_TIERS = [
  { badgeKey: "flower_power_bronze", threshold: 3 },
  { badgeKey: "flower_power_silver", threshold: 8 },
  { badgeKey: "flower_power_gold", threshold: 15 },
];

function normalizeCropName(name) {
  return (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function varietyKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  return `crop:${row.canonical_id}:${normalizeCropName(row.crop_name)}`;
}

async function countDistinctFlowerVarieties(client, userId) {
  const { rows } = await client.query(
    `select gcl.variety_id, gcl.canonical_id, gcl.crop_name
     from grower_crop_library gcl
     left join crop_varieties cv on cv.id = gcl.variety_id
     join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
     where gcl.user_id = $1
       and lower(cr.category) = 'flower'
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

export async function syncFlowerPowerBadges(client, userId) {
  const distinctVarietyCount = await countDistinctFlowerVarieties(client, userId);
  const qualifiedBadgeKeys = FLOWER_POWER_TIERS
    .filter((t) => distinctVarietyCount >= t.threshold)
    .map((t) => t.badgeKey);

  const snapshot = JSON.stringify({
    badgeFamily: "variety_depth",
    supportingVarietyCount: distinctVarietyCount,
    proofCount: distinctVarietyCount,
  });

  const awardedBadgeKeys = [];
  for (const badgeKey of qualifiedBadgeKeys) {
    // `not exists` skips earlier awards; `on conflict` covers a concurrent
    // worker inserting the same tier (see the flower power unique index).
    const { rowCount } = await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       select $1::uuid, $2::text, now(), null, $3::text, '[]'::jsonb, $4::jsonb
       where not exists (select 1 from badge_award_audit where user_id = $1::uuid and badge_key = $2::text)
       on conflict do nothing`,
      [userId, badgeKey, "Flower Power awarded: distinct flower varieties with timestamped photo proof", snapshot]
    );
    if (rowCount > 0) awardedBadgeKeys.push(badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
