// Flower Power: variety-depth badge ladder for growers who have photo proof of
// distinct flower varieties.

const FLOWER_POWER_TIERS = [
  { tier: "bronze", badgeKey: "flower_power_bronze", minVarieties: 3 },
  { tier: "silver", badgeKey: "flower_power_silver", minVarieties: 8 },
  { tier: "gold", badgeKey: "flower_power_gold", minVarieties: 15 },
];

// A catalog variety is one variety however many library entries point at it.
// Without one, the entry's own name tells varieties of the same crop apart.
function varietyKey({ variety_id: varietyId, canonical_id: canonicalId, crop_name: cropName }) {
  if (varietyId) return `variety:${varietyId}`;
  const name = (cropName ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return `crop:${canonicalId}:${name}`;
}

async function countDistinctProvenFlowerVarieties(client, userId) {
  const { rows } = await client.query(
    `select gcl.variety_id, gcl.canonical_id, gcl.crop_name
     from grower_crop_library gcl
     left join crop_varieties cv on cv.id = gcl.variety_id
     join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
     where gcl.user_id = $1
       and lower(trim(cr.category)) = 'flower'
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

// Returns true only when this call inserted the award. `not exists` makes a
// re-evaluation a no-op; the unique index behind `on conflict` covers two
// workers evaluating the same user at once.
async function insertAwardOnce(client, userId, { tier, badgeKey }, distinctVarietyCount) {
  const snapshot = {
    badgeFamily: "variety_depth",
    tier,
    supportingVarietyCount: distinctVarietyCount,
    proofCount: distinctVarietyCount,
  };
  const { rowCount } = await client.query(
    `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
     select $1::uuid, $2::text, now(), null, $3::text, '[]'::jsonb, $4::jsonb
     where not exists (select 1 from badge_award_audit where user_id = $1::uuid and badge_key = $2::text)
     on conflict do nothing`,
    [userId, badgeKey, `Flower Power ${tier} awarded: distinct flower varieties with timestamped photo proof`, JSON.stringify(snapshot)]
  );
  return rowCount > 0;
}

export async function syncFlowerPowerBadges(client, userId) {
  const distinctVarietyCount = await countDistinctProvenFlowerVarieties(client, userId);
  const qualified = FLOWER_POWER_TIERS.filter((t) => distinctVarietyCount >= t.minVarieties);

  const awardedBadgeKeys = [];
  for (const tier of qualified) {
    if (await insertAwardOnce(client, userId, tier, distinctVarietyCount)) {
      awardedBadgeKeys.push(tier.badgeKey);
    }
  }

  return {
    distinctVarietyCount,
    qualifiedBadgeKeys: qualified.map((t) => t.badgeKey),
    awardedBadgeKeys,
  };
}
