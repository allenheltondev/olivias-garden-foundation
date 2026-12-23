// Flower Power badge ladder (variety depth): distinct flower varieties with photo proof.

const TIERS = [
  { badgeKey: "flower_power_bronze", threshold: 3, label: "Flower Power Bronze" },
  { badgeKey: "flower_power_silver", threshold: 8, label: "Flower Power Silver" },
  { badgeKey: "flower_power_gold", threshold: 15, label: "Flower Power Gold" },
];

// One row per proof-backed flower entry. The dedupe key is the variety id, or
// canonical id + normalized crop name when no variety is linked.
const PROOF_SQL = `
  select distinct
    case
      when gcl.variety_id is not null then 'v:' || gcl.variety_id::text
      else 'c:' || gcl.canonical_id::text || ':' ||
           lower(regexp_replace(btrim(gcl.crop_name), '\\s+', ' ', 'g'))
    end as variety_key
  from grower_crop_library gcl
  left join crop_varieties cv on cv.id = gcl.variety_id
  join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
  where gcl.user_id = $1
    and (gcl.variety_id is not null or gcl.canonical_id is not null)
    and lower(coalesce(cr.category, '')) like '%flower%'
    and exists (
      select 1 from badge_evidence_submissions bes
      where bes.grower_crop_id = gcl.id
        and bes.user_id = $1
        and bes.status in ('auto_approved', 'needs_review')
        and coalesce(bes.exif_taken_at, bes.captured_at) is not null
    )
  order by variety_key`;

const AWARD_SQL = `
  insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
  select $1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb
  where not exists (select 1 from badge_award_audit where user_id = $1 and badge_key = $2)
  returning id`;

export async function syncFlowerPowerBadges(client, userId) {
  const { rows } = await client.query(PROOF_SQL, [userId]);
  const distinctVarietyCount = new Set((rows ?? []).map((r) => r.variety_key)).size;

  const qualifiedBadgeKeys = [];
  const awardedBadgeKeys = [];

  for (const tier of TIERS) {
    if (distinctVarietyCount < tier.threshold) continue;
    qualifiedBadgeKeys.push(tier.badgeKey);
    const snapshot = {
      badgeFamily: "variety_depth",
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    const res = await client.query(AWARD_SQL, [
      userId,
      tier.badgeKey,
      `${tier.label} awarded`,
      JSON.stringify(snapshot),
    ]);
    if ((res?.rowCount ?? 0) > 0) awardedBadgeKeys.push(tier.badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
