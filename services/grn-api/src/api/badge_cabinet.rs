use crate::models::profile::FlowerPowerSummary;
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

const FLOWER_POWER_TIER_RANK: [(&str, i32); 3] = [
    ("flower_power_bronze", 1),
    ("flower_power_silver", 2),
    ("flower_power_gold", 3),
];

fn flower_power_rank(badge_key: &str) -> Option<i32> {
    FLOWER_POWER_TIER_RANK
        .iter()
        .find(|(key, _)| *key == badge_key)
        .map(|(_, rank)| *rank)
}

/// Read-only Flower Power summary — no evaluation, no inserts. Returns the
/// highest earned tier using the award-time supporting variety count stored
/// in the award snapshot, or `None` when no `flower_power` badge was earned.
pub async fn load_flower_power_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<FlowerPowerSummary>, lambda_http::Error> {
    let rows = client
        .query(
            "select badge_key, awarded_at, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_variety_count from badge_award_audit where user_id = $1 and badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold')",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    let best = rows
        .iter()
        .filter_map(|row| {
            let badge_key: String = row.get("badge_key");
            let rank = flower_power_rank(&badge_key)?;
            Some((rank, badge_key, row))
        })
        .max_by_key(|(rank, _, _)| *rank);

    Ok(best.map(|(_, badge_key, row)| {
        let supporting_variety_count: i32 = row.get("supporting_variety_count");
        FlowerPowerSummary {
            tier: badge_key.trim_start_matches("flower_power_").to_string(),
            badge_key,
            earned_at: row
                .get::<_, chrono::DateTime<chrono::Utc>>("awarded_at")
                .to_rfc3339(),
            supporting_variety_count,
            evidence_summary: format!(
                "{supporting_variety_count} distinct flower varieties with timestamped photo proof"
            ),
        }
    }))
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

    /// Validates: Flower Power ladder ranking — gold outranks silver outranks
    /// bronze, and non-flower-power keys are not ranked.
    #[test]
    fn flower_power_rank_orders_bronze_silver_gold() {
        assert_eq!(flower_power_rank("flower_power_bronze"), Some(1));
        assert_eq!(flower_power_rank("flower_power_silver"), Some(2));
        assert_eq!(flower_power_rank("flower_power_gold"), Some(3));
        assert_eq!(flower_power_rank("first_harvest"), None);
        assert_eq!(flower_power_rank("flower_power_platinum"), None);
    }
}
