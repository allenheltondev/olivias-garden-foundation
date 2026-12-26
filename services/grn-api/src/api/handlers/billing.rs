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

const FREE_TIER: &str = "free";
const SUPPORTER_TIER: &str = "supporter";
const PRO_TIER: &str = "pro";
const INVALID_TIER_MESSAGE: &str = "tier must be one of: supporter, pro";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCheckoutSessionRequest {
    pub success_url: String,
    pub cancel_url: String,
    /// Omitted means Pro. An explicit `null` is rejected like any other
    /// non-tier value.
    #[serde(default, deserialize_with = "deserialize_present_string")]
    pub tier: Option<String>,
}

fn deserialize_present_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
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
        return json_response(400, &serde_json::json!({"error": INVALID_TIER_MESSAGE}));
    };

    let stripe_secret = required_env_var("STRIPE_SECRET_KEY")?;
    let stripe_price_id = required_env_var(price_env_var)?;

    let form = checkout_form(
        stripe_price_id,
        payload.success_url,
        payload.cancel_url,
        user_id,
        tier,
    );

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
        tier = tier,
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

fn normalized_checkout_tier(tier: Option<&str>) -> Result<&'static str, ()> {
    match tier {
        None | Some(PRO_TIER) => Ok(PRO_TIER),
        Some(SUPPORTER_TIER) => Ok(SUPPORTER_TIER),
        Some(_) => Err(()),
    }
}

fn checkout_price_env_var(tier: Option<&str>) -> Result<&'static str, ()> {
    normalized_checkout_tier(tier).map(|tier| {
        if tier == SUPPORTER_TIER {
            "STRIPE_SUPPORTER_PRICE_ID"
        } else {
            "STRIPE_PRO_PRICE_ID"
        }
    })
}

fn checkout_form(
    price_id: String,
    success_url: String,
    cancel_url: String,
    user_id: Uuid,
    tier: &str,
) -> HashMap<&'static str, String> {
    HashMap::from([
        ("mode", "subscription".to_string()),
        ("line_items[0][price]", price_id),
        ("line_items[0][quantity]", "1".to_string()),
        ("success_url", success_url),
        ("cancel_url", cancel_url),
        ("metadata[user_id]", user_id.to_string()),
        ("metadata[tier]", tier.to_string()),
        ("subscription_data[metadata][user_id]", user_id.to_string()),
        ("subscription_data[metadata][tier]", tier.to_string()),
    ])
}

/// The configured Stripe price ids the webhook recognizes. An unset one is
/// empty and matches nothing.
#[derive(Debug)]
struct PriceIds {
    supporter: String,
    pro: String,
}

