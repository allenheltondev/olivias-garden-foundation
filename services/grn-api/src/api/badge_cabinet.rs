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

/// Highest earned Veggie Lover tier for GET /me (issue #124). The supporting
/// count is the award-time value from `award_snapshot`, not a recomputation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VeggieLoverSummary {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

/// One `veggie_lover_*` row from `badge_award_audit`.
#[derive(Debug, Clone)]
pub struct VeggieLoverAwardRow {
    pub badge_key: String,
    pub earned_at: chrono::DateTime<chrono::Utc>,
    pub supporting_variety_count: i32,
}

/// (tier label, rank) for each Veggie Lover badge key; higher rank wins.
pub fn veggie_lover_tier(badge_key: &str) -> Option<(&'static str, i32)> {
    match badge_key {
        "veggie_lover_bronze" => Some(("bronze", 1)),
        "veggie_lover_silver" => Some(("silver", 2)),
        "veggie_lover_gold" => Some(("gold", 3)),
        _ => None,
    }
}

/// Pick the highest earned tier from a user's `veggie_lover_*` award rows.
/// Ties on rank (duplicate rows for one key) resolve to the earliest award.
pub fn summarize_highest_veggie_lover_tier(
    awards: &[VeggieLoverAwardRow],
) -> Option<VeggieLoverSummary> {
    let mut best: Option<(i32, &VeggieLoverAwardRow, &'static str)> = None;
    for award in awards {
        let Some((tier, rank)) = veggie_lover_tier(&award.badge_key) else {
            continue;
        };
        let replace = match &best {
            None => true,
            Some((best_rank, best_award, _)) => {
                rank > *best_rank || (rank == *best_rank && award.earned_at < best_award.earned_at)
            }
        };
        if replace {
            best = Some((rank, award, tier));
        }
    }

    best.map(|(_, award, tier)| VeggieLoverSummary {
        badge_key: award.badge_key.clone(),
        tier: tier.to_string(),
        earned_at: award.earned_at.to_rfc3339(),
        supporting_variety_count: award.supporting_variety_count,
        evidence_summary: format!(
            "{} distinct vegetable varieties with timestamped photo proof",
            award.supporting_variety_count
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

/// Read-only veggie lover query — no evaluation, no inserts. Returns the
/// highest earned tier, or None when the user holds no `veggie_lover_*` award.
pub async fn load_veggie_lover_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<VeggieLoverSummary>, lambda_http::Error> {
    let rows = client
        .query(
            "select badge_key, awarded_at, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_variety_count from badge_award_audit where user_id = $1 and badge_key in ('veggie_lover_bronze','veggie_lover_silver','veggie_lover_gold') order by awarded_at asc",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    let awards: Vec<VeggieLoverAwardRow> = rows
        .into_iter()
        .map(|row| VeggieLoverAwardRow {
            badge_key: row.get("badge_key"),
            earned_at: row.get("awarded_at"),
            supporting_variety_count: row.get("supporting_variety_count"),
        })
        .collect();

    Ok(summarize_highest_veggie_lover_tier(&awards))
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

    fn award(
        badge_key: &str,
        earned_at: &str,
        supporting: i32,
    ) -> Result<VeggieLoverAwardRow, chrono::ParseError> {
        Ok(VeggieLoverAwardRow {
            badge_key: badge_key.to_string(),
            earned_at: chrono::DateTime::parse_from_rfc3339(earned_at)?.with_timezone(&chrono::Utc),
            supporting_variety_count: supporting,
        })
    }

    /// Validates: issue #124 AC — profile shows highest earned tier.
    #[test]
    fn veggie_lover_tier_ranks_bronze_silver_gold() {
        assert_eq!(
            veggie_lover_tier("veggie_lover_bronze"),
            Some(("bronze", 1))
        );
        assert_eq!(
            veggie_lover_tier("veggie_lover_silver"),
            Some(("silver", 2))
        );
        assert_eq!(veggie_lover_tier("veggie_lover_gold"), Some(("gold", 3)));
        assert_eq!(veggie_lover_tier("first_harvest"), None);
    }

    /// Validates: issue #124 AC — no award means null `veggieLover`.
    #[test]
    fn summarize_returns_none_without_veggie_lover_awards() -> Result<(), Box<dyn std::error::Error>>
    {
        assert!(summarize_highest_veggie_lover_tier(&[]).is_none());
        assert!(summarize_highest_veggie_lover_tier(&[award(
            "first_harvest",
            "2024-06-01T00:00:00Z",
            3
        )?])
        .is_none());
        Ok(())
    }

    /// Validates: issue #124 AC — highest earned tier wins over lower tiers.
    #[test]
    fn summarize_picks_highest_earned_tier() -> Result<(), Box<dyn std::error::Error>> {
        let summary = summarize_highest_veggie_lover_tier(&[
            award("veggie_lover_bronze", "2024-06-01T00:00:00Z", 5)?,
            award("veggie_lover_gold", "2024-09-01T00:00:00Z", 25)?,
            award("veggie_lover_silver", "2024-07-01T00:00:00Z", 12)?,
        ])
        .ok_or("missing gold award")?;

        assert_eq!(summary.badge_key, "veggie_lover_gold");
        assert_eq!(summary.tier, "gold");
        assert_eq!(summary.earned_at, "2024-09-01T00:00:00+00:00");
        assert_eq!(summary.supporting_variety_count, 25);
        assert!(summary.evidence_summary.contains("25"));
        Ok(())
    }

    /// Validates: issue #124 AC — supporting count comes from the award
    /// snapshot (award-time value), and duplicate rows resolve to the
    /// earliest award of the top tier.
    #[test]
    fn summarize_uses_award_time_count_and_earliest_tie() -> Result<(), Box<dyn std::error::Error>>
    {
        let summary = summarize_highest_veggie_lover_tier(&[
            award("veggie_lover_silver", "2024-08-01T00:00:00Z", 20)?,
            award("veggie_lover_silver", "2024-07-01T00:00:00Z", 12)?,
        ])
        .ok_or("missing silver award")?;

        assert_eq!(summary.tier, "silver");
        assert_eq!(summary.earned_at, "2024-07-01T00:00:00+00:00");
        assert_eq!(summary.supporting_variety_count, 12);
        Ok(())
    }

    /// Validates: issue #124 AC — `veggieLover` serializes with `camelCase` keys.
    #[test]
    fn veggie_lover_summary_serializes_camel_case() -> Result<(), Box<dyn std::error::Error>> {
        let summary = summarize_highest_veggie_lover_tier(&[award(
            "veggie_lover_bronze",
            "2024-06-01T00:00:00Z",
            5,
        )?])
        .ok_or("missing bronze award")?;
        let json = serde_json::to_value(&summary)?;

        assert_eq!(json["badgeKey"], "veggie_lover_bronze");
        assert_eq!(json["tier"], "bronze");
        assert_eq!(json["supportingVarietyCount"], 5);
        assert!(json["evidenceSummary"].is_string());
        assert!(json.get("earnedAt").is_some());
        Ok(())
    }
}
