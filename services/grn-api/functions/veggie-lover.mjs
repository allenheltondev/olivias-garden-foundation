// Veggie Lover badge ladder: proof-based variety depth.

const LADDER = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

function normalizeCropName(name) {
  return (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Entries with a catalog variety are that variety, whatever they are called.
// Without one, the canonical crop plus the grower's name for it tells them apart.
function varietyKey(entry) {
  if (entry.variety_id) return `variety:${entry.variety_id}`;
  return `crop:${entry.canonical_id}:${normalizeCropName(entry.crop_name)}`;
}

// One row per vegetable crop entry that has timestamped photo proof. Upload time
// (created_at) says nothing about when a photo was taken, so it does not count.
async function countDistinctVarieties(client, userId) {
  const { rows } = await client.query(
    `select gcl.variety_id, gcl.canonical_id, gcl.crop_name
     from grower_crop_library gcl
     left join crop_varieties cv on cv.id = gcl.variety_id
     join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
     where gcl.user_id = $1
       and cr.category in ('vegetable', 'veggie')
       and exists (
         select 1 from badge_evidence_submissions bes
         where bes.user_id = $1 and bes.grower_crop_id = gcl.id
           and bes.status in ('auto_approved', 'needs_review')
           and coalesce(bes.exif_taken_at, bes.captured_at) is not null
       )`,
    [userId]
  );
  return new Set(rows.map(varietyKey)).size;
}

// Returns true only when this call inserted the award. The unique index on
// veggie_lover_% keys settles concurrent evaluations via "on conflict".
async function awardOnce(client, userId, { badgeKey, tier, threshold }, distinctVarietyCount) {
  const snapshot = {
    badgeFamily: "variety_depth",
    tier,
    threshold,
    supportingVarietyCount: distinctVarietyCount,
    proofCount: distinctVarietyCount,
  };
  const { rowCount } = await client.query(
    `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
     select $1::uuid, $2::text, now(), null, $3::text, '[]'::jsonb, $4::jsonb
     where not exists (select 1 from badge_award_audit where user_id = $1::uuid and badge_key = $2::text)
     on conflict do nothing`,
    [userId, badgeKey, `Veggie Lover ${tier} awarded: ${threshold}+ distinct vegetable varieties with timestamped photo proof`, JSON.stringify(snapshot)]
  );
  return rowCount > 0;
}

export async function syncVeggieLoverBadges(client, userId) {
  const distinctVarietyCount = await countDistinctVarieties(client, userId);
  const qualified = LADDER.filter((step) => distinctVarietyCount >= step.threshold);

  const awardedBadgeKeys = [];
  for (const step of qualified) {
    if (await awardOnce(client, userId, step, distinctVarietyCount)) {
      awardedBadgeKeys.push(step.badgeKey);
    }
  }

  return {
    distinctVarietyCount,
    qualifiedBadgeKeys: qualified.map((step) => step.badgeKey),
    awardedBadgeKeys,
  };
}
