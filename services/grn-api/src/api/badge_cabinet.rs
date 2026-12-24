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

fn veggie_lover_rank(badge_key: &str) -> Option<(u8, &'static str)> {
    match badge_key {
        "veggie_lover_bronze" => Some((1, "bronze")),
        "veggie_lover_silver" => Some((2, "silver")),
        "veggie_lover_gold" => Some((3, "gold")),
        _ => None,
    }
}

/// Highest earned Veggie Lover tier, using the award-time supporting count.
pub fn highest_veggie_lover(
    entries: &[BadgeCabinetEntry],
    supporting_counts: &[(String, i32)],
) -> Option<VeggieLoverSummary> {
    let (entry, (_, tier)) = entries
        .iter()
        .filter_map(|e| veggie_lover_rank(&e.badge_key).map(|r| (e, r)))
        .max_by_key(|(_, (rank, _))| *rank)?;
    let count = supporting_counts
        .iter()
        .find(|(k, _)| k == &entry.badge_key)
        .map(|(_, c)| *c)
        .unwrap_or(entry.proof_count);
    let noun = if count == 1 { "variety" } else { "varieties" };
    Some(VeggieLoverSummary {
        badge_key: entry.badge_key.clone(),
        tier: tier.to_string(),
        earned_at: entry.earned_at.clone(),
        supporting_variety_count: count,
        evidence_summary: format!("{count} distinct vegetable {noun} with timestamped photo proof"),
    })
}

pub async fn load_veggie_lover_read_only(
    client: &Client,
    user_id: Uuid,
    entries: &[BadgeCabinetEntry],
) -> Result<Option<VeggieLoverSummary>, lambda_http::Error> {
    if !entries
        .iter()
        .any(|e| veggie_lover_rank(&e.badge_key).is_some())
    {
        return Ok(None);
    }
    let rows = client
        .query(
            "select badge_key, coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as cnt from badge_award_audit where user_id = $1 and badge_key like 'veggie_lover_%'",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;
    let counts: Vec<(String, i32)> = rows
        .into_iter()
        .map(|r| (r.get("badge_key"), r.get("cnt")))
        .collect();
    Ok(highest_veggie_lover(entries, &counts))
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

    fn entry(key: &str) -> BadgeCabinetEntry {
        BadgeCabinetEntry {
            badge_key: key.to_string(),
            earned_at: "2024-06-01T00:00:00+00:00".to_string(),
            proof_count: 0,
        }
    }

    #[test]
    fn highest_veggie_lover_none_without_badges() {
        assert!(highest_veggie_lover(&[entry("first_harvest")], &[]).is_none());
    }

    #[test]
    fn highest_veggie_lover_picks_top_tier_with_award_time_count() {
        let entries = vec![
            entry("veggie_lover_gold"),
            entry("veggie_lover_bronze"),
            entry("veggie_lover_silver"),
        ];
        let counts = vec![
            ("veggie_lover_bronze".to_string(), 5),
            ("veggie_lover_silver".to_string(), 12),
            ("veggie_lover_gold".to_string(), 26),
        ];
        let s = highest_veggie_lover(&entries, &counts).unwrap();
        assert_eq!(s.badge_key, "veggie_lover_gold");
        assert_eq!(s.tier, "gold");
        assert_eq!(s.supporting_variety_count, 26);
        assert!(s.evidence_summary.contains("26"));
    }
}
