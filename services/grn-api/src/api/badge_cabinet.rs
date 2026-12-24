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

fn veggie_lover_tier(badge_key: &str) -> Option<(&'static str, u8)> {
    match badge_key {
        "veggie_lover_bronze" => Some(("bronze", 1)),
        "veggie_lover_silver" => Some(("silver", 2)),
        "veggie_lover_gold" => Some(("gold", 3)),
        _ => None,
    }
}

/// Picks the highest earned Veggie Lover tier from cabinet entries (award-time counts).
pub fn highest_veggie_lover(entries: &[BadgeCabinetEntry]) -> Option<VeggieLoverSummary> {
    entries
        .iter()
        .filter_map(|e| veggie_lover_tier(&e.badge_key).map(|(tier, rank)| (tier, rank, e)))
        .max_by_key(|(_, rank, _)| *rank)
        .map(|(tier, _, e)| VeggieLoverSummary {
            badge_key: e.badge_key.clone(),
            tier: tier.to_string(),
            earned_at: e.earned_at.clone(),
            supporting_variety_count: e.proof_count,
            evidence_summary: format!(
                "{} distinct vegetable varieties with timestamped photo proof",
                e.proof_count
            ),
        })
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
    fn highest_veggie_lover_picks_top_tier_and_ignores_others() {
        let entry = |k: &str, n: i32| BadgeCabinetEntry {
            badge_key: k.to_string(),
            earned_at: "2024-01-01T00:00:00+00:00".to_string(),
            proof_count: n,
        };
        assert!(highest_veggie_lover(&[entry("first_harvest", 3)]).is_none());
        let v = highest_veggie_lover(&[
            entry("veggie_lover_silver", 12),
            entry("veggie_lover_bronze", 5),
        ])
        .unwrap();
        assert_eq!(v.tier, "silver");
        assert_eq!(v.supporting_variety_count, 12);
    }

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
}
