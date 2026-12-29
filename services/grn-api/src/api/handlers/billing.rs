use crate::auth::extract_auth_context;
use crate::db;
use crate::handlers::analytics;
use lambda_http::{Body, Request, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use std::collections::HashMap;
use std::env;
use std::time::Duration;
use uuid::Uuid;

const STRIPE_API_BASE_URL: &str = "https://api.stripe.com";

/// The API Lambda is stopped after five seconds, and API Gateway then answers
/// without CORS headers. Giving up on Stripe sooner leaves room for an error
/// the app can read.
const STRIPE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCheckoutSessionRequest {
    pub success_url: String,
    pub cancel_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCheckoutSessionResponse {
    pub checkout_url: String,
    pub checkout_session_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelSubscriptionResponse {
    pub status: &'static str,
    pub cancel_at_period_end: bool,
    pub current_period_end: Option<String>,
}

pub async fn create_checkout_session(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;
    let payload: CreateCheckoutSessionRequest = parse_json_body(request)?;

    let stripe_secret = required_env_var("STRIPE_SECRET_KEY")?;
    let stripe_price_id = required_env_var("STRIPE_PRO_PRICE_ID")?;

    let mut form = HashMap::new();
    form.insert("mode", "subscription".to_string());
    form.insert("line_items[0][price]", stripe_price_id);
    form.insert("line_items[0][quantity]", "1".to_string());
    form.insert("success_url", payload.success_url);
    form.insert("cancel_url", payload.cancel_url);
    form.insert("metadata[user_id]", user_id.to_string());
    form.insert("subscription_data[metadata][user_id]", user_id.to_string());

    let client = reqwest::Client::new();
    let stripe_resp = client
        .post("https://api.stripe.com/v1/checkout/sessions")
        .basic_auth(stripe_secret, Some(""))
        .form(&form)
        .send()
        .await
        .map_err(|e| lambda_http::Error::from(format!("Stripe request failed: {e}")))?;

    if !stripe_resp.status().is_success() {
        let status = stripe_resp.status();
        let body = stripe_resp.text().await.unwrap_or_default();
        return Err(lambda_http::Error::from(format!(
            "Stripe checkout creation failed ({status}): {body}"
        )));
    }

    let payload: Value = stripe_resp
        .json()
        .await
        .map_err(|e| lambda_http::Error::from(format!("Invalid Stripe response JSON: {e}")))?;

    let checkout_url = payload
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| lambda_http::Error::from("Stripe checkout URL missing"))?;
    let checkout_session_id = payload
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| lambda_http::Error::from("Stripe checkout id missing"))?;

    let _ = analytics::log_backend_event(
        &db::connect().await?,
        Some(user_id),
        "checkout_start",
        Some(serde_json::json!({ "checkoutSessionId": checkout_session_id })),
    )
    .await;

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        checkout_session_id = checkout_session_id,
        "Created Stripe checkout session"
    );

    json_response(
        200,
        &CreateCheckoutSessionResponse {
            checkout_url: checkout_url.to_string(),
            checkout_session_id: checkout_session_id.to_string(),
        },
    )
}

/// Stop the caller's subscription from renewing.
///
/// Tier and access are left alone: the grower keeps what they paid for, or the
/// rest of their trial, until Stripe ends the subscription and tells the
/// webhook. Repeating the call is safe and gives the same answer.
pub async fn cancel_subscription(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;

    schedule_cancellation(
        &db::connect().await?,
        &StripeApi::from_env(),
        user_id,
        correlation_id,
    )
    .await
}

async fn schedule_cancellation(
    client: &tokio_postgres::Client,
    stripe: &StripeApi,
    user_id: Uuid,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let Some(subscription_id) = find_cancellable_subscription(client, user_id).await? else {
        return json_response(
            409,
            &serde_json::json!({ "error": "no_active_subscription" }),
        );
    };

    // Asked every time, even when we already recorded a cancellation: if our
    // copy were stale, answering from it would tell a grower they are cancelled
    // while Stripe still means to charge them.
    let subscription = stripe
        .cancel_at_period_end(&subscription_id, correlation_id)
        .await?;
    let period_end = extract_current_period_end_unix(&subscription);
    record_cancellation(client, user_id, &subscription_id, period_end).await?;

    let current_period_end = period_end
        .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
        .map(|ends_at| ends_at.to_rfc3339());

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        subscription_id = subscription_id.as_str(),
        current_period_end = current_period_end.as_deref(),
        "Scheduled subscription cancellation at period end"
    );

    json_response(
        200,
        &CancelSubscriptionResponse {
            status: "cancel_scheduled",
            cancel_at_period_end: true,
            current_period_end,
        },
    )
}

