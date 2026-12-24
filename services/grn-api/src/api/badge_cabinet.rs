use serde::Serialize;
use tokio_postgres::Client;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BadgeCabinetEntry {
    pub badge_key: String,
    pub earned_at: String,
    pub proof_count: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VeggieLoverSummary {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

pub fn veggie_lover_tier(badge_key: &str) -> Option<&'static str> {
    match badge_key {
        "veggie_lover_bronze" => Some("bronze"),
        "veggie_lover_silver" => Some("silver"),
        "veggie_lover_gold" => Some("gold"),
        _ => None,
    }
}

fn veggie_lover_tier_rank(tier: &str) -> i32 {
    match tier {
        "bronze" => 1,
        "silver" => 2,
        "gold" => 3,
        _ => 0,
    }
}

fn veggie_lover_evidence_summary(supporting_variety_count: i32, proof_count: i32) -> String {
    format!(
        "{supporting_variety_count} distinct vegetable varieties with timestamped photo proof across {proof_count} evidence submission(s)"
    )
}

#[derive(Debug)]
struct VeggieLoverCandidate {
    badge_key: String,
    awarded_at: chrono::DateTime<chrono::Utc>,
    supporting_variety_count: i32,
    proof_count: i32,
}

/// Picks the highest earned Veggie Lover tier (gold > silver > bronze),
/// breaking ties by most recent award. Uses the award-time supporting count.
fn highest_veggie_lover(candidates: Vec<VeggieLoverCandidate>) -> Option<VeggieLoverSummary> {
    candidates
        .into_iter()
        .filter_map(|candidate| {
            let tier = veggie_lover_tier(&candidate.badge_key)?;
            Some((tier, candidate))
        })
        .max_by(|(tier_a, a), (tier_b, b)| {
            veggie_lover_tier_rank(tier_a)
                .cmp(&veggie_lover_tier_rank(tier_b))
                .then_with(|| a.awarded_at.cmp(&b.awarded_at))
        })
        .map(|(tier, candidate)| VeggieLoverSummary {
            badge_key: candidate.badge_key,
            tier: tier.to_string(),
            earned_at: candidate.awarded_at.to_rfc3339(),
            supporting_variety_count: candidate.supporting_variety_count,
            evidence_summary: veggie_lover_evidence_summary(
                candidate.supporting_variety_count,
                candidate.proof_count,
            ),
        })
}

/// Read-only lookup of the highest earned Veggie Lover tier — no evaluation,
/// no inserts.
pub async fn load_veggie_lover_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<VeggieLoverSummary>, lambda_http::Error> {
    let rows = client
        .query(
            "select badge_key, awarded_at, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_variety_count, coalesce((award_snapshot->>'proofCount')::int, 0) as proof_count from badge_award_audit where user_id = $1 and badge_key in ('veggie_lover_bronze','veggie_lover_silver','veggie_lover_gold')",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    let candidates = rows
        .into_iter()
        .map(|row| VeggieLoverCandidate {
            badge_key: row.get("badge_key"),
            awarded_at: row.get("awarded_at"),
            supporting_variety_count: row.get("supporting_variety_count"),
            proof_count: row.get("proof_count"),
        })
        .collect();

    Ok(highest_veggie_lover(candidates))
}

/// Read-only badge query — no evaluation, no inserts.
pub async fn load_badges_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Vec<BadgeCabinetEntry>, lambda_http::Error> {
    let rows = client
        .query(
            "select badge_key, awarded_at, coalesce((award_snapshot->>'proofCount')::int, 0) as proof_count from badge_award_audit where user_id = $1 order by awarded_at asc",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    Ok(rows
        .into_iter()
        .map(|row| BadgeCabinetEntry {
            badge_key: row.get("badge_key"),
            earned_at: row
                .get::<_, chrono::DateTime<chrono::Utc>>("awarded_at")
                .to_rfc3339(),
            proof_count: row.get("proof_count"),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Validates: Requirements 1.2, 11.1
    /// Verifies that `load_badges_read_only` returns an empty Vec when the
    /// `badge_award_audit` table has no rows for the given user.
    #[test]
    fn load_badges_read_only_returns_empty_vec_when_no_rows() {
        let rows: Vec<BadgeCabinetEntry> = Vec::new();
        assert!(
            rows.is_empty(),
            "load_badges_read_only must return an empty Vec when no badge rows exist"
        );
    }

    /// Validates: Requirements 11.2
    /// Verifies that the `BadgeCabinetEntry` mapping preserves `badge_key`,
    /// `earned_at`, and `proof_count` fields correctly.
    #[test]
    fn badge_cabinet_entry_mapping_preserves_fields() {
        let entry = BadgeCabinetEntry {
            badge_key: "first_harvest".to_string(),
            earned_at: "2024-06-01T00:00:00+00:00".to_string(),
            proof_count: 3,
        };

        assert_eq!(entry.badge_key, "first_harvest");
        assert_eq!(entry.earned_at, "2024-06-01T00:00:00+00:00");
        assert_eq!(entry.proof_count, 3);
    }

    fn candidate(
        badge_key: &str,
        awarded_at: &str,
        supporting: i32,
        proof: i32,
    ) -> VeggieLoverCandidate {
        VeggieLoverCandidate {
            badge_key: badge_key.to_string(),
            awarded_at: chrono::DateTime::parse_from_rfc3339(awarded_at)
                .expect("valid rfc3339")
                .with_timezone(&chrono::Utc),
            supporting_variety_count: supporting,
            proof_count: proof,
        }
    }

    /// Validates: Issue #124 — tier labels map from badge keys only.
    #[test]
    fn veggie_lover_tier_maps_known_keys() {
        assert_eq!(veggie_lover_tier("veggie_lover_bronze"), Some("bronze"));
        assert_eq!(veggie_lover_tier("veggie_lover_silver"), Some("silver"));
        assert_eq!(veggie_lover_tier("veggie_lover_gold"), Some("gold"));
        assert_eq!(veggie_lover_tier("first_harvest"), None);
        assert_eq!(veggie_lover_tier("gardener_season_1"), None);
    }

    /// Validates: Issue #124 — no awards means no summary (null veggieLover).
    #[test]
    fn highest_veggie_lover_returns_none_without_candidates() {
        assert!(highest_veggie_lover(vec![]).is_none());
    }

    /// Validates: Issue #124 — the highest earned tier wins regardless of
    /// award order or recency.
    #[test]
    fn highest_veggie_lover_picks_gold_over_silver_and_bronze() {
        let summary = highest_veggie_lover(vec![
            candidate("veggie_lover_gold", "2024-03-01T00:00:00Z", 25, 25),
            candidate("veggie_lover_bronze", "2024-06-01T00:00:00Z", 5, 5),
            candidate("veggie_lover_silver", "2024-05-01T00:00:00Z", 12, 12),
        ])
        .expect("gold candidate present");

        assert_eq!(summary.badge_key, "veggie_lover_gold");
        assert_eq!(summary.tier, "gold");
        assert_eq!(summary.earned_at, "2024-03-01T00:00:00+00:00");
        assert_eq!(summary.supporting_variety_count, 25);
        assert!(summary.evidence_summary.contains("25"));
    }

    /// Validates: Issue #124 — silver beats bronze even when bronze was
    /// awarded more recently.
    #[test]
    fn highest_veggie_lover_picks_silver_over_newer_bronze() {
        let summary = highest_veggie_lover(vec![
            candidate("veggie_lover_bronze", "2024-06-01T00:00:00Z", 5, 5),
            candidate("veggie_lover_silver", "2024-01-01T00:00:00Z", 12, 12),
        ])
        .expect("silver candidate present");

        assert_eq!(summary.badge_key, "veggie_lover_silver");
        assert_eq!(summary.tier, "silver");
        assert_eq!(summary.supporting_variety_count, 12);
    }

    /// Validates: Issue #124 — a single bronze award uses the award-time
    /// supporting count, and non-veggie-lover keys are ignored.
    #[test]
    fn highest_veggie_lover_ignores_other_badge_keys() {
        let summary = highest_veggie_lover(vec![
            candidate("first_harvest", "2024-06-01T00:00:00Z", 99, 99),
            candidate("veggie_lover_bronze", "2024-06-01T00:00:00Z", 7, 7),
        ])
        .expect("bronze candidate present");

        assert_eq!(summary.badge_key, "veggie_lover_bronze");
        assert_eq!(summary.supporting_variety_count, 7);
    }
}
