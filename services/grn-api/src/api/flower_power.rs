use serde::Serialize;
use tokio_postgres::Client;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlowerPowerProfile {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

/// One Flower Power award row, reduced to what the profile needs.
#[derive(Debug, Clone, PartialEq, Eq)]
struct AwardRow {
    badge_key: String,
    earned_at: String,
    supporting_variety_count: i32,
}

fn tier_rank(badge_key: &str) -> u8 {
    match badge_key {
        "flower_power_gold" => 3,
        "flower_power_silver" => 2,
        "flower_power_bronze" => 1,
        _ => 0,
    }
}

fn tier_name(badge_key: &str) -> &str {
    badge_key.strip_prefix("flower_power_").unwrap_or(badge_key)
}

/// Highest earned tier wins: gold > silver > bronze.
fn highest_earned(awards: &[AwardRow]) -> Option<&AwardRow> {
    awards
        .iter()
        .max_by_key(|award| tier_rank(&award.badge_key))
}

fn evidence_summary(supporting_variety_count: i32) -> String {
    if supporting_variety_count == 1 {
        "1 distinct flower variety with timestamped photo evidence".to_string()
    } else {
        format!(
            "{supporting_variety_count} distinct flower varieties with timestamped photo evidence"
        )
    }
}

fn to_profile(award: &AwardRow) -> FlowerPowerProfile {
    FlowerPowerProfile {
        badge_key: award.badge_key.clone(),
        tier: tier_name(&award.badge_key).to_string(),
        earned_at: award.earned_at.clone(),
        supporting_variety_count: award.supporting_variety_count,
        evidence_summary: evidence_summary(award.supporting_variety_count),
    }
}

/// Read-only Flower Power query — no evaluation, no inserts. Returns the
/// highest earned tier using the award-time supporting variety count stored
/// in the award snapshot, or None when no Flower Power badge was earned.
pub async fn load_flower_power_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<FlowerPowerProfile>, lambda_http::Error> {
    let rows = client
        .query(
            "select badge_key, awarded_at, award_snapshot from badge_award_audit where user_id = $1 and badge_key in ('flower_power_bronze','flower_power_silver','flower_power_gold')",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    let awards: Vec<AwardRow> = rows
        .iter()
        .map(|row| {
            let badge_key: String = row.get("badge_key");
            let awarded_at: chrono::DateTime<chrono::Utc> = row.get("awarded_at");
            let snapshot: serde_json::Value = row.get("award_snapshot");
            // The award-time supporting count is the source of truth; fall
            // back to proofCount for snapshots written before the field existed.
            let supporting_variety_count = snapshot
                .get("supportingVarietyCount")
                .and_then(serde_json::Value::as_i64)
                .or_else(|| {
                    snapshot
                        .get("proofCount")
                        .and_then(serde_json::Value::as_i64)
                })
                .and_then(|count| i32::try_from(count).ok())
                .unwrap_or(0);
            AwardRow {
                badge_key,
                earned_at: awarded_at.to_rfc3339(),
                supporting_variety_count,
            }
        })
        .collect();

    Ok(highest_earned(&awards).map(to_profile))
}

#[cfg(test)]
#[allow(clippy::panic)]
mod tests {
    use super::*;

    fn award(badge_key: &str, count: i32) -> AwardRow {
        AwardRow {
            badge_key: badge_key.to_string(),
            earned_at: "2024-06-01T00:00:00+00:00".to_string(),
            supporting_variety_count: count,
        }
    }

    #[test]
    fn highest_earned_returns_none_without_awards() {
        assert!(highest_earned(&[]).is_none());
    }

    #[test]
    fn highest_earned_picks_gold_over_silver_and_bronze() {
        let awards = vec![
            award("flower_power_bronze", 3),
            award("flower_power_gold", 15),
            award("flower_power_silver", 8),
        ];
        let Some(best) = highest_earned(&awards) else {
            panic!("an award must win");
        };
        assert_eq!(best.badge_key, "flower_power_gold");
    }

    #[test]
    fn highest_earned_picks_silver_over_bronze() {
        let awards = vec![
            award("flower_power_bronze", 3),
            award("flower_power_silver", 8),
        ];
        let Some(best) = highest_earned(&awards) else {
            panic!("an award must win");
        };
        assert_eq!(best.badge_key, "flower_power_silver");
    }

    #[test]
    fn profile_uses_award_time_supporting_count() {
        // The count recorded at award time (5) is shown, not the tier
        // threshold (3) and not a recomputed value.
        let profile = to_profile(&award("flower_power_bronze", 5));
        assert_eq!(profile.badge_key, "flower_power_bronze");
        assert_eq!(profile.tier, "bronze");
        assert_eq!(profile.supporting_variety_count, 5);
        assert_eq!(
            profile.evidence_summary,
            "5 distinct flower varieties with timestamped photo evidence"
        );
    }

    #[test]
    fn profile_serializes_with_camel_case_shape() {
        let profile = to_profile(&award("flower_power_gold", 15));
        let json =
            serde_json::to_value(&profile).unwrap_or_else(|e| panic!("serialization failed: {e}"));

        assert_eq!(json["badgeKey"], "flower_power_gold");
        assert_eq!(json["tier"], "gold");
        assert_eq!(json["earnedAt"], "2024-06-01T00:00:00+00:00");
        assert_eq!(json["supportingVarietyCount"], 15);
        assert_eq!(
            json["evidenceSummary"],
            "15 distinct flower varieties with timestamped photo evidence"
        );
    }

    #[test]
    fn evidence_summary_singular_for_one_variety() {
        assert_eq!(
            evidence_summary(1),
            "1 distinct flower variety with timestamped photo evidence"
        );
    }
}