/// How to reach Stripe. The base URL is a field so tests can answer locally.
struct StripeApi {
    base_url: String,
    secret_key: Option<String>,
}

impl StripeApi {
    fn from_env() -> Self {
        Self {
            base_url: STRIPE_API_BASE_URL.to_string(),
            secret_key: required_env_var("STRIPE_SECRET_KEY").ok(),
        }
    }

    /// Ask Stripe not to renew a subscription. This updates it; deleting it
    /// would end access on the spot.
    async fn cancel_at_period_end(
        &self,
        subscription_id: &str,
        correlation_id: &str,
    ) -> Result<Value, lambda_http::Error> {
        let secret_key = self
            .secret_key
            .as_deref()
            .ok_or_else(|| lambda_http::Error::from("STRIPE_SECRET_KEY is not configured"))?;

        let response = reqwest::Client::new()
            .post(format!(
                "{}/v1/subscriptions/{subscription_id}",
                self.base_url
            ))
            .timeout(STRIPE_TIMEOUT)
            .basic_auth(secret_key, Some(""))
            .form(&[("cancel_at_period_end", "true")])
            .send()
            .await
            .map_err(|e| {
                lambda_http::Error::from(format!("Stripe request failed: {}", e.without_url()))
            })?;

        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            tracing::error!(
                correlation_id = correlation_id,
                subscription_id = subscription_id,
                status = status.as_u16(),
                body = body.as_str(),
                "Stripe did not schedule the cancellation"
            );
            return Err(lambda_http::Error::from(format!(
                "Stripe subscription cancellation failed ({status})"
            )));
        }

        response
            .json()
            .await
            .map_err(|e| lambda_http::Error::from(format!("Invalid Stripe response JSON: {e}")))
    }
}

async fn find_cancellable_subscription(
    client: &tokio_postgres::Client,
    user_id: Uuid,
) -> Result<Option<String>, lambda_http::Error> {
    let row = client
        .query_opt(
            "
            select tier, stripe_subscription_id
              from users
             where id = $1
               and deleted_at is null
            ",
            &[&user_id],
        )
        .await
        .map_err(|e| db_error(&e))?;

    Ok(row.and_then(|row| {
        cancellable_subscription(row.get("tier"), row.get("stripe_subscription_id"))
    }))
}

/// A lapsed subscription leaves its id behind on the free tier, so having an id
/// is not enough to have something to cancel.
fn cancellable_subscription(tier: &str, subscription_id: Option<String>) -> Option<String> {
    subscription_id.filter(|_| tier != "free")
}

/// Remember the cancellation so `GET /me` can report it, unless the webhook
/// ended or replaced the subscription while Stripe was being asked.
async fn record_cancellation(
    client: &tokio_postgres::Client,
    user_id: Uuid,
    subscription_id: &str,
    period_end_unix: Option<i64>,
) -> Result<(), lambda_http::Error> {
    client
        .execute(
            "
            update users
               set subscription_cancel_at_period_end = true,
                   pro_expires_at = coalesce(to_timestamp($3::bigint), pro_expires_at),
                   updated_at = now()
             where id = $1
               and stripe_subscription_id = $2
               and tier <> 'free'
            ",
            &[&user_id, &subscription_id, &period_end_unix],
        )
        .await
        .map_err(|e| db_error(&e))?;

    Ok(())
}

