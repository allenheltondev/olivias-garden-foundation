// Veggie Lover badge ladder: proof-based depth of distinct vegetable varieties.

const TIERS = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

// A catalog variety is identified by its id. Entries without one fall back to the
// catalog crop plus the normalized grower-entered name.
function varietyKey({ variety_id, canonical_id, crop_name }) {
  if (variety_id) return `variety:${variety_id}`;
  const name = (crop_name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return `crop:${canonical_id}:${name}`;
}

async function countProvenVeggieVarieties(client, userId) {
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

async function awardOnce(client, userId, { badgeKey, tier, threshold }, distinctVarietyCount) {
  const existing = await client.query(
    "select id from badge_award_audit where user_id = $1 and badge_key = $2 limit 1",
    [userId, badgeKey]
  );
  if (existing.rows.length > 0) return false;

  // "on conflict" covers a concurrent refresh that inserted after the check above.
  const inserted = await client.query(
    `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
     values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)
     on conflict do nothing`,
    [
      userId,
      badgeKey,
      `Veggie Lover ${tier} awarded: at least ${threshold} distinct vegetable varieties with timestamped photo proof`,
      JSON.stringify({
        badgeFamily: "variety_depth",
        tier,
        threshold,
        supportingVarietyCount: distinctVarietyCount,
        proofCount: distinctVarietyCount,
      }),
    ]
  );
  return inserted.rowCount > 0;
}

export async function syncVeggieLoverBadges(client, userId) {
  const distinctVarietyCount = await countProvenVeggieVarieties(client, userId);
  const qualified = TIERS.filter((t) => distinctVarietyCount >= t.threshold);

  const awardedBadgeKeys = [];
  for (const tier of qualified) {
    if (await awardOnce(client, userId, tier, distinctVarietyCount)) awardedBadgeKeys.push(tier.badgeKey);
  }

  return {
    distinctVarietyCount,
    qualifiedBadgeKeys: qualified.map((t) => t.badgeKey),
    awardedBadgeKeys,
  };
}
