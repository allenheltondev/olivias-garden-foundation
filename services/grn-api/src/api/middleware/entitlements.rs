use crate::models::entitlements::{
    EntitlementsPolicy, EntitlementsResponse, FeatureLockedErrorResponse,
};
use serde::Deserialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;
use tokio_postgres::Client;
use uuid::Uuid;

const ENTITLEMENTS_CONFIG_JSON: &str =
    include_str!("../../../../../config/entitlements/v1.tiers.json");
const DEFAULT_TIER: &str = "free";
const PRO_TIER: &str = "pro";

static ENTITLEMENTS_CONFIG: OnceLock<Result<EntitlementsConfig, String>> = OnceLock::new();

#[derive(Debug, Deserialize)]
struct EntitlementsConfig {
    version: String,
    tiers: HashMap<String, TierConfig>,
    policies: PolicyConfig,
}

#[derive(Debug, Deserialize)]
struct TierConfig {
    #[allow(dead_code)]
    name: String,
    #[allow(dead_code)]
    description: Option<String>,
    #[serde(default)]
    inherits: Vec<String>,
    #[serde(default)]
    entitlements: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct PolicyConfig {
    ai_is_pro_only: bool,
    free_reminders_are_deterministic_only: bool,
}

#[allow(dead_code)]
pub struct FeatureLockedError {
    pub entitlement_key: String,
}

#[allow(dead_code)]
impl FeatureLockedError {
    pub fn to_response(&self) -> FeatureLockedErrorResponse {
        FeatureLockedErrorResponse {
            error: "feature_locked".to_string(),
            entitlement_key: self.entitlement_key.clone(),
            required_tier: PRO_TIER.to_string(),
            upgrade_hint_key: "upgrade.pro".to_string(),
        }
    }
}

pub async fn get_entitlements_snapshot(
    client: &Client,
    user_id: Uuid,
) -> Result<EntitlementsResponse, lambda_http::Error> {
    let tier = load_user_tier(client, user_id).await?;
    let config = load_entitlements_config()?;
    let resolved_tier = if config.tiers.contains_key(&tier) {
        tier
    } else {
        DEFAULT_TIER.to_string()
    };

    let entitlements = resolve_entitlements_for_tier(config, &resolved_tier)?;

    Ok(EntitlementsResponse {
        tier: resolved_tier,
        entitlements_version: config.version.clone(),
        entitlements,
        policy: EntitlementsPolicy {
            ai_is_pro_only: config.policies.ai_is_pro_only,
            free_reminders_deterministic_only: config
                .policies
                .free_reminders_are_deterministic_only,
        },
    })
}

pub async fn require_entitlement(
    client: &Client,
    user_id: Uuid,
    entitlement_key: &str,
) -> Result<(), FeatureLockedError> {
    let snapshot = get_entitlements_snapshot(client, user_id)
        .await
        .map_err(|_| FeatureLockedError {
            entitlement_key: entitlement_key.to_string(),
        })?;

    if snapshot
        .entitlements
        .iter()
        .any(|key| key == entitlement_key)
    {
        Ok(())
    } else {
        Err(FeatureLockedError {
            entitlement_key: entitlement_key.to_string(),
        })
    }
}

#[cfg(test)]
fn tier_has_entitlement(
    config: &EntitlementsConfig,
    tier: &str,
    entitlement_key: &str,
) -> Result<bool, lambda_http::Error> {
    let entitlements = resolve_entitlements_for_tier(config, tier)?;
    Ok(entitlements.iter().any(|key| key == entitlement_key))
}

fn load_entitlements_config() -> Result<&'static EntitlementsConfig, lambda_http::Error> {
    let config = ENTITLEMENTS_CONFIG.get_or_init(|| {
        serde_json::from_str::<EntitlementsConfig>(ENTITLEMENTS_CONFIG_JSON)
            .map_err(|e| format!("Failed to parse entitlements config: {e}"))
    });

    match config {
        Ok(parsed) => Ok(parsed),
        Err(error) => Err(lambda_http::Error::from(error.clone())),
    }
}