pub async fn handle_webhook(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let raw_body = extract_raw_body(request)?;
    verify_stripe_signature(request, &raw_body)?;

    let event: Value = serde_json::from_str(&raw_body)
        .map_err(|e| lambda_http::Error::from(format!("Invalid JSON body: {e}")))?;
    let event_id = event
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| lambda_http::Error::from("Stripe event missing id"))?;
    let event_type = event
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let event_created = event
        .get("created")
        .and_then(Value::as_i64)
        .unwrap_or_default();

    let object = event
        .get("data")
        .and_then(|d| d.get("object"))
        .ok_or_else(|| lambda_http::Error::from("Stripe event missing data.object"))?;

    let client = db::connect().await?;

    let inserted = client
        .execute(
            "
            insert into stripe_webhook_events (id, event_type, created_unix)
            values ($1, $2, $3)
            on conflict (id) do nothing
            ",
            &[&event_id, &event_type, &event_created],
        )
        .await
        .map_err(|e| db_error(&e))?;

    if inserted == 0 {
        tracing::info!(
            correlation_id = correlation_id,
            event_id,
            event_type,
            "Duplicate Stripe webhook event ignored"
        );
        return json_response(
            200,
            &serde_json::json!({"received": true, "duplicate": true}),
        );
    }

    let result = match event_type {
        "checkout.session.completed" => {
            apply_checkout_session_completed(&client, object, event_created).await
        }
        "customer.subscription.deleted" | "customer.subscription.updated" => {
            apply_subscription_update(&client, object, event_created).await
        }
        _ => {
            tracing::info!(
                correlation_id = correlation_id,
                event_type,
                supported = is_supported_event_type(event_type),
                "Ignoring unsupported Stripe webhook event"
            );
            Ok(())
        }
    };

    if let Err(err) = result {
        let payload_json: serde_json::Value = serde_json::to_value(&event).unwrap_or_default();
        let _ = client
            .execute(
                "
                insert into stripe_webhook_failures (event_id, event_type, reason, payload)
                values ($1, $2, $3, $4)
                ",
                &[&event_id, &event_type, &err, &payload_json],
            )
            .await;

        return Err(lambda_http::Error::from(format!(
            "Stripe webhook processing failed: {err}"
        )));
    }

    json_response(200, &serde_json::json!({"received": true}))
}

async fn apply_checkout_session_completed(
    client: &tokio_postgres::Client,
    object: &Value,
    event_created: i64,
) -> Result<(), String> {
    if let Some(user_id) = extract_user_id_from_object(object) {
        let stripe_customer_id = object.get("customer").and_then(Value::as_str);
        let stripe_subscription_id = object.get("subscription").and_then(Value::as_str);

        client
            .execute(
                "
                update users
                   set tier = 'pro',
                       subscription_status = 'active',
                       stripe_customer_id = coalesce($2, stripe_customer_id),
                       stripe_subscription_id = coalesce($3, stripe_subscription_id),
                       subscription_cancel_at_period_end = false,
                       stripe_last_event_created = greatest(coalesce(stripe_last_event_created, 0), $4),
                       updated_at = now()
                 where id = $1
                   and deleted_at is null
                   and coalesce(stripe_last_event_created, 0) <= $4
                ",
                &[&user_id, &stripe_customer_id, &stripe_subscription_id, &event_created],
            )
            .await
            .map_err(|e| format!("Failed to apply checkout completion: {e}"))?;

        let _ = analytics::log_backend_event(
            client,
            Some(user_id),
            "subscribe",
            Some(serde_json::json!({
                "source": "stripe_webhook",
                "status": "active"
            })),
        )
        .await;
    }

    Ok(())
}

async fn apply_subscription_update(
    client: &tokio_postgres::Client,
    object: &Value,
    event_created: i64,
) -> Result<(), String> {
    let stripe_subscription_id = object.get("id").and_then(Value::as_str);
    let status = object
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("canceled");

    if let Some(subscription_id) = stripe_subscription_id {
        let (tier, sub_status) = map_subscription_status(status);
        let current_period_end_unix = extract_current_period_end_unix(object);
        // Stripe leaves this true on a subscription it has already ended, so it
        // only means "will cancel" while the plan is still running.
        let cancel_scheduled = tier == "pro"
            && object
                .get("cancel_at_period_end")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        let updated = client
            .execute(
                "
                update users
                   set tier = $2,
                       subscription_status = $3,
                       pro_expires_at = case
                           when $2 = 'pro' and $5::bigint is not null then to_timestamp($5::bigint)
                           when $2 = 'pro' then pro_expires_at
                           else null
                       end,
                       subscription_cancel_at_period_end = $6,
                       stripe_last_event_created = greatest(coalesce(stripe_last_event_created, 0), $4),
                       updated_at = now()
                 where stripe_subscription_id = $1
                   and coalesce(stripe_last_event_created, 0) <= $4
                ",
                &[
                    &subscription_id,
                    &tier,
                    &sub_status,
                    &event_created,
                    &current_period_end_unix,
                    &cancel_scheduled,
                ],
            )
            .await
            .map_err(|e| format!("Failed to apply subscription update: {e}"))?;

        // A scheduled cancellation is not a "subscribe"; its "cancel" is logged
        // when Stripe ends the subscription.
        if updated > 0 && !cancel_scheduled {
            let event_name = if tier == "pro" { "subscribe" } else { "cancel" };
            let _ = analytics::log_backend_event(
                client,
                None,
                event_name,
                Some(serde_json::json!({
                    "source": "stripe_webhook",
                    "subscriptionStatus": sub_status
                })),
            )
            .await;
        }
    }

    Ok(())
}

