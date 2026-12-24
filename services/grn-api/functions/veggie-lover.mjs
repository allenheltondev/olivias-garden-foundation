export const VEGGIE_LOVER_TIERS = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

// One row per (crop entry) that is canonically linked to a vegetable crop and has
// at least one timestamped, usable evidence photo. Dedupe key is computed here.
const QUALIFYING_VARIETIES_SQL = `
  select distinct
    case
      when gcl.variety_id is not null then 'v:' || gcl.variety_id::text
      else 'c:' || gcl.canonical_id::text || ':' || regexp_replace(lower(btrim(gcl.crop_name)), '\\s+', ' ', 'g')
    end as variety_key
  from grower_crop_library gcl
  join crops cr on cr.id = gcl.canonical_id
  where gcl.user_id = $1
    and cr.category in ('vegetable', 'veggie')
    and exists (
      select 1 from badge_evidence_submissions bes
      where bes.user_id = gcl.user_id
        and bes.grower_crop_id = gcl.id
        and bes.status in ('auto_approved', 'needs_review')
        and coalesce(bes.exif_taken_at, bes.captured_at) is not null
    )
  order by variety_key`;

export async function syncVeggieLoverBadges(client, userId) {
  const { rows } = await client.query(QUALIFYING_VARIETIES_SQL, [userId]);
  const distinctVarietyCount = new Set((rows ?? []).map((r) => r.variety_key)).size;

  const qualified = VEGGIE_LOVER_TIERS.filter((t) => distinctVarietyCount >= t.threshold);
  const qualifiedBadgeKeys = qualified.map((t) => t.badgeKey);
  const awardedBadgeKeys = [];
  if (qualified.length === 0) {
    return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
  }

  const existing = await client.query(
    "select badge_key from badge_award_audit where user_id = $1 and badge_key = any($2::text[])",
    [userId, qualifiedBadgeKeys]
  );
  const already = new Set((existing.rows ?? []).map((r) => r.badge_key));

  for (const t of qualified) {
    if (already.has(t.badgeKey)) continue;
    await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)`,
      [
        userId,
        t.badgeKey,
        `Veggie Lover ${t.tier} awarded: ${distinctVarietyCount} distinct vegetable varieties with timestamped photo proof`,
        JSON.stringify({
          badgeFamily: "variety_depth",
          tier: t.tier,
          threshold: t.threshold,
          supportingVarietyCount: distinctVarietyCount,
          proofCount: distinctVarietyCount,
        }),
      ]
    );
    awardedBadgeKeys.push(t.badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