fn resolve_entitlements_for_tier(
    config: &EntitlementsConfig,
    tier: &str,
) -> Result<Vec<String>, lambda_http::Error> {
    let mut entitlements = BTreeSet::new();
    let mut visiting = HashSet::new();

    collect_entitlements_recursive(config, tier, &mut entitlements, &mut visiting)?;

    Ok(entitlements.into_iter().collect())
}

fn collect_entitlements_recursive(
    config: &EntitlementsConfig,
    tier: &str,
    entitlements: &mut BTreeSet<String>,
    visiting: &mut HashSet<String>,
) -> Result<(), lambda_http::Error> {
    if !visiting.insert(tier.to_string()) {
        return Err(lambda_http::Error::from(format!(
            "Entitlements config cycle detected at tier '{tier}'"
        )));
    }

    let tier_config = config.tiers.get(tier).ok_or_else(|| {
        lambda_http::Error::from(format!("Unknown tier in entitlements config: {tier}"))
    })?;

    for parent in &tier_config.inherits {
        collect_entitlements_recursive(config, parent, entitlements, visiting)?;
    }

    for entitlement in &tier_config.entitlements {
        entitlements.insert(entitlement.clone());
    }

    visiting.remove(tier);

    Ok(())
}

async fn load_user_tier(client: &Client, user_id: Uuid) -> Result<String, lambda_http::Error> {
    let row = client
        .query_opt(
            "select tier from users where id = $1 and deleted_at is null",
            &[&user_id],
        )
        .await
        .map_err(|e| lambda_http::Error::from(format!("Database query error: {e}")))?;

    Ok(row
        .and_then(|r| r.get::<_, Option<String>>("tier"))
        .unwrap_or_else(|| DEFAULT_TIER.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_or_skip() -> Option<&'static EntitlementsConfig> {
        let config = load_entitlements_config();
        assert!(
            config.is_ok(),
            "entitlements config should parse successfully"
        );
        config.ok()
    }

    fn resolve_or_skip(config: &EntitlementsConfig, tier: &str) -> Option<Vec<String>> {
        let entitlements = resolve_entitlements_for_tier(config, tier);
        assert!(entitlements.is_ok(), "tier should resolve successfully");
        entitlements.ok()
    }

    #[test]
    fn free_tier_has_only_free_entitlements() {
        let Some(config) = config_or_skip() else {
            return;
        };
        let Some(entitlements) = resolve_or_skip(config, "free") else {
            return;
        };

        assert!(entitlements.contains(&"core.discovery".to_string()));
        assert!(!entitlements.contains(&"ai.copilot.weekly_grow_plan".to_string()));
    }

    #[test]
    fn pro_tier_inherits_free_and_has_pro_entitlements() {
        let Some(config) = config_or_skip() else {
            return;
        };
        let Some(entitlements) = resolve_or_skip(config, "pro") else {
            return;
        };

        assert!(entitlements.contains(&"core.discovery".to_string()));
        assert!(entitlements.contains(&"ai.copilot.weekly_grow_plan".to_string()));
        assert!(entitlements.contains(&"pro.analytics.read".to_string()));
    }

    #[test]
    fn policy_flags_match_phase6_rules() {
        let Some(config) = config_or_skip() else {
            return;
        };

        assert!(config.policies.ai_is_pro_only);
        assert!(config.policies.free_reminders_are_deterministic_only);
    }

    #[test]
    fn pro_entitlement_denied_for_free_tier() {
        let Some(config) = config_or_skip() else {
            return;
        };

        let has_entitlement = tier_has_entitlement(config, "free", "ai.copilot.weekly_grow_plan");
        assert!(has_entitlement.is_ok());
        assert!(!has_entitlement.unwrap_or(true));
    }

    #[test]
    fn pro_entitlement_allowed_for_pro_tier() {
        let Some(config) = config_or_skip() else {
            return;
        };

        let has_entitlement = tier_has_entitlement(config, "pro", "ai.copilot.weekly_grow_plan");
        assert!(has_entitlement.is_ok());
        assert!(has_entitlement.unwrap_or(false));
    }

    #[test]
    fn supporter_tier_inherits_free_and_has_no_pro_entitlements() {
        let Some(config) = config_or_skip() else {
            return;
        };
        let Some(entitlements) = resolve_or_skip(config, "supporter") else {
            return;
        };

        assert!(entitlements.contains(&"core.discovery".to_string()));
        assert!(!entitlements.contains(&"ai.copilot.weekly_grow_plan".to_string()));
        assert!(!entitlements.contains(&"pro.analytics.read".to_string()));
    }

    #[test]
    fn pro_entitlement_denied_for_supporter_tier() {
        let Some(config) = config_or_skip() else {
            return;
        };

        let has_entitlement =
            tier_has_entitlement(config, "supporter", "ai.copilot.weekly_grow_plan");
        assert!(has_entitlement.is_ok());
        assert!(!has_entitlement.unwrap_or(true));
    }

    #[test]
    fn feature_locked_error_response_contains_upgrade_hint_key() {
        let response = FeatureLockedError {
            entitlement_key: "ai.feed_insights.read".to_string(),
        }
        .to_response();

        assert_eq!(response.error, "feature_locked");
        assert_eq!(response.entitlement_key, "ai.feed_insights.read");
        assert_eq!(response.required_tier, "pro");
        assert_eq!(response.upgrade_hint_key, "upgrade.pro");
    }

    // Lock down LLM-touching entitlements at the config level so a future
    // edit cannot accidentally hand them to the free tier. Every handler
    // that invokes an LLM (or schedules one) must key off one of these.
    const LLM_BACKED_ENTITLEMENTS: &[&str] = &[
        "ai.copilot.weekly_grow_plan",
        "ai.copilot.garden_review",
        "ai.feed_insights.read",
        "agent.tasks.automation",
    ];

    #[test]
    fn llm_entitlements_are_denied_to_free_tier() {
        let Some(config) = config_or_skip() else {
            return;
        };

        for key in LLM_BACKED_ENTITLEMENTS {
            let lookup = tier_has_entitlement(config, "free", key);
            assert!(lookup.is_ok(), "entitlement lookup failed for {key}");
            assert!(
                !lookup.unwrap_or(true),
                "free tier must not be granted LLM-backed entitlement {key}",
            );
        }
    }

    #[test]
    fn llm_entitlements_are_granted_to_pro_tier() {
        let Some(config) = config_or_skip() else {
            return;
        };

        for key in LLM_BACKED_ENTITLEMENTS {
            let lookup = tier_has_entitlement(config, "pro", key);
            assert!(lookup.is_ok(), "entitlement lookup failed for {key}");
            assert!(
                lookup.unwrap_or(false),
                "pro tier must be granted LLM-backed entitlement {key}",
            );
        }
    }

    // Every Pro-gated endpoint key, including the non-LLM analytics key.
    // Handlers gate on these via `require_entitlement`; this matrix locks the
    // config so free and supporter are always denied and pro is always granted.
    const PRO_GATED_ENTITLEMENTS: &[&str] = &[
        "ai.copilot.weekly_grow_plan",
        "ai.copilot.garden_review",
        "ai.feed_insights.read",
        "agent.tasks.automation",
        "pro.analytics.read",
    ];

    #[test]
    fn pro_gated_entitlements_denied_for_free_and_supporter_granted_for_pro() {
        let Some(config) = config_or_skip() else {
            return;
        };

        for key in PRO_GATED_ENTITLEMENTS {
            for tier in ["free", "supporter"] {
                let lookup = tier_has_entitlement(config, tier, key);
                assert!(lookup.is_ok(), "entitlement lookup failed for {tier}/{key}");
                assert!(
                    !lookup.unwrap_or(true),
                    "{tier} tier must not be granted Pro entitlement {key}",
                );
            }

            let lookup = tier_has_entitlement(config, "pro", key);
            assert!(lookup.is_ok(), "entitlement lookup failed for pro/{key}");
            assert!(
                lookup.unwrap_or(false),
                "pro tier must be granted Pro entitlement {key}",
            );
        }
    }

    #[test]
    fn llm_entitlements_are_denied_to_supporter_tier() {
        let Some(config) = config_or_skip() else {
            return;
        };

        for key in LLM_BACKED_ENTITLEMENTS {
            let lookup = tier_has_entitlement(config, "supporter", key);
            assert!(lookup.is_ok(), "entitlement lookup failed for {key}");
            assert!(
                !lookup.unwrap_or(true),
                "supporter tier must not be granted LLM-backed entitlement {key}",
            );
        }
    }
}
