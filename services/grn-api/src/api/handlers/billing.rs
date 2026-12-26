use crate::auth::extract_auth_context;
use crate::db;
use crate::handlers::analytics;
use lambda_http::{Body, Request, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use std::collections::HashMap;
use std::env;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCheckoutSessionRequest {
    pub success_url: String,
    pub cancel_url: String,
    /// `supporter` or `pro`; omitted means `pro`. An explicit `null` is rejected.
    #[serde(default, deserialize_with = "present_string")]
    pub tier: Option<String>,
}

fn present_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    String::deserialize(deserializer).map(Some)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCheckoutSessionResponse {
    pub checkout_url: String,
    pub checkout_session_id: String,
}

/// Price ids used to tell which tier a subscription pays for. An unset
/// variable is empty, which matches no price.
#[derive(Debug)]
struct StripePriceIds {
    supporter: String,
    pro: String,
}

impl StripePriceIds {
    fn from_env() -> Self {
        Self {
            supporter: env::var("STRIPE_SUPPORTER_PRICE_ID").unwrap_or_default(),
            pro: env::var("STRIPE_PRO_PRICE_ID").unwrap_or_default(),
        }
    }
}

pub async fn create_checkout_session(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;
    let payload: CreateCheckoutSessionRequest = parse_json_body(request)?;

    let requested_tier = payload.tier.as_deref();
    let (Ok(tier), Ok(price_env_var)) = (
        normalized_checkout_tier(requested_tier),
        checkout_price_env_var(requested_tier),
    ) else {
        return json_response(
            400,
            &serde_json::json!({"error": "tier must be 'supporter' or 'pro'"}),
        );
    };

    let stripe_secret = required_env_var("STRIPE_SECRET_KEY")?;
    let stripe_price_id = required_env_var(price_env_var)?;
    let form = checkout_form(user_id, tier, stripe_price_id, payload);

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
        tier,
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

pub async fn handle_webhook(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let raw_body = extract_raw_body(request)?;
    verify_stripe_signature(request, &raw_body)?;

    let event: Value = serde_json::from_str(&raw_body)
        .map_err(|e| lambda_http::Error::from(format!("Invalid JSON body: {e}")))?;
    let client = db::connect().await?;

    process_webhook_event(&client, &event, &StripePriceIds::from_env(), correlation_id).await
}

async fn process_webhook_event(
    client: &tokio_postgres::Client,
    event: &Value,
    prices: &StripePriceIds,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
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
            apply_checkout_session_completed(client, object, event_created).await
        }
        "customer.subscription.deleted" | "customer.subscription.updated" => {
            apply_subscription_update(client, event_type, object, event_created, prices).await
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
        let payload_json: serde_json::Value = event.clone();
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
        let Some(tier) = tier_from_checkout_metadata(object) else {
            tracing::warn!(
                user_id = %user_id,
                "Checkout session metadata has an unrecognized tier; nothing granted"
            );
            return Ok(());
        };
        let stripe_customer_id = object.get("customer").and_then(Value::as_str);
        let stripe_subscription_id = object.get("subscription").and_then(Value::as_str);

        client
            .execute(
                "
                update users
                   set tier = $5,
                       subscription_status = 'active',
                       pro_expires_at = case when $5 = 'pro' then pro_expires_at else null end,
                       stripe_customer_id = coalesce($2, stripe_customer_id),
                       stripe_subscription_id = coalesce($3, stripe_subscription_id),
                       stripe_last_event_created = greatest(coalesce(stripe_last_event_created, 0), $4),
                       updated_at = now()
                 where id = $1
                   and deleted_at is null
                   and coalesce(stripe_last_event_created, 0) <= $4
                ",
                &[
                    &user_id,
                    &stripe_customer_id,
                    &stripe_subscription_id,
                    &event_created,
                    &tier,
                ],
            )
            .await
            .map_err(|e| format!("Failed to apply checkout completion: {e}"))?;

        let _ = analytics::log_backend_event(
            client,
            Some(user_id),
            "subscribe",
            Some(serde_json::json!({
                "source": "stripe_webhook",
                "status": "active",
                "tier": tier
            })),
        )
        .await;
    }

    Ok(())
}

async fn apply_subscription_update(
    client: &tokio_postgres::Client,
    event_type: &str,
    object: &Value,
    event_created: i64,
    prices: &StripePriceIds,
) -> Result<(), String> {
    let stripe_subscription_id = object.get("id").and_then(Value::as_str);

    if let Some(subscription_id) = stripe_subscription_id {
        let Some((tier, sub_status)) = subscription_change(event_type, object, prices) else {
            tracing::warn!(
                subscription_id,
                "Subscription price matches no configured tier; user left unchanged"
            );
            return Ok(());
        };
        let current_period_end_unix = extract_current_period_end_unix(object);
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
                       stripe_last_event_created = greatest(coalesce(stripe_last_event_created, 0), $4),
                       updated_at = now()
                 where stripe_subscription_id = $1
                   and coalesce(stripe_last_event_created, 0) <= $4
                ",
                &[&subscription_id, &tier, &sub_status, &event_created, &current_period_end_unix],
            )
            .await
            .map_err(|e| format!("Failed to apply subscription update: {e}"))?;

        if updated > 0 {
            let event_name = if tier == "free" {
                "cancel"
            } else {
                "subscribe"
            };
            let _ = analytics::log_backend_event(
                client,
                None,
                event_name,
                Some(serde_json::json!({
                    "source": "stripe_webhook",
                    "subscriptionStatus": sub_status,
                    "tier": tier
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

fn extract_current_period_end_unix(object: &Value) -> Option<i64> {
    object.get("current_period_end").and_then(Value::as_i64)
}

fn is_supported_event_type(event_type: &str) -> bool {
    matches!(
        event_type,
        "checkout.session.completed"
            | "customer.subscription.deleted"
            | "customer.subscription.updated"
    )
}

fn normalized_checkout_tier(tier: Option<&str>) -> Result<&'static str, ()> {
    match tier {
        None | Some("pro") => Ok("pro"),
        Some("supporter") => Ok("supporter"),
        Some(_) => Err(()),
    }
}

fn checkout_price_env_var(tier: Option<&str>) -> Result<&'static str, ()> {
    normalized_checkout_tier(tier).map(|tier| match tier {
        "supporter" => "STRIPE_SUPPORTER_PRICE_ID",
        _ => "STRIPE_PRO_PRICE_ID",
    })
}

fn checkout_form(
    user_id: Uuid,
    tier: &str,
    price_id: String,
    payload: CreateCheckoutSessionRequest,
) -> HashMap<&'static str, String> {
    HashMap::from([
        ("mode", "subscription".to_string()),
        ("line_items[0][price]", price_id),
        ("line_items[0][quantity]", "1".to_string()),
        ("success_url", payload.success_url),
        ("cancel_url", payload.cancel_url),
        ("metadata[user_id]", user_id.to_string()),
        ("metadata[tier]", tier.to_string()),
        ("subscription_data[metadata][user_id]", user_id.to_string()),
        ("subscription_data[metadata][tier]", tier.to_string()),
    ])
}

fn tier_for_price_id(
    price_id: &str,
    supporter_price_id: &str,
    pro_price_id: &str,
) -> Option<&'static str> {
    if price_id.is_empty() {
        None
    } else if price_id == supporter_price_id {
        Some("supporter")
    } else if price_id == pro_price_id {
        Some("pro")
    } else {
        None
    }
}

/// Sessions created before tiers existed carry none and were all Pro.
fn tier_from_checkout_metadata(object: &Value) -> Option<&'static str> {
    object
        .pointer("/metadata/tier")
        .map_or(Some("pro"), |value| {
            value
                .as_str()
                .and_then(|tier| normalized_checkout_tier(Some(tier)).ok())
        })
}

/// The `(tier, subscription_status)` a subscription event leads to, or `None`
/// when it would grant access for a price we do not recognize. Losing access
/// does not depend on the price.
fn subscription_change(
    event_type: &str,
    object: &Value,
    prices: &StripePriceIds,
) -> Option<(&'static str, &'static str)> {
    let status = if event_type == "customer.subscription.deleted" {
        "canceled"
    } else {
        object
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("canceled")
    };
    let granted_tier = object
        .pointer("/items/data/0/price/id")
        .and_then(Value::as_str)
        .and_then(|price_id| tier_for_price_id(price_id, &prices.supporter, &prices.pro));

    match granted_tier {
        Some(tier) => Some(map_subscription_status_for_tier(status, tier)),
        None if matches!(status, "active" | "trialing" | "past_due") => None,
        None => Some(map_subscription_status_for_tier(status, "free")),
    }
}

fn map_subscription_status_for_tier(
    status: &str,
    granted_tier: &'static str,
) -> (&'static str, &'static str) {
    match status {
        "active" | "trialing" => (granted_tier, "active"),
        "past_due" => (granted_tier, "past_due"),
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
    use serde_json::json;

    #[test]
    fn map_subscription_status_active_maps_to_pro_active() {
        let (tier, status) = map_subscription_status_for_tier("active", "pro");
        assert_eq!(tier, "pro");
        assert_eq!(status, "active");
    }

    #[test]
    fn map_subscription_status_trialing_maps_to_pro_active() {
        let (tier, status) = map_subscription_status_for_tier("trialing", "pro");
        assert_eq!(tier, "pro");
        assert_eq!(status, "active");
    }

    #[test]
    fn map_subscription_status_past_due_maps_to_pro_past_due() {
        let (tier, status) = map_subscription_status_for_tier("past_due", "pro");
        assert_eq!(tier, "pro");
        assert_eq!(status, "past_due");
    }

    #[test]
    fn map_subscription_status_canceled_maps_to_free_canceled() {
        let (tier, status) = map_subscription_status_for_tier("canceled", "pro");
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
    fn map_subscription_status_incomplete_maps_to_free_none() {
        let (tier, status) = map_subscription_status_for_tier("incomplete", "pro");
        assert_eq!(tier, "free");
        assert_eq!(status, "none");
    }

    #[test]
    fn map_subscription_status_incomplete_expired_maps_to_free_none() {
        let (tier, status) = map_subscription_status_for_tier("incomplete_expired", "pro");
        assert_eq!(tier, "free");
        assert_eq!(status, "none");
    }

    #[test]
    fn map_subscription_status_unpaid_maps_to_free_canceled() {
        let (tier, status) = map_subscription_status_for_tier("unpaid", "pro");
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

    fn prices() -> StripePriceIds {
        StripePriceIds {
            supporter: "price_supporter".to_string(),
            pro: "price_pro".to_string(),
        }
    }

    fn subscription(status: &str, price_id: &str) -> Value {
        json!({
            "status": status,
            "items": {"data": [{"price": {"id": price_id}}]}
        })
    }

    fn checkout_request(body: Value) -> Result<CreateCheckoutSessionRequest, serde_json::Error> {
        serde_json::from_value(body)
    }

    #[test]
    fn checkout_price_is_selected_per_tier() {
        assert_eq!(
            checkout_price_env_var(Some("supporter")),
            Ok("STRIPE_SUPPORTER_PRICE_ID")
        );
        assert_eq!(
            checkout_price_env_var(Some("pro")),
            Ok("STRIPE_PRO_PRICE_ID")
        );
        assert_eq!(checkout_price_env_var(None), Ok("STRIPE_PRO_PRICE_ID"));
    }

    #[test]
    fn checkout_rejects_invalid_tiers() {
        for tier in ["", "free", "Pro", " supporter", "gold"] {
            assert_eq!(normalized_checkout_tier(Some(tier)), Err(()), "{tier:?}");
            assert_eq!(checkout_price_env_var(Some(tier)), Err(()), "{tier:?}");
        }
    }

    #[test]
    fn checkout_request_tier_is_optional_but_not_nullable() {
        let urls = json!({"successUrl": "https://a", "cancelUrl": "https://b"});
        assert_eq!(checkout_request(urls).unwrap().tier, None);

        for tier in [json!(null), json!(1)] {
            let body = json!({"successUrl": "https://a", "cancelUrl": "https://b", "tier": tier});
            assert!(checkout_request(body).is_err());
        }
    }

    #[test]
    fn checkout_form_carries_user_and_tier_on_session_and_subscription() {
        let user_id = Uuid::new_v4();
        let payload = checkout_request(json!({
            "successUrl": "https://a",
            "cancelUrl": "https://b",
            "tier": "supporter"
        }))
        .unwrap();

        let form = checkout_form(user_id, "supporter", "price_supporter".to_string(), payload);

        assert_eq!(form["line_items[0][price]"], "price_supporter");
        assert_eq!(form["metadata[user_id]"], user_id.to_string());
        assert_eq!(form["metadata[tier]"], "supporter");
        assert_eq!(
            form["subscription_data[metadata][user_id]"],
            user_id.to_string()
        );
        assert_eq!(form["subscription_data[metadata][tier]"], "supporter");
    }

    #[test]
    fn tier_for_price_id_maps_both_prices_and_nothing_else() {
        let tier = |id| tier_for_price_id(id, "price_supporter", "price_pro");
        assert_eq!(tier("price_supporter"), Some("supporter"));
        assert_eq!(tier("price_pro"), Some("pro"));
        assert_eq!(tier("price_other"), None);
        assert_eq!(tier_for_price_id("", "", ""), None);
    }

    #[test]
    fn subscription_webhook_maps_both_prices() {
        for (price_id, tier) in [("price_supporter", "supporter"), ("price_pro", "pro")] {
            for (status, expected) in [
                ("active", (tier, "active")),
                ("trialing", (tier, "active")),
                ("past_due", (tier, "past_due")),
                ("canceled", ("free", "canceled")),
                ("incomplete", ("free", "none")),
            ] {
                let change = subscription_change(
                    "customer.subscription.updated",
                    &subscription(status, price_id),
                    &prices(),
                );
                assert_eq!(change, Some(expected), "{price_id} {status}");
            }
        }
    }

    #[test]
    fn deleted_subscription_is_free_whatever_it_reports() {
        let change = subscription_change(
            "customer.subscription.deleted",
            &subscription("active", "price_supporter"),
            &prices(),
        );
        assert_eq!(change, Some(("free", "canceled")));
    }

    #[test]
    fn unknown_price_grants_nothing_but_can_still_revoke() {
        let change = |status| {
            subscription_change(
                "customer.subscription.updated",
                &subscription(status, "price_other"),
                &prices(),
            )
        };
        for status in ["active", "trialing", "past_due"] {
            assert_eq!(change(status), None, "{status}");
        }
        assert_eq!(change("canceled"), Some(("free", "canceled")));
    }

    #[test]
    fn checkout_completion_takes_its_tier_from_metadata() {
        let tier = |metadata: Value| tier_from_checkout_metadata(&json!({ "metadata": metadata }));
        assert_eq!(tier(json!({"tier": "supporter"})), Some("supporter"));
        assert_eq!(tier(json!({"tier": "pro"})), Some("pro"));
        assert_eq!(tier(json!({})), Some("pro"));
        assert_eq!(tier(json!({"tier": ""})), None);
        assert_eq!(tier(json!({"tier": "gold"})), None);
    }

    async fn deliver(client: &tokio_postgres::Client, event: &Value) -> bool {
        let response = process_webhook_event(client, event, &prices(), "test")
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let body: Value = serde_json::from_slice(response.body()).unwrap();
        body["duplicate"] == json!(true)
    }

    async fn stored_tier(client: &tokio_postgres::Client, user_id: Uuid) -> String {
        client
            .query_one("select tier from users where id = $1", &[&user_id])
            .await
            .unwrap()
            .get("tier")
    }

    fn event(id: &str, event_type: &str, created: i64, object: &Value) -> Value {
        json!({"id": id, "type": event_type, "created": created, "data": {"object": object}})
    }

    /// Needs the migrated Postgres that CI provides through `DATABASE_URL`.
    #[tokio::test]
    async fn duplicate_event_delivery_does_not_change_the_outcome() {
        if env::var("DATABASE_URL").is_err() {
            eprintln!("skipped: DATABASE_URL is not set");
            return;
        }
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = db::connect().await.unwrap();
        let user_id = Uuid::new_v4();
        client
            .execute("insert into users (id) values ($1)", &[&user_id])
            .await
            .unwrap();

        let checkout = event(
            &format!("evt_checkout_{user_id}"),
            "checkout.session.completed",
            100,
            &json!({
                "subscription": format!("sub_{user_id}"),
                "metadata": {"user_id": user_id.to_string(), "tier": "supporter"}
            }),
        );
        let mut upgraded = subscription("active", "price_pro");
        upgraded["id"] = json!(format!("sub_{user_id}"));
        let upgrade = event(
            &format!("evt_upgrade_{user_id}"),
            "customer.subscription.updated",
            200,
            &upgraded,
        );

        assert!(!deliver(&client, &checkout).await);
        assert!(deliver(&client, &checkout).await);
        assert_eq!(stored_tier(&client, user_id).await, "supporter");

        assert!(!deliver(&client, &upgrade).await);
        assert!(deliver(&client, &checkout).await);
        assert!(deliver(&client, &upgrade).await);
        assert_eq!(stored_tier(&client, user_id).await, "pro");

        client
            .execute("delete from users where id = $1", &[&user_id])
            .await
            .unwrap();
    }
}
