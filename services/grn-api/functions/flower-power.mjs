// Flower Power badge ladder (variety depth): awards flower_power_bronze /
// flower_power_silver / flower_power_gold for distinct flower varieties with
// timestamped photo proof. Counting is deterministic: candidate entries are
// fetched with their canonical link columns and deduped here by variety_id,
// falling back to canonical_id + normalized crop_name. Award inserts are
// conditional (guarded by NOT EXISTS) so re-evaluation is a no-op, never a
// duplicate insert. Database errors propagate — there is no success-shaped
// error return.

const TIERS = [
  { key: "flower_power_bronze", tier: "bronze", threshold: 3 },
  { key: "flower_power_silver", tier: "silver", threshold: 8 },
  { key: "flower_power_gold", tier: "gold", threshold: 15 },
];

const BADGE_KEYS_SQL = TIERS.map((t) => `'${t.key}'`).join(", ");

// Candidate entries: canonically linked (via canonical_id or variety_id) to a
// flower-category crop and supported by at least one evidence photo with an
// acceptable status and a capture timestamp. created_at alone never qualifies.
const CANDIDATE_VARIETIES_SQL = `
select gcl.variety_id::text as variety_id,
       gcl.canonical_id::text as canonical_id,
       gcl.crop_name
from grower_crop_library gcl
left join crops cr on cr.id = gcl.canonical_id
left join crop_varieties cv on cv.id = gcl.variety_id
left join crops cvc on cvc.id = cv.crop_id
where gcl.user_id = $1
  and (gcl.canonical_id is not null or gcl.variety_id is not null)
  and (coalesce(cr.category, '') ilike '%flower%'
       or coalesce(cvc.category, '') ilike '%flower%')
  and exists (
    select 1 from badge_evidence_submissions bes
    where bes.grower_crop_id = gcl.id
      and bes.user_id = $1
      and bes.status in ('auto_approved', 'needs_review')
      and (bes.exif_taken_at is not null or bes.captured_at is not null)
  )`;

const EXISTING_AWARDS_SQL = `
select badge_key from badge_award_audit
where user_id = $1 and badge_key in (${BADGE_KEYS_SQL})`;

const AWARD_INSERT_SQL = `
insert into badge_award_audit
  (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
select $1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb
where not exists (
  select 1 from badge_award_audit where user_id = $1 and badge_key = $2
)`;

// Normalized fallback key: trim, lowercase, collapse internal whitespace.
export function normalizeCropName(name) {
  return String(name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function varietyDedupeKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  if (row.canonical_id) return `crop:${row.canonical_id}:${normalizeCropName(row.crop_name)}`;
  return null;
}

export function countDistinctVarieties(rows) {
  const keys = new Set();
  for (const row of rows) {
    const key = varietyDedupeKey(row);
    if (key !== null) keys.add(key);
  }
  return keys.size;
}

export async function syncFlowerPowerBadges(client, userId) {
  const { rows } = await client.query(CANDIDATE_VARIETIES_SQL, [userId]);
  const distinctVarietyCount = countDistinctVarieties(rows);

  const qualifiedBadgeKeys = TIERS
    .filter((t) => distinctVarietyCount >= t.threshold)
    .map((t) => t.key);

  if (qualifiedBadgeKeys.length === 0) {
    return { distinctVarietyCount, qualifiedBadgeKeys: [], awardedBadgeKeys: [] };
  }

  const existing = await client.query(EXISTING_AWARDS_SQL, [userId]);
  const existingKeys = new Set(existing.rows.map((r) => r.badge_key));

  const awardedBadgeKeys = [];
  for (const tier of TIERS) {
    if (distinctVarietyCount < tier.threshold) continue;
    if (existingKeys.has(tier.key)) continue;

    const snapshot = JSON.stringify({
      badgeFamily: "variety_depth",
      tier: tier.tier,
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    });
    const reason =
      `Flower Power ${tier.tier} awarded: ${distinctVarietyCount} distinct flower ` +
      `varieties with timestamped photo proof (threshold ${tier.threshold})`;

    const result = await client.query(AWARD_INSERT_SQL, [userId, tier.key, reason, snapshot]);
    if ((result.rowCount ?? 0) > 0) awardedBadgeKeys.push(tier.key);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
