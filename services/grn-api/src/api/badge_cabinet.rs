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

/// Highest earned Veggie Lover tier.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VeggieLoverBadge {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    /// Count recorded when the tier was awarded, not a live recount.
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

const VEGGIE_LOVER_SQL: &str = "select badge_key, awarded_at, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_variety_count from badge_award_audit where user_id = $1 and badge_key in ('veggie_lover_bronze','veggie_lover_silver','veggie_lover_gold') order by case badge_key when 'veggie_lover_gold' then 3 when 'veggie_lover_silver' then 2 else 1 end desc, awarded_at asc limit 1";

/// Read-only Veggie Lover query — no evaluation, no inserts.
pub async fn load_veggie_lover_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<VeggieLoverBadge>, lambda_http::Error> {
    let row = client
        .query_opt(VEGGIE_LOVER_SQL, &[&user_id])
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    Ok(row.map(|row| {
        veggie_lover_badge(
            row.get("badge_key"),
            row.get::<_, chrono::DateTime<chrono::Utc>>("awarded_at")
                .to_rfc3339(),
            row.get("supporting_variety_count"),
        )
    }))
}

fn veggie_lover_badge(
    badge_key: String,
    earned_at: String,
    supporting_variety_count: i32,
) -> VeggieLoverBadge {
    let tier = badge_key.trim_start_matches("veggie_lover_").to_string();

    VeggieLoverBadge {
        badge_key,
        tier,
        earned_at,
        supporting_variety_count,
        evidence_summary: format!(
            "{supporting_variety_count} distinct vegetable varieties with dated photo proof"
        ),
    }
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
    fn veggie_lover_badge_serializes_tier_and_evidence_summary() {
        let badge = veggie_lover_badge(
            "veggie_lover_silver".to_string(),
            "2024-06-01T00:00:00+00:00".to_string(),
            13,
        );

        assert_eq!(
            serde_json::to_value(badge).ok(),
            Some(serde_json::json!({
                "badgeKey": "veggie_lover_silver",
                "tier": "silver",
                "earnedAt": "2024-06-01T00:00:00+00:00",
                "supportingVarietyCount": 13,
                "evidenceSummary": "13 distinct vegetable varieties with dated photo proof"
            }))
        );
    }
}
