// Veggie Lover badge ladder: distinct, proof-backed vegetable varieties.

export const VEGGIE_LOVER_TIERS = [
  { badgeKey: "veggie_lover_bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", threshold: 25 },
];

const VEGGIE_CATEGORIES = ["vegetable", "veggie"];

function normalizeName(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Canonical dedupe key, or null when the entry is not canonically linked. */
export function varietyDedupeKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  if (row.canonical_id) return `canonical:${row.canonical_id}:${normalizeName(row.crop_name)}`;
  return null;
}

export async function syncVeggieLoverBadges(client, userId) {
  const { rows } = await client.query(
    `select gcl.id, gcl.variety_id, gcl.canonical_id, gcl.crop_name
     from grower_crop_library gcl
     join crops cr on cr.id = gcl.canonical_id
     where gcl.user_id = $1
       and lower(coalesce(cr.category, '')) = any($2::text[])
       and exists (
         select 1 from badge_evidence_submissions bes
         where bes.user_id = $1
           and bes.grower_crop_id = gcl.id
           and bes.status in ('auto_approved', 'needs_review')
           and coalesce(bes.exif_taken_at, bes.captured_at) is not null
       )
     order by gcl.id`,
    [userId, VEGGIE_CATEGORIES]
  );

  const keys = new Set();
  for (const row of rows ?? []) {
    const key = varietyDedupeKey(row);
    if (key) keys.add(key);
  }
  const distinctVarietyCount = keys.size;

  const qualifiedBadgeKeys = [];
  const awardedBadgeKeys = [];

  for (const { badgeKey, threshold } of VEGGIE_LOVER_TIERS) {
    if (distinctVarietyCount < threshold) continue;
    qualifiedBadgeKeys.push(badgeKey);

    const existing = await client.query(
      "select id from badge_award_audit where user_id = $1 and badge_key = $2 limit 1",
      [userId, badgeKey]
    );
    if (existing.rows.length > 0) continue;

    const inserted = await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)
       on conflict do nothing`,
      [
        userId,
        badgeKey,
        `Veggie Lover awarded: ${distinctVarietyCount} distinct vegetable varieties with timestamped photo proof`,
        JSON.stringify({
          badgeFamily: "variety_depth",
          supportingVarietyCount: distinctVarietyCount,
          proofCount: distinctVarietyCount,
          threshold,
        }),
      ]
    );
    if (inserted.rowCount !== 0) awardedBadgeKeys.push(badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
