// Veggie Lover badge ladder: proof-based variety depth.
// Counts distinct vegetable varieties that have timestamped, non-rejected photo evidence.

export const VEGGIE_LOVER_TIERS = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

// Dedupe key: variety_id when present, else canonical_id + normalized crop_name.
const COUNT_SQL = `
  select count(distinct variety_key)::int as distinct_variety_count
  from (
    select case
             when gcl.variety_id is not null then 'v:' || gcl.variety_id::text
             else 'c:' || gcl.canonical_id::text || ':' ||
                  lower(regexp_replace(btrim(gcl.crop_name), '\\s+', ' ', 'g'))
           end as variety_key
    from grower_crop_library gcl
    left join crop_varieties cv on cv.id = gcl.variety_id
    join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
    where gcl.user_id = $1
      and (gcl.variety_id is not null or gcl.canonical_id is not null)
      and cr.category in ('vegetable', 'veggie')
      and exists (
        select 1 from badge_evidence_submissions bes
        where bes.user_id = $1
          and bes.grower_crop_id = gcl.id
          and bes.status in ('auto_approved', 'needs_review')
          and coalesce(bes.exif_taken_at, bes.captured_at) is not null
      )
  ) counted`;

const AWARD_SQL = `
  insert into badge_award_audit
    (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
  select $1, $2::text, now(), null, $3, '[]'::jsonb, $4::jsonb
  where not exists (
    select 1 from badge_award_audit where user_id = $1 and badge_key = $2::text
  )`;

export async function syncVeggieLoverBadges(client, userId) {
  const { rows } = await client.query(COUNT_SQL, [userId]);
  const distinctVarietyCount = Math.max(0, Number(rows?.[0]?.distinct_variety_count ?? 0));

  const qualifiedBadgeKeys = [];
  const awardedBadgeKeys = [];

  for (const { badgeKey, tier, threshold } of VEGGIE_LOVER_TIERS) {
    if (distinctVarietyCount < threshold) break;
    qualifiedBadgeKeys.push(badgeKey);
    const snapshot = {
      badgeFamily: "variety_depth",
      tier,
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    const res = await client.query(AWARD_SQL, [
      userId,
      badgeKey,
      `Veggie Lover ${tier} awarded: ${distinctVarietyCount} distinct vegetable varieties with photo proof`,
      JSON.stringify(snapshot),
    ]);
    if ((res?.rowCount ?? 0) > 0) awardedBadgeKeys.push(badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
