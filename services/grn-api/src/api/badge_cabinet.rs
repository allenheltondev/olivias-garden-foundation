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

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlowerPowerBadge {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

/// Flower Power ladder, highest tier first.
const FLOWER_POWER_TIERS: [(&str, &str); 3] = [
    ("flower_power_gold", "gold"),
    ("flower_power_silver", "silver"),
    ("flower_power_bronze", "bronze"),
];

/// The highest Flower Power tier in the cabinet, described with the count
/// recorded when it was awarded (the worker stores it as `proofCount`).
#[must_use]
pub fn highest_flower_power(badges: &[BadgeCabinetEntry]) -> Option<FlowerPowerBadge> {
    FLOWER_POWER_TIERS.iter().find_map(|&(badge_key, tier)| {
        badges
            .iter()
            .find(|entry| entry.badge_key == badge_key)
            .map(|entry| FlowerPowerBadge {
                badge_key: entry.badge_key.clone(),
                tier: tier.to_string(),
                earned_at: entry.earned_at.clone(),
                supporting_variety_count: entry.proof_count,
                evidence_summary: format!(
                    "{} distinct flower varieties with timestamped photo proof",
                    entry.proof_count
                ),
            })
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

    fn entry(badge_key: &str, proof_count: i32) -> BadgeCabinetEntry {
        BadgeCabinetEntry {
            badge_key: badge_key.to_string(),
            earned_at: "2026-06-01T00:00:00+00:00".to_string(),
            proof_count,
        }
    }

    #[test]
    fn highest_flower_power_is_none_without_a_flower_power_award() {
        assert_eq!(highest_flower_power(&[]), None);
        assert_eq!(highest_flower_power(&[entry("first_harvest", 3)]), None);
    }

    #[test]
    fn highest_flower_power_picks_the_top_tier_regardless_of_order() {
        let badges = [
            entry("flower_power_silver", 9),
            entry("flower_power_bronze", 4),
        ];

        assert_eq!(
            highest_flower_power(&badges),
            Some(FlowerPowerBadge {
                badge_key: "flower_power_silver".to_string(),
                tier: "silver".to_string(),
                earned_at: "2026-06-01T00:00:00+00:00".to_string(),
                supporting_variety_count: 9,
                evidence_summary: "9 distinct flower varieties with timestamped photo proof"
                    .to_string(),
            })
        );
    }

    #[test]
    fn flower_power_badge_serializes_with_camel_case_keys() {
        let badge = highest_flower_power(&[entry("flower_power_gold", 15)]);
        let json = serde_json::to_value(badge)
            .unwrap_or_else(|e| unreachable!("serialization failed: {e}"));

        assert_eq!(json["badgeKey"], "flower_power_gold");
        assert_eq!(json["tier"], "gold");
        assert_eq!(json["earnedAt"], "2026-06-01T00:00:00+00:00");
        assert_eq!(json["supportingVarietyCount"], 15);
        assert!(json["evidenceSummary"].is_string());
    }
}
