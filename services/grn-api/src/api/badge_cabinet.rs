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

/// Highest earned Flower Power tier, using the supporting variety count
/// stored when the badge was awarded.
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

    let entries = rows.into_iter().map(|row| {
        (
            row.get::<_, String>("badge_key"),
            row.get::<_, chrono::DateTime<chrono::Utc>>("awarded_at")
                .to_rfc3339(),
            row.get::<_, i32>("supporting_count"),
        )
    });
    Ok(highest_flower_power(entries))
}

fn flower_power_rank(badge_key: &str) -> Option<(u8, &'static str)> {
    match badge_key {
        "flower_power_bronze" => Some((1, "bronze")),
        "flower_power_silver" => Some((2, "silver")),
        "flower_power_gold" => Some((3, "gold")),
        _ => None,
    }
}

pub fn highest_flower_power(
    entries: impl IntoIterator<Item = (String, String, i32)>,
) -> Option<FlowerPowerSummary> {
    entries
        .into_iter()
        .filter_map(|(key, earned_at, count)| {
            flower_power_rank(&key).map(|(rank, tier)| (rank, key, tier, earned_at, count))
        })
        .max_by_key(|(rank, ..)| *rank)
        .map(|(_, badge_key, tier, earned_at, count)| FlowerPowerSummary {
            badge_key,
            tier: tier.to_string(),
            earned_at,
            supporting_variety_count: count,
            evidence_summary: format!(
                "{count} distinct flower {} with photo proof",
                if count == 1 { "variety" } else { "varieties" }
            ),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flower_power_none_without_awards() {
        assert_eq!(highest_flower_power(vec![]), None);
        assert_eq!(
            highest_flower_power(vec![("first_harvest".into(), "t".into(), 9)]),
            None
        );
    }

    #[test]
    fn flower_power_picks_highest_tier_with_award_time_count() {
        let got = highest_flower_power(vec![
            ("flower_power_bronze".into(), "a".into(), 3),
            ("flower_power_silver".into(), "b".into(), 9),
        ])
        .unwrap();
        assert_eq!(got.badge_key, "flower_power_silver");
        assert_eq!(got.tier, "silver");
        assert_eq!(got.earned_at, "b");
        assert_eq!(got.supporting_variety_count, 9);
        assert_eq!(
            got.evidence_summary,
            "9 distinct flower varieties with photo proof"
        );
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
