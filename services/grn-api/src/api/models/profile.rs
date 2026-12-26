use crate::badge_cabinet::{BadgeCabinetEntry, VeggieLoverSummary};
use crate::gardener_tier::GardenerTierProfile;
use crate::tips_framework::{ExperienceLevel, ExperienceSignals, GardeningTip};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UserType {
    Grower,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowerProfile {
    pub home_zone: Option<String>,
    pub address: Option<String>,
    pub geo_key: Option<String>,
    pub lat: Option<f64>,
    pub lng: Option<f64>,
    pub share_radius_miles: String,
    pub is_organization: bool,
    pub organization_name: Option<String>,
    pub units: String,
    pub locale: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UserRatingSummary {
    pub avg_score: String,
    pub rating_count: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionMetadata {
    pub tier: String,
    pub subscription_status: String,
    pub pro_expires_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeProfileResponse {
    pub id: String,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub is_verified: bool,
    pub user_type: Option<UserType>,
    pub onboarding_completed: bool,
    pub created_at: String,
    pub subscription: SubscriptionMetadata,
    pub gardener_tier: GardenerTierProfile,
    pub badge_cabinet: Vec<BadgeCabinetEntry>,
    pub seasonal_timeline: Vec<SeasonalTimelineEntry>,
    pub flower_power: Option<FlowerPowerSummary>,
    pub experience_level: ExperienceLevel,
    pub experience_signals: ExperienceSignals,
    pub curated_tips: Vec<GardeningTip>,
    pub grower_profile: Option<GrowerProfile>,
    pub rating_summary: Option<UserRatingSummary>,
    pub veggie_lover: Option<VeggieLoverSummary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonalTimelineEntry {
    pub badge_key: String,
    pub level: i32,
    pub earned_at: String,
}

/// Highest earned Flower Power tier plus a short evidence summary.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlowerPowerSummary {
    pub badge_key: String,
    pub tier: String,
    pub earned_at: String,
    pub variety_count: i32,
    pub evidence_summary: String,
}

impl FlowerPowerSummary {
    fn tier_rank(badge_key: &str) -> Option<(u8, &'static str)> {
        match badge_key {
            "flower_power_bronze" => Some((1, "bronze")),
            "flower_power_silver" => Some((2, "silver")),
            "flower_power_gold" => Some((3, "gold")),
            _ => None,
        }
    }

    /// Picks the highest earned tier from the cabinet, or None if none earned.
    pub fn from_cabinet(cabinet: &[BadgeCabinetEntry]) -> Option<Self> {
        cabinet
            .iter()
            .filter_map(|e| Self::tier_rank(&e.badge_key).map(|(rank, tier)| (rank, tier, e)))
            .max_by_key(|(rank, _, _)| *rank)
            .map(|(_, tier, e)| {
                let count = e.variety_count.unwrap_or(e.proof_count);
                FlowerPowerSummary {
                    badge_key: e.badge_key.clone(),
                    tier: tier.to_string(),
                    earned_at: e.earned_at.clone(),
                    variety_count: count,
                    evidence_summary: format!(
                        "Awarded for {count} distinct flower varieties grown with timestamped photo proof"
                    ),
                }
            })
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod flower_power_tests {
    use super::*;

    fn entry(key: &str, count: Option<i32>) -> BadgeCabinetEntry {
        BadgeCabinetEntry {
            badge_key: key.to_string(),
            earned_at: "2025-01-01T00:00:00+00:00".to_string(),
            proof_count: 0,
            variety_count: count,
        }
    }

    #[test]
    fn none_without_flower_power_badges() {
        assert!(FlowerPowerSummary::from_cabinet(&[entry("first_harvest", None)]).is_none());
    }

    #[test]
    fn picks_highest_tier_with_variety_count() {
        let cabinet = vec![
            entry("flower_power_gold", Some(16)),
            entry("flower_power_bronze", Some(3)),
            entry("flower_power_silver", Some(8)),
        ];
        let s = FlowerPowerSummary::from_cabinet(&cabinet).unwrap();
        assert_eq!(s.tier, "gold");
        assert_eq!(s.variety_count, 16);
        assert!(s.evidence_summary.starts_with("Awarded for 16 distinct flower varieties"));
    }
}

#[derive(Debug, Serialize)]
pub struct PublicUserResponse {
    pub id: String,
    pub display_name: Option<String>,
    pub created_at: String,
    pub grower_profile: Option<GrowerProfile>,
    pub rating_summary: Option<UserRatingSummary>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowerProfileInput {
    pub home_zone: String,
    pub address: String,
    pub share_radius_miles: f64,
    #[serde(default)]
    pub is_organization: bool,
    pub organization_name: Option<String>,
    pub units: String,
    pub locale: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutMeRequest {
    pub display_name: Option<String>,
    pub user_type: Option<UserType>,
    pub grower_profile: Option<GrowerProfileInput>,
}
