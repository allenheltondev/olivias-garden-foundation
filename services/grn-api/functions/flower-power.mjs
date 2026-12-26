// ── flower power ladder ──────────────────────────────────────────────────────
// Variety depth: distinct flower varieties grown with timestamped photo proof.

const FLOWER_POWER_TIERS = [
  { badgeKey: "flower_power_bronze", tier: "Bronze", minVarieties: 3 },
  { badgeKey: "flower_power_silver", tier: "Silver", minVarieties: 8 },
  { badgeKey: "flower_power_gold", tier: "Gold", minVarieties: 15 },
];

// variety_id is the canonical identity; without one, fall back to the catalog
// crop plus the normalized name the grower gave it.
function varietyKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  if (!row.canonical_id) return null;
  const name = String(row.crop_name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return `canonical:${row.canonical_id}:${name}`;
}

async function countDistinctFlowerVarieties(client, userId) {
  const { rows } = await client.query(
    `select gcl.variety_id, gcl.canonical_id, gcl.crop_name
     from grower_crop_library gcl
     left join crop_varieties cv on cv.id = gcl.variety_id
     join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
     where gcl.user_id = $1
       and lower(trim(cr.category)) = 'flower'
       and exists (
         select 1 from badge_evidence_submissions bes
         where bes.grower_crop_id = gcl.id and bes.user_id = $1
           and bes.status in ('auto_approved','needs_review')
           and coalesce(bes.exif_taken_at, bes.captured_at) is not null
       )`,
    [userId]
  );
  return new Set(rows.map(varietyKey).filter(Boolean)).size;
}

// Returns true only when this call inserted the award.
async function awardTier(client, userId, { badgeKey, tier, minVarieties }, distinctVarietyCount) {
  const existing = await client.query(
    "select id from badge_award_audit where user_id = $1 and badge_key = $2 limit 1",
    [userId, badgeKey]
  );
  if (existing.rows.length > 0) return false;

  // "on conflict do nothing" covers a concurrent refresh winning the race; the
  // unique index idx_badge_award_flower_power_once backs it.
  const inserted = await client.query(
    `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
     values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)
     on conflict do nothing`,
    [
      userId,
      badgeKey,
      `Flower Power ${tier} awarded: ${minVarieties}+ distinct flower varieties with timestamped photo proof`,
      JSON.stringify({
        badgeFamily: "variety_depth",
        supportingVarietyCount: distinctVarietyCount,
        proofCount: distinctVarietyCount,
      }),
    ]
  );
  return inserted.rowCount > 0;
}

export async function syncFlowerPowerBadges(client, userId) {
  const distinctVarietyCount = await countDistinctFlowerVarieties(client, userId);
  const qualified = FLOWER_POWER_TIERS.filter((t) => distinctVarietyCount >= t.minVarieties);

  const awardedBadgeKeys = [];
  for (const tier of qualified) {
    if (await awardTier(client, userId, tier, distinctVarietyCount)) {
      awardedBadgeKeys.push(tier.badgeKey);
    }
  }

  return {
    distinctVarietyCount,
    qualifiedBadgeKeys: qualified.map((t) => t.badgeKey),
    awardedBadgeKeys,
  };
}
