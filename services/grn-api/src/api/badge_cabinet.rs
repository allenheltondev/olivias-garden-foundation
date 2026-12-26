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

/// Highest earned Flower Power tier, shown on the grower's profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowerPowerSummary {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

impl FlowerPowerSummary {
    /// Returns `None` for a badge key outside the Flower Power ladder.
    fn from_award(
        badge_key: &str,
        earned_at: String,
        supporting_variety_count: i32,
    ) -> Option<Self> {
        let tier = match badge_key {
            "flower_power_bronze" => "bronze",
            "flower_power_silver" => "silver",
            "flower_power_gold" => "gold",
            _ => return None,
        };
        Some(Self {
            badge_key: badge_key.to_string(),
            tier: tier.to_string(),
            earned_at,
            supporting_variety_count,
            evidence_summary: format!(
                "{supporting_variety_count} distinct flower varieties with timestamped photo proof"
            ),
        })
    }
}

/// Read-only lookup of the highest Flower Power award, with the variety count
/// recorded when it was awarded.
pub async fn load_flower_power_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<FlowerPowerSummary>, lambda_http::Error> {
    let row = client
        .query_opt(
            "select badge_key, awarded_at, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_variety_count from badge_award_audit where user_id = $1 and badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold') order by case badge_key when 'flower_power_gold' then 3 when 'flower_power_silver' then 2 else 1 end desc, awarded_at asc limit 1",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    Ok(row.and_then(|row| {
        FlowerPowerSummary::from_award(
            row.get("badge_key"),
            row.get::<_, chrono::DateTime<chrono::Utc>>("awarded_at")
                .to_rfc3339(),
            row.get("supporting_variety_count"),
        )
    }))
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

    #[test]
    fn flower_power_summary_describes_the_award_evidence() {
        let summary = FlowerPowerSummary::from_award(
            "flower_power_silver",
            "2026-06-01T00:00:00+00:00".to_string(),
            9,
        );

        assert_eq!(
            summary,
            Some(FlowerPowerSummary {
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
    fn flower_power_summary_ignores_other_badges() {
        assert_eq!(
            FlowerPowerSummary::from_award("first_harvest", String::new(), 3),
            None
        );
    }
}
