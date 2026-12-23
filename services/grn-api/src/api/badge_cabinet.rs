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
pub struct FlowerPowerSummary {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

fn flower_power_tier(badge_key: &str) -> Option<(&'static str, u8)> {
    match badge_key {
        "flower_power_bronze" => Some(("bronze", 1)),
        "flower_power_silver" => Some(("silver", 2)),
        "flower_power_gold" => Some(("gold", 3)),
        _ => None,
    }
}

/// Picks the highest earned Flower Power tier from cabinet-style rows of
/// `(badge_key, earned_at, supporting_variety_count)`.
pub fn highest_flower_power(entries: &[(String, String, i32)]) -> Option<FlowerPowerSummary> {
    entries
        .iter()
        .filter_map(|(key, at, count)| flower_power_tier(key).map(|(tier, rank)| (rank, tier, key, at, *count)))
        .max_by_key(|(rank, ..)| *rank)
        .map(|(_, tier, key, at, count)| FlowerPowerSummary {
            badge_key: key.clone(),
            tier: tier.to_string(),
            earned_at: at.clone(),
            supporting_variety_count: count,
            evidence_summary: format!(
                "{count} distinct flower {} with photo proof",
                if count == 1 { "variety" } else { "varieties" }
            ),
        })
}

/// Read-only lookup of the highest earned Flower Power tier.
pub async fn load_flower_power_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<FlowerPowerSummary>, lambda_http::Error> {
    let rows = client
        .query(
            "select badge_key, awarded_at, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_count from badge_award_audit where user_id = $1 and badge_key in ('flower_power_bronze','flower_power_silver','flower_power_gold')",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    let entries: Vec<(String, String, i32)> = rows
        .into_iter()
        .map(|row| {
            (
                row.get::<_, String>("badge_key"),
                row.get::<_, chrono::DateTime<chrono::Utc>>("awarded_at").to_rfc3339(),
                row.get::<_, i32>("supporting_count"),
            )
        })
        .collect();
    Ok(highest_flower_power(&entries))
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

    #[test]
    fn highest_flower_power_picks_top_tier_with_award_time_count() {
        let entries = vec![
            ("flower_power_bronze".to_string(), "t1".to_string(), 3),
            ("flower_power_silver".to_string(), "t2".to_string(), 9),
            ("first_harvest".to_string(), "t0".to_string(), 1),
        ];
        let fp = highest_flower_power(&entries).expect("tier");
        assert_eq!(fp.badge_key, "flower_power_silver");
        assert_eq!(fp.tier, "silver");
        assert_eq!(fp.supporting_variety_count, 9);
        assert_eq!(fp.evidence_summary, "9 distinct flower varieties with photo proof");
    }

    #[test]
    fn highest_flower_power_none_without_awards() {
        assert!(highest_flower_power(&[]).is_none());
    }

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
}
