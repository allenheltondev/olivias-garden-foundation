//! Shared setup for the handler entitlement gate tests.
//!
//! The tests call the real handlers against the migrated Postgres named by
//! `DATABASE_URL`, as CI provides it. They write rows, so they only run when
//! that database is on this machine and are skipped otherwise.

#![allow(clippy::unwrap_used)]

use crate::db;
use lambda_http::{request::RequestContext, Body, Request, RequestExt, Response};
use serde_json::{json, Value};
use tokio_postgres::Client;
use uuid::Uuid;

/// `(users.tier, JWT tier)` pairs that must be refused. The last is a stale Pro
/// group on a free account: the database alone decides.
pub const DENIED: [(&str, &str); 3] = [
    ("free", "free"),
    ("supporter", "supporter"),
    ("free", "pro"),
];

/// `(users.tier, JWT tier)` pairs that must be let through, including a Pro
/// account whose JWT group has not caught up yet.
pub const ALLOWED: [(&str, &str); 2] = [("pro", "pro"), ("pro", "free")];

pub async fn connect() -> Option<Client> {
    let is_local = std::env::var("DATABASE_URL")
        .is_ok_and(|url| url.contains("@localhost") || url.contains("@127.0.0.1"));
    if !is_local {
        eprintln!("skipping: DATABASE_URL does not name a local database");
        return None;
    }

    // `main` installs this for the real Lambda; `db::connect` needs it.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    Some(db::connect().await.unwrap())
}

pub async fn seed_user(client: &Client, tier: &str) -> Uuid {
    let user_id = Uuid::new_v4();
    client
        .execute(
            "insert into users (id, tier) values ($1, $2)",
            &[&user_id, &tier],
        )
        .await
        .unwrap();
    user_id
}

pub async fn remove_user(client: &Client, user_id: Uuid) {
    // Analytics events outlive their user (`on delete set null`).
    for statement in [
        "delete from pro_analytics_events where user_id = $1",
        "delete from users where id = $1",
    ] {
        client.execute(statement, &[&user_id]).await.unwrap();
    }
}

/// Rows a handler has written for this user to `table`.
pub async fn count(client: &Client, table: &str, user_id: Uuid) -> i64 {
    let statement = format!("select count(*) from {table} where user_id = $1");
    client
        .query_one(&statement, &[&user_id])
        .await
        .unwrap()
        .get(0)
}

pub fn request(
    method: &str,
    uri: &str,
    user_id: Uuid,
    jwt_tier: &str,
    body: Option<Value>,
) -> Request {
    let mut context = aws_lambda_events::apigw::ApiGatewayProxyRequestContext::default();
    let fields = &mut context.authorizer.fields;
    fields.insert("userId".to_string(), json!(user_id.to_string()));
    fields.insert("tier".to_string(), json!(jwt_tier));

    lambda_http::http::Request::builder()
        .method(method)
        .uri(uri)
        .body(body.map_or(Body::Empty, |value| Body::Text(value.to_string())))
        .unwrap()
        .with_request_context(RequestContext::ApiGatewayV1(context))
}

pub fn read(response: Result<Response<Body>, lambda_http::Error>) -> (u16, Value) {
    let response = response.unwrap();
    let body = serde_json::from_slice(response.body()).unwrap();
    (response.status().as_u16(), body)
}

pub fn assert_locked(status: u16, body: &Value, entitlement_key: &str) {
    assert_eq!(status, 403, "{body}");
    assert_eq!(
        *body,
        json!({
            "error": "feature_locked",
            "entitlementKey": entitlement_key,
            "requiredTier": "pro",
            "upgradeHintKey": "upgrade.pro"
        })
    );
}
