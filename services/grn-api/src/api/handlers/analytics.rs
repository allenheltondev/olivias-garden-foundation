use crate::auth::extract_auth_context;
use crate::db;
use crate::middleware::entitlements;
use lambda_http::{Body, Request, Response};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackEventRequest {
    pub event_name: String,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProKpiResponse {
    pub window_days: i32,
    pub funnel: HashMap<String, i64>,
    pub conversion_rate: f64,
}

pub async fn track_pro_event(
    request: &Request,
    _correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;

    let payload: TrackEventRequest = parse_json_body(request)?;

    if !matches!(
        payload.event_name.as_str(),
        "paywall_view" | "checkout_start" | "subscribe" | "cancel"
    ) {
        return error_response(400, "Unsupported analytics event");
    }

    let client = db::connect().await?;
    if let Err(feature_locked) =
        entitlements::require_entitlement(&client, user_id, "pro.analytics.read").await
    {
        return json_response(403, &feature_locked.to_response());
    }

    client
        .execute(
            "
            insert into pro_analytics_events (user_id, event_name, event_source, metadata)
            values ($1, $2, 'frontend', $3)
            ",
            &[&user_id, &payload.event_name, &payload.metadata],
        )
        .await
        .map_err(|e| db_error(&e))?;

    json_response(202, &serde_json::json!({"accepted": true}))
}

pub async fn get_pro_kpis(
    request: &Request,
    _correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;

    let window_days = parse_window_days(request).unwrap_or(7);
    let client = db::connect().await?;

    if let Err(feature_locked) =
        entitlements::require_entitlement(&client, user_id, "pro.analytics.read").await
    {
        return json_response(403, &feature_locked.to_response());
    }

    let rows = client
        .query(
            "
            select event_name, count(*)::bigint as total
              from pro_analytics_events
             where occurred_at >= now() - make_interval(days => $1)
             group by event_name
            ",
            &[&window_days],
        )
        .await
        .map_err(|e| db_error(&e))?;

    let mut funnel: HashMap<String, i64> = HashMap::new();
    for row in rows {
        let event_name: String = row.get("event_name");
        let total: i64 = row.get("total");
        funnel.insert(event_name, total);
    }

    let checkout_start = *funnel.get("checkout_start").unwrap_or(&0);
    let subscribe = *funnel.get("subscribe").unwrap_or(&0);
    let conversion_rate = if checkout_start > 0 {
        count_to_f64(subscribe) / count_to_f64(checkout_start)
    } else {
        0.0
    };

    json_response(
        200,
        &ProKpiResponse {
            window_days,
            funnel,
            conversion_rate,
        },
    )
}

pub async fn log_backend_event(
    client: &tokio_postgres::Client,
    user_id: Option<Uuid>,
    event_name: &str,
    metadata: Option<serde_json::Value>,
) -> Result<(), lambda_http::Error> {
    client
        .execute(
            "
            insert into pro_analytics_events (user_id, event_name, event_source, metadata)
            values ($1, $2, 'backend', $3)
            ",
            &[&user_id, &event_name, &metadata],
        )
        .await
        .map_err(|e| db_error(&e))?;

    Ok(())
}

fn parse_window_days(request: &Request) -> Option<i32> {
    request.uri().query().and_then(|query| {
        query
            .split('&')
            .find_map(|pair| pair.split_once('='))
            .and_then(|(k, v)| {
                if k == "days" {
                    v.parse::<i32>().ok()
                } else {
                    None
                }
            })
    })
}

fn parse_json_body<T: serde::de::DeserializeOwned>(
    request: &Request,
) -> Result<T, lambda_http::Error> {
    match request.body() {
        Body::Text(text) => serde_json::from_str::<T>(text)
            .map_err(|e| lambda_http::Error::from(format!("Invalid JSON body: {e}"))),
        Body::Binary(bytes) => serde_json::from_slice::<T>(bytes)
            .map_err(|e| lambda_http::Error::from(format!("Invalid JSON body: {e}"))),
        Body::Empty => Err(lambda_http::Error::from(
            "Request body is required".to_string(),
        )),
    }
}

fn json_response<T: Serialize>(
    status: u16,
    payload: &T,
) -> Result<Response<Body>, lambda_http::Error> {
    let body = serde_json::to_string(payload)
        .map_err(|e| lambda_http::Error::from(format!("Failed to serialize response: {e}")))?;

    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Body::from(body))
        .map_err(|e| lambda_http::Error::from(e.to_string()))
}

fn error_response(status: u16, message: &str) -> Result<Response<Body>, lambda_http::Error> {
    json_response(status, &serde_json::json!({ "error": message }))
}

fn count_to_f64(value: i64) -> f64 {
    i32::try_from(value).map_or_else(|_| f64::from(i32::MAX), f64::from)
}

fn db_error(error: &tokio_postgres::Error) -> lambda_http::Error {
    lambda_http::Error::from(format!("Database query error: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::middleware::gate_test_support as gate;

    async fn track(user_id: Uuid, jwt_tier: &str, event_name: &str) -> (u16, serde_json::Value) {
        let body = serde_json::json!({ "eventName": event_name });
        let request = gate::request(
            "POST",
            "/analytics/pro/events",
            user_id,
            jwt_tier,
            Some(body),
        );
        gate::read(track_pro_event(&request, "test").await)
    }

    async fn kpis(user_id: Uuid, jwt_tier: &str) -> (u16, serde_json::Value) {
        let request = gate::request("GET", "/analytics/pro/kpis", user_id, jwt_tier, None);
        gate::read(get_pro_kpis(&request, "test").await)
    }

    #[tokio::test]
    async fn track_event_gate_allows_only_pro() {
        let Some(db) = gate::connect().await else {
            return;
        };

        for (db_tier, jwt_tier) in gate::DENIED {
            let user_id = gate::seed_user(&db, db_tier).await;
            let (status, body) = track(user_id, jwt_tier, "paywall_view").await;
            gate::assert_locked(status, &body, "pro.analytics.read");
            assert_eq!(gate::count(&db, "pro_analytics_events", user_id).await, 0);
            gate::remove_user(&db, user_id).await;
        }

        for (db_tier, jwt_tier) in gate::ALLOWED {
            let user_id = gate::seed_user(&db, db_tier).await;
            let (status, body) = track(user_id, jwt_tier, "paywall_view").await;
            assert_eq!(status, 202, "{db_tier}: {body}");
            gate::remove_user(&db, user_id).await;
        }
    }

    #[tokio::test]
    async fn kpis_gate_allows_only_pro() {
        let Some(db) = gate::connect().await else {
            return;
        };

        for (db_tier, jwt_tier) in gate::DENIED {
            let user_id = gate::seed_user(&db, db_tier).await;
            let (status, body) = kpis(user_id, jwt_tier).await;
            gate::assert_locked(status, &body, "pro.analytics.read");
            gate::remove_user(&db, user_id).await;
        }

        for (db_tier, jwt_tier) in gate::ALLOWED {
            let user_id = gate::seed_user(&db, db_tier).await;
            let (status, body) = kpis(user_id, jwt_tier).await;
            assert_eq!(status, 200, "{db_tier}: {body}");
            gate::remove_user(&db, user_id).await;
        }
    }

    #[tokio::test]
    async fn track_event_validates_before_authorizing() {
        let (status, _) = track(Uuid::new_v4(), "free", "not_an_event").await;
        assert_eq!(status, 400);
    }
}
