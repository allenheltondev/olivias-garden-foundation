// ── Veggie Lover badge ladder (variety depth) ────────────────────────────────

const TIERS = [
  { tier: "bronze", badgeKey: "veggie_lover_bronze", threshold: 5 },
  { tier: "silver", badgeKey: "veggie_lover_silver", threshold: 12 },
  { tier: "gold", badgeKey: "veggie_lover_gold", threshold: 25 },
];

// Catalog variety when known, otherwise the canonical crop plus the grower's
// normalized crop name.
function varietyKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  const name = String(row.crop_name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return `crop:${row.canonical_id}:${name}`;
}

// Vegetable crop entries backed by at least one dated photo of the plant.
async function countDistinctVarieties(client, userId) {
  const { rows } = await client.query(
    `select gcl.variety_id, gcl.canonical_id, gcl.crop_name
     from grower_crop_library gcl
     left join crop_varieties cv on cv.id = gcl.variety_id
     join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
     where gcl.user_id = $1 and cr.category = 'vegetable'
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

async function awardOnce(client, userId, { tier, badgeKey, threshold }, count) {
  const snapshot = {
    badgeFamily: "variety_depth",
    tier,
    threshold,
    supportingVarietyCount: count,
    proofCount: count,
  };
  // `on conflict do nothing` covers a concurrent refresh that inserts between
  // the existence check and this insert (idx_badge_award_veggie_lover_once).
  const { rowCount } = await client.query(
    `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
     select $1::uuid, $2::text, now(), null, $3::text, '[]'::jsonb, $4::jsonb
     where not exists (select 1 from badge_award_audit where user_id = $1::uuid and badge_key = $2::text)
     on conflict do nothing`,
    [userId, badgeKey, `Veggie Lover ${tier} awarded: ${threshold}+ distinct vegetable varieties with photo proof`, JSON.stringify(snapshot)]
  );
  return rowCount > 0;
}

export async function syncVeggieLoverBadges(client, userId) {
  const distinctVarietyCount = await countDistinctVarieties(client, userId);
  const qualified = TIERS.filter((t) => distinctVarietyCount >= t.threshold);

  const awardedBadgeKeys = [];
  for (const tier of qualified) {
    if (await awardOnce(client, userId, tier, distinctVarietyCount)) {
      awardedBadgeKeys.push(tier.badgeKey);
    }
  }

  return {
    distinctVarietyCount,
    qualifiedBadgeKeys: qualified.map((t) => t.badgeKey),
    awardedBadgeKeys,
  };
}
