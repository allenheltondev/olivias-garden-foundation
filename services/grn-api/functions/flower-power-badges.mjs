// Flower Power badge ladder: variety depth, counted from photo-proven flower crops.

// Issue #123 spells these keys lower_power_*. That reads as a typo for the
// badge's name, so they are deliberately flower_power_*.
export const FLOWER_POWER_TIERS = Object.freeze([
  { tier: "bronze", badgeKey: "flower_power_bronze", minVarieties: 3 },
  { tier: "silver", badgeKey: "flower_power_silver", minVarieties: 8 },
  { tier: "gold", badgeKey: "flower_power_gold", minVarieties: 15 },
]);

// Proof is a photo linked to a grower crop: a private journal photo, or a badge
// evidence submission that has not been rejected. Crops without a catalog link
// cannot be confirmed as flowers, and "interested" crops are only a wishlist.
const PROOF_SQL = `
  with proof as (
    select n.grower_crop_id, n.photo_key as photo_ref, n.created_at as proof_at,
           n.id as proof_id, 'journal_note' as source
      from garden_journal_notes n
     where n.user_id = $1 and n.deleted_at is null
       and n.photo_key is not null and n.grower_crop_id is not null
    union all
    select b.grower_crop_id, b.photo_url, coalesce(b.exif_taken_at, b.captured_at, b.created_at),
           b.id, 'evidence_submission'
      from badge_evidence_submissions b
     where b.user_id = $1 and b.grower_crop_id is not null
       and b.status in ('auto_approved','needs_review')
  )
  select g.id::text as grower_crop_id, g.canonical_id::text as canonical_id, g.crop_name,
         cr.common_name, v.id::text as variety_id, v.name as variety_name,
         (select coalesce(jsonb_agg(jsonb_build_object('id', cv.id, 'name', cv.name) order by cv.id), '[]'::jsonb)
            from crop_varieties cv where cv.crop_id = g.canonical_id) as catalog_varieties,
         p.photo_ref, p.proof_at, p.proof_id::text as proof_id, p.source
    from proof p
    join grower_crop_library g on g.id = p.grower_crop_id and g.user_id = $1
    join crops cr on cr.id = g.canonical_id
    left join crop_varieties v on v.id = g.variety_id and v.crop_id = g.canonical_id
   where lower(trim(cr.category)) = 'flower' and g.status <> 'interested'`;

// Deliberately locale-independent so the same rows always produce the same keys.
function compare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function normalizeName(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

// "Queen Lime Zinnia", "Zinnia - queen lime" and "Queen Lime" name one zinnia.
function varietyToken(name, commonName) {
  const common = ` ${normalizeName(commonName)} `;
  let padded = ` ${normalizeName(name)} `;
  while (common.trim() && padded.includes(common)) padded = padded.replace(common, " ");
  return padded.trim();
}

/**
 * Canonical variety id when there is one. Otherwise the fallback key is the
 * catalog crop plus whatever the grower's crop name adds to its common name.
 */
function identifyVariety(row) {
  let varietyId = row.variety_id;
  let varietyName = row.variety_name;
  const token = varietyToken(row.crop_name, row.common_name);

  if (!varietyId && token) {
    const match = (row.catalog_varieties ?? []).find(
      (variety) => varietyToken(variety.name, row.common_name) === token
    );
    if (match) ({ id: varietyId, name: varietyName } = match);
  }

  let key = `crop:${row.canonical_id}`;
  let name = row.common_name;
  if (varietyId) {
    key = `variety:${varietyId}`;
    name = varietyName;
  } else if (token) {
    key = `name:${row.canonical_id}:${token}`;
    name = row.crop_name.trim();
  }

  const namesTheCrop = ` ${normalizeName(name)} `.includes(` ${normalizeName(row.common_name)} `);
  return { key, label: namesTheCrop ? name : `${name} (${row.common_name})` };
}

export function summarizeFlowerVarieties(rows) {
  const ordered = [...rows].sort(
    (a, b) => new Date(a.proof_at) - new Date(b.proof_at) || compare(a.proof_id, b.proof_id)
  );

  const photoOwners = new Map();
  const varieties = new Map();
  for (const row of ordered) {
    // One photo proves one crop entry, so re-attaching it elsewhere adds nothing.
    const owner = photoOwners.get(row.photo_ref) ?? row.grower_crop_id;
    if (owner !== row.grower_crop_id) continue;
    photoOwners.set(row.photo_ref, owner);

    const { key, label } = identifyVariety(row);
    const entry = varieties.get(key) ?? { canonicalId: row.canonical_id, labels: [], proofs: [] };
    entry.labels.push(label);
    entry.proofs.push(row);
    varieties.set(key, entry);
  }

  // An unnamed entry cannot be shown to differ from a named variety of the same crop.
  const namedCrops = new Set(
    [...varieties].filter(([key]) => !key.startsWith("crop:")).map(([, entry]) => entry.canonicalId)
  );
  for (const [key, entry] of varieties) {
    if (key.startsWith("crop:") && namedCrops.has(entry.canonicalId)) varieties.delete(key);
  }

  const varietyKeys = [...varieties.keys()].sort(compare);
  const proofs = varietyKeys.flatMap((key) => varieties.get(key).proofs);
  const proofIds = (source) =>
    [...new Set(proofs.filter((p) => p.source === source).map((p) => p.proof_id))].sort(compare);
  const latest = proofs.reduce((max, p) => Math.max(max, new Date(p.proof_at).getTime()), 0);

  return {
    varietyCount: varietyKeys.length,
    proofCount: new Set(proofs.map((p) => p.photo_ref)).size,
    varietyKeys,
    varieties: varietyKeys.map((key) => [...varieties.get(key).labels].sort(compare)[0]).sort(compare),
    journalNoteIds: proofIds("journal_note"),
    evidenceSubmissionIds: proofIds("evidence_submission"),
    latestProofAt: latest ? new Date(latest).toISOString() : null,
  };
}

/**
 * Awards every tier the grower qualifies for and does not already hold. An award
 * is a record of what earned it, so it is never rewritten or repeated.
 */
export async function syncFlowerPowerBadges(client, userId) {
  const { rows } = await client.query(PROOF_SQL, [userId]);
  const { evidenceSubmissionIds, ...summary } = summarizeFlowerVarieties(rows);

  for (const { tier, badgeKey, minVarieties } of FLOWER_POWER_TIERS) {
    if (summary.varietyCount < minVarieties) break;
    const snapshot = {
      badgeFamily: "variety_depth",
      badgeSeries: "flower_power",
      tier,
      threshold: minVarieties,
      ...summary,
    };
    // `not exists` covers replays; the partial unique index covers concurrent runs.
    await client.query(
      `insert into badge_award_audit (user_id, badge_key, awarded_at, trust_score_snapshot, decision_reason, evidence_submission_ids, award_snapshot)
       select $1::uuid, $2::text, now(), null, $3::text, $4::jsonb, $5::jsonb
        where not exists (select 1 from badge_award_audit where user_id = $1::uuid and badge_key = $2::text)
       on conflict do nothing`,
      [
        userId,
        badgeKey,
        `Flower Power ${tier} awarded: ${minVarieties} or more distinct flower varieties with photo proof`,
        JSON.stringify(evidenceSubmissionIds),
        JSON.stringify(snapshot),
      ]
    );
  }
}