fn extract_user_id_from_object(object: &Value) -> Option<Uuid> {
    let from_metadata = object
        .get("metadata")
        .and_then(|m| m.get("user_id"))
        .and_then(Value::as_str);

    from_metadata.and_then(|s| Uuid::parse_str(s).ok())
}

/// When the current period ends, in Unix seconds.
///
/// Newer Stripe API versions report this on the subscription's items instead of
/// the subscription, and the account's version decides which one arrives. Pro is
/// a single item. `cancel_at` is the same date once a cancellation is scheduled.
fn extract_current_period_end_unix(object: &Value) -> Option<i64> {
    [
        "/current_period_end",
        "/items/data/0/current_period_end",
        "/cancel_at",
    ]
    .iter()
    .find_map(|path| object.pointer(path).and_then(Value::as_i64))
}

fn is_supported_event_type(event_type: &str) -> bool {
    matches!(
        event_type,
        "checkout.session.completed"
            | "customer.subscription.deleted"
            | "customer.subscription.updated"
    )
}

fn map_subscription_status(status: &str) -> (&'static str, &'static str) {
    match status {
        "active" => ("pro", "active"),
        "trialing" => ("pro", "trialing"),
        "past_due" => ("pro", "past_due"),
        "incomplete" | "incomplete_expired" => ("free", "none"),
        _ => ("free", "canceled"),
    }
}

fn extract_raw_body(request: &Request) -> Result<String, lambda_http::Error> {
    match request.body() {
        Body::Text(text) => Ok(text.clone()),
        Body::Binary(bytes) => String::from_utf8(bytes.clone())
            .map_err(|e| lambda_http::Error::from(format!("Invalid UTF-8 body: {e}"))),
        Body::Empty => Err(lambda_http::Error::from(
            "Request body is required".to_string(),
        )),
    }
}

fn verify_stripe_signature(request: &Request, body: &str) -> Result<(), lambda_http::Error> {
    let secret = required_env_var("STRIPE_WEBHOOK_SECRET")?;
    let signature_header = request
        .headers()
        .get("Stripe-Signature")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| lambda_http::Error::from("Missing Stripe-Signature header"))?;

    verify_signature_with_secret(&secret, signature_header, body)
}

fn required_env_var(name: &str) -> Result<String, lambda_http::Error> {
    match env::var(name) {
        Ok(value) if !value.trim().is_empty() => Ok(value),
        _ => Err(lambda_http::Error::from(format!(
            "{name} is not configured"
        ))),
    }
}

fn verify_signature_with_secret(
    secret: &str,
    signature_header: &str,
    body: &str,
) -> Result<(), lambda_http::Error> {
    type HmacSha256 = hmac::Hmac<Sha256>;
    use hmac::Mac;

    let mut timestamp: Option<String> = None;
    let mut candidate_signatures: Vec<String> = Vec::new();

    for piece in signature_header.split(',') {
        if let Some((k, v)) = piece.split_once('=') {
            match k.trim() {
                "t" => timestamp = Some(v.trim().to_string()),
                "v1" => candidate_signatures.push(v.trim().to_string()),
                _ => {}
            }
        }
    }

    let ts =
        timestamp.ok_or_else(|| lambda_http::Error::from("Stripe signature missing timestamp"))?;
    if candidate_signatures.is_empty() {
        return Err(lambda_http::Error::from(
            "Stripe signature missing v1 digest".to_string(),
        ));
    }

    let signed_payload = format!("{ts}.{body}");
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|_| lambda_http::Error::from("Invalid webhook secret"))?;
    mac.update(signed_payload.as_bytes());
    let expected = hex::encode(mac.finalize().into_bytes());

    if candidate_signatures.iter().any(|sig| sig == &expected) {
        Ok(())
    } else {
        Err(lambda_http::Error::from(
            "Invalid Stripe signature".to_string(),
        ))
    }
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

