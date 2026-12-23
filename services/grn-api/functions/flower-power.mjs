// Flower Power badge ladder: proof-based flower variety depth.

const TIERS = [
  { key: "flower_power_bronze", threshold: 3, label: "Bronze" },
  { key: "flower_power_silver", threshold: 8, label: "Silver" },
  { key: "flower_power_gold", threshold: 15, label: "Gold" },
];

export function normalizeName(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Dedupe key: variety_id, else canonical_id + normalized crop_name.
export function varietyKey(row) {
  if (row.variety_id) return `variety:${row.variety_id}`;
  if (row.canonical_id) return `canonical:${row.canonical_id}:${normalizeName(row.crop_name)}`;
  return null;
}

const PROOF_SQL = `
  select gcl.variety_id, gcl.canonical_id, gcl.crop_name
  from grower_crop_library gcl
  left join crop_varieties cv on cv.id = gcl.variety_id
  join crops cr on cr.id = coalesce(gcl.canonical_id, cv.crop_id)
  where gcl.user_id = $1
    and (gcl.variety_id is not null or gcl.canonical_id is not null)
    and lower(coalesce(cr.category, '')) like '%flower%'
    and exists (
      select 1 from badge_evidence_submissions bes
      where bes.user_id = $1
        and bes.grower_crop_id = gcl.id
        and bes.status in ('auto_approved', 'needs_review')
        and coalesce(bes.exif_taken_at, bes.captured_at) is not null
    )`;

export async function syncFlowerPowerBadges(client, userId) {
  const { rows } = await client.query(PROOF_SQL, [userId]);
  const keys = new Set();
  for (const row of rows ?? []) {
    const key = varietyKey(row);
    if (key) keys.add(key);
  }
  const distinctVarietyCount = keys.size;

  const qualified = TIERS.filter((t) => distinctVarietyCount >= t.threshold);
  const qualifiedBadgeKeys = qualified.map((t) => t.key);
  const awardedBadgeKeys = [];
  if (qualified.length === 0) {
    return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
  }

  const existing = await client.query(
    "select badge_key from badge_award_audit where user_id = $1 and badge_key = any($2::text[])",
    [userId, qualifiedBadgeKeys]
  );
  const have = new Set((existing.rows ?? []).map((r) => r.badge_key));

  for (const tier of qualified) {
    if (have.has(tier.key)) continue;
    const snapshot = {
      badgeFamily: "variety_depth",
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    const res = await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)
       on conflict do nothing`,
      [
        userId,
        tier.key,
        `Flower Power ${tier.label} awarded: ${distinctVarietyCount} distinct flower varieties with timestamped photo proof`,
        JSON.stringify(snapshot),
      ]
    );
    if (res?.rowCount !== 0) awardedBadgeKeys.push(tier.key);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
