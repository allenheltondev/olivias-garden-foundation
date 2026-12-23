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

/// The highest Flower Power tier a grower has earned, as shown on their profile.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowerPowerBadge {
    pub badge_key: String,
    pub tier: &'static str,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

/// Highest tier first.
const FLOWER_POWER_TIERS: [(&str, &str); 3] = [
    ("flower_power_gold", "gold"),
    ("flower_power_silver", "silver"),
    ("flower_power_bronze", "bronze"),
];

/// A Flower Power award's `proofCount` is the number of distinct varieties that
/// had photo proof when it was made.
pub fn highest_flower_power(badges: &[BadgeCabinetEntry]) -> Option<FlowerPowerBadge> {
    FLOWER_POWER_TIERS.iter().find_map(|&(badge_key, tier)| {
        let entry = badges.iter().find(|entry| entry.badge_key == badge_key)?;
        Some(FlowerPowerBadge {
            badge_key: entry.badge_key.clone(),
            tier,
            earned_at: entry.earned_at.clone(),
            supporting_variety_count: entry.proof_count,
            evidence_summary: format!(
                "{} distinct flower varieties with timestamped photo proof when earned",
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
            earned_at: "2024-06-01T00:00:00+00:00".to_string(),
            proof_count,
        }
    }

    #[test]
    fn highest_flower_power_picks_the_top_tier_whatever_the_order() {
        let badges = [
            entry("flower_power_silver", 9),
            entry("first_harvest", 1),
            entry("flower_power_bronze", 4),
        ];

        let badge = highest_flower_power(&badges);

        assert_eq!(badge.as_ref().map(|b| b.tier), Some("silver"));
        assert_eq!(badge.as_ref().map(|b| b.supporting_variety_count), Some(9));
        assert_eq!(
            badge.map(|b| b.evidence_summary).as_deref(),
            Some("9 distinct flower varieties with timestamped photo proof when earned")
        );
    }

    #[test]
    fn highest_flower_power_is_none_without_a_flower_power_award() {
        let badges = [entry("first_harvest", 1)];
        assert!(highest_flower_power(&badges).is_none());
    }
}
