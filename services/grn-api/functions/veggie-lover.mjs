// Veggie Lover badge ladder (proof-based variety depth) — issue #124.
//
// Counts the distinct vegetable varieties a grower has successfully grown with
// timestamped photo proof and awards the bronze/silver/gold tiers exactly once
// each. A variety counts only when its grower_crop_library entry is canonically
// linked to a vegetable-category crop and backed by at least one evidence photo
// with status auto_approved/needs_review and an exif_taken_at/captured_at
// timestamp. Entries are deduped by variety_id, falling back to
// canonical_id + normalized crop_name when variety_id is absent.

export const VEGGIE_LOVER_TIERS = [
  { badgeKey: "veggie_lover_bronze", tier: "bronze", threshold: 5 },
  { badgeKey: "veggie_lover_silver", tier: "silver", threshold: 12 },
  { badgeKey: "veggie_lover_gold", tier: "gold", threshold: 25 },
];

// One row per grower_crop_library entry that is canonically linked to a
// vegetable-category crop (via canonical_id or via variety_id -> crop_varieties)
// and has at least one qualifying evidence photo. Dedup across entries happens
// in JS (see varietyDedupeKey) so the counting rule stays deterministic and
// unit-testable.
const QUALIFYING_VARIETIES_SQL = `
  select
    gcl.id as grower_crop_id,
    gcl.variety_id,
    gcl.canonical_id,
    gcl.crop_name
  from grower_crop_library gcl
  where gcl.user_id = $1
    and (
      exists (
        select 1 from crops c
        where c.id = gcl.canonical_id
          and c.category in ('vegetable', 'veggie')
      )
      or exists (
        select 1
        from crop_varieties cv
        join crops c on c.id = cv.crop_id
        where cv.id = gcl.variety_id
          and c.category in ('vegetable', 'veggie')
      )
    )
    and exists (
      select 1
      from badge_evidence_submissions bes
      where bes.grower_crop_id = gcl.id
        and bes.status in ('auto_approved', 'needs_review')
        and (bes.exif_taken_at is not null or bes.captured_at is not null)
    )
`;

// trim, lowercase, collapse internal whitespace runs to a single space
export function normalizeCropName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

// Dedupe key: variety_id when present, otherwise canonical_id + normalized
// crop_name. Entries with neither link never qualify (the SQL already excludes
// them), so they map to null and are not counted.
export function varietyDedupeKey(entry) {
  if (entry.variety_id) return `variety:${entry.variety_id}`;
  if (entry.canonical_id) {
    return `canonical:${entry.canonical_id}:${normalizeCropName(entry.crop_name)}`;
  }
  return null;
}

export function countDistinctVarieties(entries) {
  const keys = new Set();
  for (const entry of entries) {
    const key = varietyDedupeKey(entry);
    if (key !== null) keys.add(key);
  }
  return keys.size;
}

// Returns { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys } with
// keys in bronze/silver/gold order. qualifiedBadgeKeys holds every tier whose
// threshold is met; awardedBadgeKeys holds only tiers newly inserted into
// badge_award_audit by this call. Re-evaluating an existing award is a no-op.
// Client/query failures reject the promise — there is no success-shaped error
// return.
export async function syncVeggieLoverBadges(client, userId) {
  const qualifying = await client.query(QUALIFYING_VARIETIES_SQL, [userId]);
  const distinctVarietyCount = countDistinctVarieties(qualifying.rows ?? []);

  const qualifiedBadgeKeys = [];
  const awardedBadgeKeys = [];

  for (const tier of VEGGIE_LOVER_TIERS) {
    if (distinctVarietyCount < tier.threshold) continue;
    qualifiedBadgeKeys.push(tier.badgeKey);

    const existing = await client.query(
      "select id from badge_award_audit where user_id = $1 and badge_key = $2 limit 1",
      [userId, tier.badgeKey]
    );
    if ((existing.rows ?? []).length > 0) continue;

    const snapshot = {
      badgeFamily: "variety_depth",
      tier: tier.tier,
      threshold: tier.threshold,
      supportingVarietyCount: distinctVarietyCount,
      proofCount: distinctVarietyCount,
    };
    await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       values ($1, $2, now(), null, $3, '[]'::jsonb, $4::jsonb)`,
      [
        userId,
        tier.badgeKey,
        `Veggie Lover ${tier.tier} awarded: ${distinctVarietyCount} distinct vegetable varieties with timestamped photo proof`,
        JSON.stringify(snapshot),
      ]
    );
    awardedBadgeKeys.push(tier.badgeKey);
  }

  return { distinctVarietyCount, qualifiedBadgeKeys, awardedBadgeKeys };
}
