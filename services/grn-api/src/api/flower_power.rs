//! Read side of the Flower Power badge ladder. Awards are written by the
//! profile-derived worker (`functions/flower-power.mjs`).

use serde::Serialize;
use tokio_postgres::Client;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowerPowerBadge {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub supporting_variety_count: i32,
    pub evidence_summary: String,
}

const HIGHEST_TIER_SQL: &str = "
    select badge_key, awarded_at,
           coalesce((award_snapshot->>'supportingVarietyCount')::int, 0) as supporting_variety_count
    from badge_award_audit
    where user_id = $1
      and badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold')
    order by case badge_key
               when 'flower_power_gold' then 3
               when 'flower_power_silver' then 2
               else 1
             end desc,
             awarded_at asc
    limit 1
";

/// Highest earned tier, or `None` when the user has not earned one.
pub async fn load_highest_read_only(
    client: &Client,
    user_id: Uuid,
) -> Result<Option<FlowerPowerBadge>, lambda_http::Error> {
    let row = client
        .query_opt(HIGHEST_TIER_SQL, &[&user_id])
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    Ok(row.map(|row| {
        build_badge(
            row.get("badge_key"),
            row.get::<_, chrono::DateTime<chrono::Utc>>("awarded_at")
                .to_rfc3339(),
            row.get("supporting_variety_count"),
        )
    }))
}

fn build_badge(
    badge_key: String,
    earned_at: String,
    supporting_variety_count: i32,
) -> FlowerPowerBadge {
    let tier = badge_key.trim_start_matches("flower_power_").to_string();
    FlowerPowerBadge {
        badge_key,
        tier,
        earned_at,
        supporting_variety_count,
        evidence_summary: format!(
            "{supporting_variety_count} distinct flower varieties with photo proof"
        ),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn badge_serializes_the_profile_contract() {
        let badge = build_badge(
            "flower_power_silver".to_string(),
            "2026-06-01T00:00:00+00:00".to_string(),
            9,
        );

        assert_eq!(
            serde_json::to_value(badge).unwrap(),
            serde_json::json!({
                "badgeKey": "flower_power_silver",
                "tier": "silver",
                "earnedAt": "2026-06-01T00:00:00+00:00",
                "supportingVarietyCount": 9,
                "evidenceSummary": "9 distinct flower varieties with photo proof"
            })
        );
    }
}
