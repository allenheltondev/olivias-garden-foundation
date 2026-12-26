//! Fixtures for the per-handler entitlement gate tests.
//!
//! The tests call the real handlers against Postgres, so they need
//! `DATABASE_URL` to point at a migrated database, as it does in CI. Without it
//! they skip.
#![allow(clippy::unwrap_used)]

use crate::db;
use lambda_http::request::RequestContext;
use lambda_http::{Body, Request, RequestExt, Response};
use tokio_postgres::Client;
use uuid::Uuid;

pub struct GateCase {
    /// Tier stored in the database, which alone decides access.
    pub tier: &'static str,
    /// Tier claimed by the authorizer context, which may be stale.
    pub claimed_tier: &'static str,
}

const fn case(tier: &'static str, claimed_tier: &'static str) -> GateCase {
    GateCase { tier, claimed_tier }
}

pub const GATE_CASES: [GateCase; 6] = [
    case("free", "free"),
    case("free", "pro"),
    case("supporter", "supporter"),
    case("supporter", "pro"),
    case("pro", "pro"),
    case("pro", "free"),
];

pub struct TestUser {
    pub client: Client,
    pub id: Uuid,
}

impl TestUser {
    /// Insert a user with the given tier, or return `None` without a database.
    pub async fn seed(tier: &str) -> Option<Self> {
        if std::env::var_os("DATABASE_URL").is_none() {
            eprintln!("skipping entitlement gate test: DATABASE_URL is not set");
            return None;
        }
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

        let client = db::connect().await.unwrap();
        let id = Uuid::new_v4();
        client
            .execute(
                "
                insert into users (id, email, display_name, tier)
                values ($1, $2, 'Gate test', $3)
                ",
                &[&id, &format!("gate-{id}@example.com"), &tier],
            )
            .await
            .unwrap();

        Some(Self { client, id })
    }

    pub fn request(&self, claimed_tier: &str, method: &str, uri: &str, body: &str) -> Request {
        let mut context = aws_lambda_events::apigw::ApiGatewayProxyRequestContext::default();
        let fields = [
            ("userId", self.id.to_string()),
            ("tier", claimed_tier.to_string()),
        ];
        for (key, value) in fields {
            context
                .authorizer
                .fields
                .insert(key.to_string(), serde_json::Value::String(value));
        }

        lambda_http::http::Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::from(body))
            .unwrap()
            .with_request_context(RequestContext::ApiGatewayV1(context))
    }

    pub async fn delete(self) {
        for statement in [
            "delete from pro_analytics_events where user_id = $1",
            "delete from ai_usage_events where user_id = $1",
            "delete from agent_tasks where user_id = $1",
            "delete from users where id = $1",
        ] {
            self.client.execute(statement, &[&self.id]).await.unwrap();
        }
    }
}

/// Pro must get `success_status`; every other tier must get the
/// `feature_locked` 403 naming `entitlement_key`.
pub fn assert_gate(
    tier: &str,
    response: &Response<Body>,
    entitlement_key: &str,
    success_status: u16,
) {
    if tier == "pro" {
        assert_eq!(response.status(), success_status, "tier {tier}");
        return;
    }

    assert_eq!(response.status(), 403, "tier {tier}");
    let body: serde_json::Value = serde_json::from_slice(response.body()).unwrap();
    assert_eq!(
        body,
        serde_json::json!({
            "error": "feature_locked",
            "entitlementKey": entitlement_key,
            "requiredTier": "pro",
            "upgradeHintKey": "upgrade.pro",
        }),
        "tier {tier}"
    );
}