impl PriceIds {
    fn from_env() -> Self {
        Self {
            supporter: env::var("STRIPE_SUPPORTER_PRICE_ID").unwrap_or_default(),
            pro: env::var("STRIPE_PRO_PRICE_ID").unwrap_or_default(),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum WebhookOutcome {
    Processed,
    Duplicate,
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

    match process_webhook_event(&client, &event, &PriceIds::from_env(), correlation_id).await? {
        WebhookOutcome::Processed => json_response(200, &serde_json::json!({"received": true})),
        WebhookOutcome::Duplicate => json_response(
            200,
            &serde_json::json!({"received": true, "duplicate": true}),
        ),
    }
}

async fn process_webhook_event(
    client: &tokio_postgres::Client,
    event: &Value,
    prices: &PriceIds,
    correlation_id: &str,
) -> Result<WebhookOutcome, lambda_http::Error> {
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
        return Ok(WebhookOutcome::Duplicate);
    }

    let result = match event_type {
        "checkout.session.completed" => {
            apply_checkout_session_completed(client, object, event_created).await
        }
        "customer.subscription.deleted" | "customer.subscription.updated" => {
            apply_subscription_update(client, event_type, object, prices, event_created).await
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
        let _ = client
            .execute(
                "
                insert into stripe_webhook_failures (event_id, event_type, reason, payload)
                values ($1, $2, $3, $4)
                ",
                &[&event_id, &event_type, &err, &event],
            )
            .await;

        return Err(lambda_http::Error::from(format!(
            "Stripe webhook processing failed: {err}"
        )));
    }

    Ok(WebhookOutcome::Processed)
}

async fn apply_checkout_session_completed(
    client: &tokio_postgres::Client,
    object: &Value,
    event_created: i64,
) -> Result<(), String> {
    if let Some(user_id) = extract_user_id_from_object(object) {
        let Ok(tier) = checkout_session_tier(object) else {
            tracing::warn!(
                user_id = %user_id,
                "Checkout session metadata has an unknown tier; granting nothing"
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
                &[&user_id, &stripe_customer_id, &stripe_subscription_id, &event_created, &tier],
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
    prices: &PriceIds,
    event_created: i64,
) -> Result<(), String> {
    let stripe_subscription_id = object.get("id").and_then(Value::as_str);

    if let Some(subscription_id) = stripe_subscription_id {
        let Some((tier, sub_status)) = subscription_change(event_type, object, prices) else {
            tracing::warn!(
                stripe_subscription_id = subscription_id,
                price_id = extract_price_id(object),
                "Subscription price is not a configured tier price; leaving the user unchanged"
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
            let event_name = if tier == FREE_TIER {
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

fn map_subscription_status_for_tier(
    status: &str,
    granted_tier: &'static str,
) -> (&'static str, &'static str) {
    match status {
        "active" | "trialing" => (granted_tier, "active"),
        "past_due" => (granted_tier, "past_due"),
        "incomplete" | "incomplete_expired" => (FREE_TIER, "none"),
        _ => (FREE_TIER, "canceled"),
    }
}

fn tier_for_price_id(
    price_id: &str,
    supporter_price_id: &str,
    pro_price_id: &str,
) -> Option<&'static str> {
    if price_id.is_empty() {
        None
    } else if price_id == supporter_price_id {
        Some(SUPPORTER_TIER)
    } else if price_id == pro_price_id {
        Some(PRO_TIER)
    } else {
        None
    }
}

fn extract_price_id(object: &Value) -> Option<&str> {
    object.pointer("/items/data/0/price/id")?.as_str()
}

/// The `(tier, subscription_status)` a subscription event leads to, or `None`
/// when it should change nothing: a paying status on a price we don't know.
/// Losing access never depends on recognizing the price.
fn subscription_change(
    event_type: &str,
    object: &Value,
    prices: &PriceIds,
) -> Option<(&'static str, &'static str)> {
    let status = if event_type == "customer.subscription.deleted" {
        "canceled"
    } else {
        object
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("canceled")
    };

    let granted_tier = if matches!(status, "active" | "trialing" | "past_due") {
        tier_for_price_id(extract_price_id(object)?, &prices.supporter, &prices.pro)?
    } else {
        FREE_TIER
    };

    Some(map_subscription_status_for_tier(status, granted_tier))
}

/// The tier a completed checkout session grants. Sessions created before tiers
/// existed carry none and were all Pro.
fn checkout_session_tier(object: &Value) -> Result<&'static str, ()> {
    match object.pointer("/metadata/tier") {
        None => normalized_checkout_tier(None),
        Some(tier) => normalized_checkout_tier(Some(tier.as_str().ok_or(())?)),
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

    const SUPPORTER_PRICE: &str = "price_supporter";
    const PRO_PRICE: &str = "price_pro";

    fn prices() -> PriceIds {
        PriceIds {
            supporter: SUPPORTER_PRICE.to_string(),
            pro: PRO_PRICE.to_string(),
        }
    }

    fn checkout_request(body: &Value) -> Request {
        use lambda_http::aws_lambda_events::apigw::ApiGatewayProxyRequestContext;
        use lambda_http::request::RequestContext;
        use lambda_http::RequestExt;

        let mut context = ApiGatewayProxyRequestContext::default();
        context
            .authorizer
            .fields
            .insert("userId".to_string(), json!(Uuid::new_v4().to_string()));
        Request::new(Body::Text(body.to_string()))
            .with_request_context(RequestContext::ApiGatewayV1(context))
    }

    fn subscription_object(status: &str, price_id: &str) -> Value {
        json!({
            "id": "sub_test",
            "status": status,
            "items": {"data": [{"price": {"id": price_id}}]}
        })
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
        assert_eq!(normalized_checkout_tier(None), Ok("pro"));
        assert_eq!(normalized_checkout_tier(Some("supporter")), Ok("supporter"));
    }

    #[test]
    fn checkout_rejects_unknown_tier_values() {
        for tier in ["", "free", "Pro", "SUPPORTER", " pro", "premium"] {
            assert_eq!(normalized_checkout_tier(Some(tier)), Err(()), "{tier:?}");
            assert_eq!(checkout_price_env_var(Some(tier)), Err(()), "{tier:?}");
        }
    }

    // No Stripe variables are set in tests, so getting a 400 rather than a
    // configuration error shows the tier is refused before Stripe is involved.
    #[tokio::test]
    async fn create_checkout_session_returns_400_for_invalid_tier() {
        for tier in ["", "free", "premium"] {
            let request = checkout_request(&json!({
                "successUrl": "https://app.example.com/success",
                "cancelUrl": "https://app.example.com/cancel",
                "tier": tier
            }));

            let response = create_checkout_session(&request, "test").await.unwrap();

            assert_eq!(response.status().as_u16(), 400, "{tier:?}");
        }
    }

    #[test]
    fn checkout_request_tier_is_optional_but_must_be_a_string() {
        let base = json!({"successUrl": "https://a", "cancelUrl": "https://b"});
        let omitted: CreateCheckoutSessionRequest = serde_json::from_value(base.clone()).unwrap();
        assert_eq!(omitted.tier, None);

        for tier in [json!(null), json!(1), json!(["pro"])] {
            let mut body = base.clone();
            body["tier"] = tier;
            assert!(serde_json::from_value::<CreateCheckoutSessionRequest>(body).is_err());
        }
    }

    #[test]
    fn checkout_form_carries_price_user_and_tier() {
        let user_id = Uuid::new_v4();
        let form = checkout_form(
            SUPPORTER_PRICE.to_string(),
            "https://a".to_string(),
            "https://b".to_string(),
            user_id,
            "supporter",
        );

        assert_eq!(form["line_items[0][price]"], SUPPORTER_PRICE);
        for prefix in ["metadata", "subscription_data[metadata]"] {
            assert_eq!(
                form[format!("{prefix}[user_id]").as_str()],
                user_id.to_string()
            );
            assert_eq!(form[format!("{prefix}[tier]").as_str()], "supporter");
        }
    }

    #[test]
    fn tier_for_price_id_maps_both_configured_prices_only() {
        let tier = |price| tier_for_price_id(price, SUPPORTER_PRICE, PRO_PRICE);

        assert_eq!(tier(SUPPORTER_PRICE), Some("supporter"));
        assert_eq!(tier(PRO_PRICE), Some("pro"));
        assert_eq!(tier("price_other"), None);
        assert_eq!(tier(""), None);
        assert_eq!(tier_for_price_id("", "", ""), None);
    }

    #[test]
    fn subscription_change_maps_both_prices() {
        for (price, tier) in [(SUPPORTER_PRICE, "supporter"), (PRO_PRICE, "pro")] {
            for (status, expected) in [
                ("active", (tier, "active")),
                ("trialing", (tier, "active")),
                ("past_due", (tier, "past_due")),
                ("canceled", ("free", "canceled")),
                ("incomplete", ("free", "none")),
            ] {
                assert_eq!(
                    subscription_change(
                        "customer.subscription.updated",
                        &subscription_object(status, price),
                        &prices()
                    ),
                    Some(expected),
                    "{price} {status}"
                );
            }
        }
    }

    #[test]
    fn subscription_change_grants_nothing_for_unknown_or_missing_price() {
        for status in ["active", "trialing", "past_due"] {
            for object in [
                subscription_object(status, "price_other"),
                json!({"id": "sub_test", "status": status}),
            ] {
                assert_eq!(
                    subscription_change("customer.subscription.updated", &object, &prices()),
                    None
                );
            }
        }
    }

    #[test]
    fn subscription_change_revokes_without_recognizing_the_price() {
        assert_eq!(
            subscription_change(
                "customer.subscription.deleted",
                &subscription_object("active", "price_other"),
                &prices()
            ),
            Some(("free", "canceled"))
        );
    }

    #[test]
    fn checkout_session_tier_comes_from_validated_metadata() {
        let tier = |metadata: Value| checkout_session_tier(&json!({ "metadata": metadata }));

        assert_eq!(tier(json!({"tier": "supporter"})), Ok("supporter"));
        assert_eq!(tier(json!({"tier": "pro"})), Ok("pro"));
        assert_eq!(tier(json!({})), Ok("pro"));
        assert_eq!(tier(json!({"tier": ""})), Err(()));
        assert_eq!(tier(json!({"tier": "admin"})), Err(()));
        assert_eq!(tier(json!({"tier": 1})), Err(()));
    }

    // Idempotency lives in SQL, so these run against a migrated Postgres. CI
    // provides one through DATABASE_URL; without it they are skipped.
    async fn test_database() -> Option<tokio_postgres::Client> {
        if env::var("DATABASE_URL").is_err() {
            eprintln!("DATABASE_URL is not set; skipping webhook database test");
            return None;
        }
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        Some(db::connect().await.unwrap())
    }

    async fn insert_user(client: &tokio_postgres::Client) -> Uuid {
        let user_id = Uuid::new_v4();
        client
            .execute(
                "insert into users (id, email) values ($1, $2::text)",
                &[&user_id, &format!("{user_id}@billing.test")],
            )
            .await
            .unwrap();
        user_id
    }

    async fn user_billing(
        client: &tokio_postgres::Client,
        user_id: Uuid,
    ) -> (String, String, Option<i64>) {
        let row = client
            .query_one(
                "select tier, subscription_status, extract(epoch from pro_expires_at)::bigint
                   from users where id = $1",
                &[&user_id],
            )
            .await
            .unwrap();
        (row.get(0), row.get(1), row.get(2))
    }

    fn billing(tier: &str, status: &str, expires: Option<i64>) -> (String, String, Option<i64>) {
        (tier.to_string(), status.to_string(), expires)
    }

    async fn deliver(client: &tokio_postgres::Client, event: &Value) -> WebhookOutcome {
        process_webhook_event(client, event, &prices(), "test")
            .await
            .unwrap()
    }

    fn event(event_type: &str, created: i64, object: &Value) -> Value {
        json!({
            "id": format!("evt_{}", Uuid::new_v4()),
            "type": event_type,
            "created": created,
            "data": {"object": object}
        })
    }

    async fn cleanup(client: &tokio_postgres::Client, user_id: Uuid, events: &[&Value]) {
        for event in events {
            let event_id = event["id"].as_str().unwrap();
            client
                .execute(
                    "delete from stripe_webhook_events where id = $1",
                    &[&event_id],
                )
                .await
                .unwrap();
        }
        client
            .execute("delete from users where id = $1", &[&user_id])
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn duplicate_event_delivery_does_not_change_the_outcome() {
        let Some(client) = test_database().await else {
            return;
        };
        let user_id = insert_user(&client).await;
        let subscription_id = format!("sub_{user_id}");

        let checkout = event(
            "checkout.session.completed",
            100,
            &json!({
                "subscription": subscription_id,
                "metadata": {"user_id": user_id.to_string(), "tier": "supporter"}
            }),
        );
        assert_eq!(deliver(&client, &checkout).await, WebhookOutcome::Processed);
        assert_eq!(
            user_billing(&client, user_id).await,
            billing("supporter", "active", None)
        );

        let mut object = subscription_object("active", PRO_PRICE);
        object["id"] = json!(subscription_id);
        object["current_period_end"] = json!(1_767_225_600);
        let upgrade = event("customer.subscription.updated", 200, &object);
        assert_eq!(deliver(&client, &upgrade).await, WebhookOutcome::Processed);
        let pro = billing("pro", "active", Some(1_767_225_600));
        assert_eq!(user_billing(&client, user_id).await, pro);

        for replayed in [&upgrade, &checkout] {
            assert_eq!(deliver(&client, replayed).await, WebhookOutcome::Duplicate);
            assert_eq!(user_billing(&client, user_id).await, pro);
        }

        cleanup(&client, user_id, &[&checkout, &upgrade]).await;
    }

    #[tokio::test]
    async fn subscription_webhooks_map_prices_to_stored_tiers() {
        let Some(client) = test_database().await else {
            return;
        };
        let user_id = insert_user(&client).await;
        let subscription_id = format!("sub_{user_id}");
        client
            .execute(
                "update users set stripe_subscription_id = $2 where id = $1",
                &[&user_id, &subscription_id],
            )
            .await
            .unwrap();
        let update = |created, status, price| {
            let mut object = subscription_object(status, price);
            object["id"] = json!(subscription_id);
            event("customer.subscription.updated", created, &object)
        };

        let steps = [
            (
                update(100, "active", SUPPORTER_PRICE),
                billing("supporter", "active", None),
            ),
            (
                update(200, "past_due", SUPPORTER_PRICE),
                billing("supporter", "past_due", None),
            ),
            (
                update(300, "active", "price_other"),
                billing("supporter", "past_due", None),
            ),
            (
                update(400, "active", PRO_PRICE),
                billing("pro", "active", None),
            ),
            // Older than the last applied event, so it must not win.
            (
                update(150, "active", SUPPORTER_PRICE),
                billing("pro", "active", None),
            ),
            (
                update(500, "canceled", PRO_PRICE),
                billing("free", "canceled", None),
            ),
        ];
        for (event, expected) in &steps {
            assert_eq!(deliver(&client, event).await, WebhookOutcome::Processed);
            assert_eq!(&user_billing(&client, user_id).await, expected);
        }

        let events: Vec<&Value> = steps.iter().map(|(event, _)| event).collect();
        cleanup(&client, user_id, &events).await;
    }
}