fn db_error(error: &tokio_postgres::Error) -> lambda_http::Error {
    lambda_http::Error::from(format!("Database query error: {error}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use lambda_http::{request::RequestContext, RequestExt};
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// 2030-03-17T17:46:40Z
    const PERIOD_END: i64 = 1_900_000_000;

    #[test]
    fn map_subscription_status_active_maps_to_pro_active() {
        let (tier, status) = map_subscription_status("active");
        assert_eq!(tier, "pro");
        assert_eq!(status, "active");
    }

    #[test]
    fn map_subscription_status_trialing_maps_to_pro_trialing() {
        let (tier, status) = map_subscription_status("trialing");
        assert_eq!(tier, "pro");
        assert_eq!(status, "trialing");
    }

    #[test]
    fn map_subscription_status_past_due_maps_to_pro_past_due() {
        let (tier, status) = map_subscription_status("past_due");
        assert_eq!(tier, "pro");
        assert_eq!(status, "past_due");
    }

    #[test]
    fn map_subscription_status_canceled_maps_to_free_canceled() {
        let (tier, status) = map_subscription_status("canceled");
        assert_eq!(tier, "free");
        assert_eq!(status, "canceled");
    }

    #[test]
    fn extract_user_id_from_object_uses_metadata_user_id() {
        let user_id = Uuid::new_v4();
        let payload = json!({
            "metadata": {
                "user_id": user_id.to_string()
            }
        });

        let parsed = extract_user_id_from_object(&payload);
        assert_eq!(parsed, Some(user_id));
    }

    #[test]
    fn extract_user_id_from_object_returns_none_for_missing_or_invalid_values() {
        let missing = json!({});
        let invalid = json!({"metadata": {"user_id": "not-a-uuid"}});

        assert_eq!(extract_user_id_from_object(&missing), None);
        assert_eq!(extract_user_id_from_object(&invalid), None);
    }

    #[test]
    fn extract_current_period_end_unix_reads_subscription_window() {
        let payload = json!({"current_period_end": 1_767_225_600});
        assert_eq!(
            extract_current_period_end_unix(&payload),
            Some(1_767_225_600)
        );
    }

    #[test]
    fn extract_current_period_end_unix_reads_newer_stripe_versions() {
        let on_the_item = json!({"items": {"data": [{"current_period_end": PERIOD_END}]}});
        let only_cancel_at = json!({"cancel_at": PERIOD_END});

        assert_eq!(
            extract_current_period_end_unix(&on_the_item),
            Some(PERIOD_END)
        );
        assert_eq!(
            extract_current_period_end_unix(&only_cancel_at),
            Some(PERIOD_END)
        );
        assert_eq!(extract_current_period_end_unix(&json!({})), None);
    }

    #[test]
    fn map_subscription_status_incomplete_maps_to_free_none() {
        let (tier, status) = map_subscription_status("incomplete");
        assert_eq!(tier, "free");
        assert_eq!(status, "none");
    }

    #[test]
    fn map_subscription_status_incomplete_expired_maps_to_free_none() {
        let (tier, status) = map_subscription_status("incomplete_expired");
        assert_eq!(tier, "free");
        assert_eq!(status, "none");
    }

    #[test]
    fn map_subscription_status_unpaid_maps_to_free_canceled() {
        let (tier, status) = map_subscription_status("unpaid");
        assert_eq!(tier, "free");
        assert_eq!(status, "canceled");
    }

    #[test]
    fn verify_signature_accepts_valid_hmac() {
        use hmac::Mac;
        type HmacSha256 = hmac::Hmac<Sha256>;

        let secret = "whsec_test";
        let body = "{\"id\":\"evt_1\"}";
        let timestamp = "1700000000";
        let signed_payload = format!("{timestamp}.{body}");

        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(signed_payload.as_bytes());
        let digest = hex::encode(mac.finalize().into_bytes());
        let header = format!("t={timestamp},v1={digest}");

        assert!(verify_signature_with_secret(secret, &header, body).is_ok());
    }

    #[test]
    fn verify_signature_rejects_invalid_hmac() {
        let secret = "whsec_test";
        let body = "{\"id\":\"evt_1\"}";
        let err =
            verify_signature_with_secret(secret, "t=1700000000,v1=deadbeef", body).unwrap_err();
        assert!(err.to_string().contains("Invalid Stripe signature"));
    }

    #[test]
    fn verify_signature_rejects_missing_timestamp() {
        let secret = "whsec_test";
        let body = "{\"id\":\"evt_1\"}";
        let err = verify_signature_with_secret(secret, "v1=abc123", body).unwrap_err();
        assert!(err.to_string().contains("missing timestamp"));
    }

    #[test]
    fn verify_signature_rejects_missing_v1_digest() {
        let secret = "whsec_test";
        let body = "{\"id\":\"evt_1\"}";
        let err = verify_signature_with_secret(secret, "t=1700000000", body).unwrap_err();
        assert!(err.to_string().contains("missing v1 digest"));
    }

    #[test]
    fn supported_event_type_list_is_strict() {
        assert!(is_supported_event_type("checkout.session.completed"));
        assert!(is_supported_event_type("customer.subscription.updated"));
        assert!(is_supported_event_type("customer.subscription.deleted"));
        assert!(!is_supported_event_type("invoice.payment_failed"));
    }

    #[test]
    fn required_env_var_rejects_blank_values() {
        let err = required_config_value("STRIPE_SECRET_KEY", Ok("   ".to_string())).unwrap_err();
        assert!(err
            .to_string()
            .contains("STRIPE_SECRET_KEY is not configured"));
    }

    #[test]
    fn required_env_var_accepts_non_blank_values() {
        let value =
            required_config_value("STRIPE_SECRET_KEY", Ok("sk_test_123".to_string())).unwrap();
        assert_eq!(value, "sk_test_123");
    }

    fn required_config_value(
        name: &str,
        value: Result<String, env::VarError>,
    ) -> Result<String, lambda_http::Error> {
        match value {
            Ok(value) if !value.trim().is_empty() => Ok(value),
            _ => Err(lambda_http::Error::from(format!(
                "{name} is not configured"
            ))),
        }
    }

    #[test]
    fn only_a_paid_plan_with_a_subscription_can_be_cancelled() {
        let id = || Some("sub_1".to_string());

        assert_eq!(cancellable_subscription("pro", id()), id());
        assert_eq!(cancellable_subscription("supporter", id()), id());
        assert_eq!(cancellable_subscription("free", id()), None);
        assert_eq!(cancellable_subscription("pro", None), None);
    }

    #[tokio::test]
    async fn the_cancel_route_needs_a_signed_in_caller() {
        let request = lambda_http::http::Request::builder()
            .method("POST")
            .uri("/api/billing/cancel-subscription")
            .body(Body::Empty)
            .unwrap()
            .with_request_context(RequestContext::ApiGatewayV1(
                aws_lambda_events::apigw::ApiGatewayProxyRequestContext::default(),
            ));

        let response = crate::router::route_request(&request).await.unwrap();

        assert_eq!(response.status(), 401);
    }

    #[tokio::test]
    async fn stripe_is_asked_to_stop_renewing_rather_than_to_delete() {
        let (stripe, requests) = fake_stripe("200 OK", &json!({"cancel_at": PERIOD_END}));

        let subscription = stripe.cancel_at_period_end("sub_1", "test").await.unwrap();

        assert_eq!(subscription["cancel_at"], PERIOD_END);
        let request = requests.try_recv().unwrap();
        assert!(request.starts_with("POST /v1/subscriptions/sub_1 HTTP/1.1\r\n"));
        assert!(request.ends_with("\r\n\r\ncancel_at_period_end=true"));
    }

    #[tokio::test]
    async fn stripe_errors_do_not_pass_stripe_details_to_the_caller() {
        let refusal = json!({"error": {"message": "No such subscription: 'sub_1'"}});
        let (stripe, _requests) = fake_stripe("404 Not Found", &refusal);

        let err = stripe
            .cancel_at_period_end("sub_1", "test")
            .await
            .unwrap_err();

        assert_eq!(
            err.to_string(),
            "Stripe subscription cancellation failed (404 Not Found)"
        );
    }

    #[tokio::test]
    async fn stripe_is_not_called_without_a_key() {
        let (mut stripe, requests) = fake_stripe("200 OK", &json!({}));
        stripe.secret_key = None;

        let err = stripe
            .cancel_at_period_end("sub_1", "test")
            .await
            .unwrap_err();

        assert!(err.to_string().contains("is not configured"));
        assert!(requests.try_recv().is_err());
    }

    #[tokio::test]
    async fn cancelling_a_pro_trial_leaves_it_running_until_it_ends() {
        let Some(client) = database().await else {
            return;
        };
        let (user_id, subscription_id) = insert_subscriber(&client, "pro", "trialing").await;
        let (stripe, requests) = fake_stripe("200 OK", &cancelled_subscription("trialing"));

        let response = schedule_cancellation(&client, &stripe, user_id, "test")
            .await
            .unwrap();

        assert_eq!(response.status(), 200);
        assert_eq!(
            body_json(&response),
            json!({
                "status": "cancel_scheduled",
                "cancelAtPeriodEnd": true,
                "currentPeriodEnd": "2030-03-17T17:46:40+00:00"
            })
        );
        assert_eq!(
            stored_plan(&client, user_id).await,
            plan("pro", "trialing", true, Some(PERIOD_END))
        );
        assert!(requests
            .try_recv()
            .unwrap()
            .starts_with(&format!("POST /v1/subscriptions/{subscription_id} ")));
    }

    #[tokio::test]
    async fn cancelling_again_returns_the_same_result() {
        let Some(client) = database().await else {
            return;
        };
        let (user_id, _) = insert_subscriber(&client, "pro", "active").await;
        let (stripe, _requests) = fake_stripe("200 OK", &cancelled_subscription("active"));

        let first = schedule_cancellation(&client, &stripe, user_id, "test")
            .await
            .unwrap();
        let plan_after_first = stored_plan(&client, user_id).await;
        let second = schedule_cancellation(&client, &stripe, user_id, "test")
            .await
            .unwrap();

        assert_eq!(first.status(), 200);
        assert_eq!(second.status(), 200);
        assert_eq!(body_json(&first), body_json(&second));
        assert_eq!(stored_plan(&client, user_id).await, plan_after_first);
    }

    #[tokio::test]
    async fn cancelling_without_a_paid_subscription_is_a_409_and_never_reaches_stripe() {
        let Some(client) = database().await else {
            return;
        };
        let (lapsed, _) = insert_subscriber(&client, "free", "canceled").await;
        let (unbilled, _) = insert_subscriber(&client, "pro", "active").await;
        client
            .execute(
                "update users set stripe_subscription_id = null where id = $1",
                &[&unbilled],
            )
            .await
            .unwrap();
        let (stripe, requests) = fake_stripe("200 OK", &cancelled_subscription("active"));

        for user_id in [lapsed, unbilled, Uuid::new_v4()] {
            let response = schedule_cancellation(&client, &stripe, user_id, "test")
                .await
                .unwrap();
            assert_eq!(response.status(), 409);
            assert_eq!(
                body_json(&response),
                json!({"error": "no_active_subscription"})
            );
        }
        assert!(requests.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_cancellation_stripe_did_not_accept_is_not_recorded() {
        let Some(client) = database().await else {
            return;
        };
        let (user_id, _) = insert_subscriber(&client, "pro", "active").await;
        let before = stored_plan(&client, user_id).await;
        let (stripe, _requests) = fake_stripe("500 Internal Server Error", &json!({}));

        let result = schedule_cancellation(&client, &stripe, user_id, "test").await;

        assert!(result.is_err());
        assert_eq!(stored_plan(&client, user_id).await, before);
    }

    #[tokio::test]
    async fn webhook_keeps_a_cancelled_trial_on_pro_until_stripe_ends_it() {
        let Some(client) = database().await else {
            return;
        };
        let (user_id, subscription_id) = insert_subscriber(&client, "pro", "trialing").await;
        let mut subscription = cancelled_subscription("trialing");
        subscription["id"] = json!(subscription_id);

        apply_subscription_update(&client, &subscription, 1)
            .await
            .unwrap();
        assert_eq!(
            stored_plan(&client, user_id).await,
            plan("pro", "trialing", true, Some(PERIOD_END))
        );

        subscription["status"] = json!("canceled");
        apply_subscription_update(&client, &subscription, 2)
            .await
            .unwrap();
        assert_eq!(
            stored_plan(&client, user_id).await,
            plan("free", "canceled", false, None)
        );
    }

    #[tokio::test]
    async fn webhook_clears_a_cancellation_that_was_reversed_or_replaced() {
        let Some(client) = database().await else {
            return;
        };
        let (user_id, subscription_id) = insert_subscriber(&client, "pro", "active").await;
        let mut subscription = cancelled_subscription("active");
        subscription["id"] = json!(subscription_id);

        apply_subscription_update(&client, &subscription, 1)
            .await
            .unwrap();
        subscription["cancel_at_period_end"] = json!(false);
        apply_subscription_update(&client, &subscription, 2)
            .await
            .unwrap();
        assert_eq!(
            stored_plan(&client, user_id).await,
            plan("pro", "active", false, Some(PERIOD_END))
        );

        subscription["cancel_at_period_end"] = json!(true);
        apply_subscription_update(&client, &subscription, 3)
            .await
            .unwrap();
        let checkout = json!({
            "subscription": format!("{subscription_id}_next"),
            "metadata": {"user_id": user_id}
        });
        apply_checkout_session_completed(&client, &checkout, 4)
            .await
            .unwrap();
        assert_eq!(
            stored_plan(&client, user_id).await,
            plan("pro", "active", false, Some(PERIOD_END))
        );
    }

    /// The migrated Postgres CI provides, in a transaction that is never
    /// committed. Without `DATABASE_URL` there is nothing to test against, so
    /// callers return early.
    async fn database() -> Option<tokio_postgres::Client> {
        let url = env::var("DATABASE_URL").ok()?;
        let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(connection);
        client.batch_execute("begin").await.unwrap();
        Some(client)
    }

    async fn insert_subscriber(
        client: &tokio_postgres::Client,
        tier: &str,
        status: &str,
    ) -> (Uuid, String) {
        let user_id = Uuid::new_v4();
        let subscription_id = format!("sub_{}", user_id.simple());
        client
            .execute(
                "insert into users (id, tier, subscription_status, stripe_subscription_id)
                 values ($1, $2, $3, $4)",
                &[&user_id, &tier, &status, &subscription_id],
            )
            .await
            .unwrap();
        (user_id, subscription_id)
    }

    type Plan = (String, String, bool, Option<i64>);

    fn plan(tier: &str, status: &str, cancelled: bool, ends_at: Option<i64>) -> Plan {
        (tier.to_string(), status.to_string(), cancelled, ends_at)
    }

    async fn stored_plan(client: &tokio_postgres::Client, user_id: Uuid) -> Plan {
        let row = client
            .query_one(
                "select tier, subscription_status, subscription_cancel_at_period_end,
                        extract(epoch from pro_expires_at)::bigint
                   from users
                  where id = $1",
                &[&user_id],
            )
            .await
            .unwrap();
        (row.get(0), row.get(1), row.get(2), row.get(3))
    }

    /// A subscription as Stripe reports it once a cancellation is scheduled.
    fn cancelled_subscription(status: &str) -> Value {
        json!({
            "status": status,
            "cancel_at_period_end": true,
            "cancel_at": PERIOD_END,
            "items": {"data": [{"current_period_end": PERIOD_END}]}
        })
    }

    /// Stands in for Stripe on localhost: gives every call the same answer and
    /// passes on what it was asked.
    fn fake_stripe(status: &str, reply: &Value) -> (StripeApi, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let body = reply.to_string();
        let response = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        let (asked, requests) = mpsc::channel();

        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut request = String::new();
                let mut chunk = [0; 1024];
                while !request.ends_with("cancel_at_period_end=true") {
                    let read = stream.read(&mut chunk).unwrap();
                    if read == 0 {
                        break;
                    }
                    request.push_str(std::str::from_utf8(&chunk[..read]).unwrap());
                }
                let _ = asked.send(request);
                stream.write_all(response.as_bytes()).unwrap();
            }
        });

        let stripe = StripeApi {
            base_url,
            secret_key: Some("sk_test_123".to_string()),
        };
        (stripe, requests)
    }

    fn body_json(response: &Response<Body>) -> Value {
        serde_json::from_slice(response.body().as_ref()).unwrap()
    }
}
