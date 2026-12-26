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
    /// `supporter` or `pro`. Omitted means `pro`; an explicit null is rejected.
    #[serde(default, deserialize_with = "deserialize_present_string")]
    pub tier: Option<String>,
}

fn deserialize_present_string<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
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

    // Reject a bad tier before reading Stripe configuration or calling Stripe.
    let requested_tier = payload.tier.as_deref();
    let (Ok(tier), Ok(price_env_var)) = (
        normalized_checkout_tier(requested_tier),
        checkout_price_env_var(requested_tier),
    ) else {
        return Err(lambda_http::Error::from(
            "tier must be 'supporter' or 'pro'".to_string(),
        ));
    };

    let stripe_secret = required_env_var("STRIPE_SECRET_KEY")?;
    let stripe_price_id = required_env_var(price_env_var)?;

    let form = checkout_session_form(
        stripe_price_id,
        tier,
        user_id,
        payload.success_url,
        payload.cancel_url,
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
        tier,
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

/// Resolve the requested checkout tier; an omitted tier means `pro`.
fn normalized_checkout_tier(tier: Option<&str>) -> Result<&'static str, ()> {
    match tier {
        None | Some("pro") => Ok("pro"),
        Some("supporter") => Ok("supporter"),
        Some(_) => Err(()),
    }
}

/// Name of the environment variable holding the Stripe price for a requested tier.
fn checkout_price_env_var(tier: Option<&str>) -> Result<&'static str, ()> {
    Ok(match normalized_checkout_tier(tier)? {
        "supporter" => "STRIPE_SUPPORTER_PRICE_ID",
        _ => "STRIPE_PRO_PRICE_ID",
    })
}

fn checkout_session_form(
    price_id: String,
    tier: &str,
    user_id: Uuid,
    success_url: String,
    cancel_url: String,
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
        let Some(tier) = checkout_session_tier(object) else {
            tracing::warn!(
                user_id = %user_id,
                "Checkout session has an unrecognized tier; granting nothing"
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
    object: &Value,
    event_created: i64,
) -> Result<(), String> {
    let stripe_subscription_id = object.get("id").and_then(Value::as_str);
    if let Some(subscription_id) = stripe_subscription_id {
        let supporter_price_id = env::var("STRIPE_SUPPORTER_PRICE_ID").unwrap_or_default();
        let pro_price_id = env::var("STRIPE_PRO_PRICE_ID").unwrap_or_default();
        let Some((tier, sub_status)) =
            subscription_outcome(object, &supporter_price_id, &pro_price_id)
        else {
            tracing::warn!(
                subscription_id,
                price_id = extract_subscription_price_id(object),
                "Subscription price is not a known tier; leaving the user unchanged"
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

/// Tier granted by a completed checkout session. Sessions created before tiers
/// were recorded in metadata were all Pro.
fn checkout_session_tier(object: &Value) -> Option<&'static str> {
    object
        .get("metadata")
        .and_then(|m| m.get("tier"))
        .map_or(Some("pro"), |tier| {
            tier.as_str()
                .and_then(|tier| normalized_checkout_tier(Some(tier)).ok())
        })
}

fn extract_subscription_price_id(object: &Value) -> Option<&str> {
    object
        .pointer("/items/data/0/price/id")
        .and_then(Value::as_str)
}

/// Tier sold under a Stripe price. An unknown or unconfigured price maps to nothing.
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

/// The `(tier, subscription_status)` a subscription object leads to, or `None`
/// when the user must be left unchanged: an unknown price grants nothing, but a
/// subscription that has ended is revoked whatever its price.
fn subscription_outcome(
    object: &Value,
    supporter_price_id: &str,
    pro_price_id: &str,
) -> Option<(&'static str, &'static str)> {
    let status = object
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("canceled");
    let price_id = extract_subscription_price_id(object).unwrap_or_default();

    let granted_tier = match tier_for_price_id(price_id, supporter_price_id, pro_price_id) {
        Some(tier) => tier,
        None if matches!(status, "active" | "trialing" | "past_due") => return None,
        None => "free",
    };

    Some(map_subscription_status_for_tier(status, granted_tier))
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

    fn request_body(body: &str) -> Result<CreateCheckoutSessionRequest, serde_json::Error> {
        serde_json::from_str(body)
    }

    fn subscription(status: &str, price_id: &str) -> Value {
        json!({
            "id": "sub_1",
            "status": status,
            "items": {"data": [{"price": {"id": price_id}}]}
        })
    }

    fn outcome(status: &str, price_id: &str) -> Option<(&'static str, &'static str)> {
        subscription_outcome(
            &subscription(status, price_id),
            "price_supporter",
            "price_pro",
        )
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
        assert_eq!(normalized_checkout_tier(Some("supporter")), Ok("supporter"));
        assert_eq!(normalized_checkout_tier(Some("pro")), Ok("pro"));
        assert_eq!(normalized_checkout_tier(None), Ok("pro"));
    }

    #[test]
    fn invalid_checkout_tier_is_rejected() {
        for tier in ["", "free", "premium", "Pro", " supporter"] {
            assert_eq!(normalized_checkout_tier(Some(tier)), Err(()), "{tier:?}");
            assert_eq!(checkout_price_env_var(Some(tier)), Err(()), "{tier:?}");
        }
    }

    // No Stripe configuration or database is needed: the tier is rejected first.
    #[tokio::test]
    async fn checkout_session_with_invalid_tier_fails_before_stripe() {
        use lambda_http::request::RequestContext;
        use lambda_http::RequestExt;

        let mut context = aws_lambda_events::apigw::ApiGatewayProxyRequestContext::default();
        context
            .authorizer
            .fields
            .insert("userId".to_string(), json!(Uuid::new_v4().to_string()));
        for tier in ["", "premium"] {
            let body = json!({"successUrl": "https://a.test", "cancelUrl": "https://a.test", "tier": tier});
            let request = lambda_http::http::Request::builder()
                .body(Body::from(body.to_string()))
                .unwrap()
                .with_request_context(RequestContext::ApiGatewayV1(context.clone()));

            let error = create_checkout_session(&request, "test").await.unwrap_err();
            assert_eq!(error.to_string(), "tier must be 'supporter' or 'pro'");
        }
    }

    #[test]
    fn checkout_request_tier_is_optional_but_not_nullable() {
        let base = r#""successUrl": "https://a.test/ok", "cancelUrl": "https://a.test/no""#;

        let omitted = request_body(&format!("{{{base}}}")).unwrap();
        assert_eq!(omitted.tier, None);
        let supporter = request_body(&format!(r#"{{{base}, "tier": "supporter"}}"#)).unwrap();
        assert_eq!(supporter.tier.as_deref(), Some("supporter"));
        assert!(request_body(&format!(r#"{{{base}, "tier": null}}"#)).is_err());
        assert!(request_body(&format!(r#"{{{base}, "tier": 1}}"#)).is_err());
    }

    #[test]
    fn checkout_form_carries_price_user_and_tier() {
        let user_id = Uuid::new_v4();
        let form = checkout_session_form(
            "price_supporter".to_string(),
            "supporter",
            user_id,
            "https://a.test/ok".to_string(),
            "https://a.test/no".to_string(),
        );

        assert_eq!(form["line_items[0][price]"], "price_supporter");
        for prefix in ["metadata", "subscription_data[metadata]"] {
            assert_eq!(
                form[format!("{prefix}[user_id]").as_str()],
                user_id.to_string()
            );
            assert_eq!(form[format!("{prefix}[tier]").as_str()], "supporter");
        }
    }

    #[test]
    fn tier_for_price_id_maps_both_prices_only() {
        let tier = |price_id| tier_for_price_id(price_id, "price_supporter", "price_pro");
        assert_eq!(tier("price_supporter"), Some("supporter"));
        assert_eq!(tier("price_pro"), Some("pro"));
        assert_eq!(tier("price_other"), None);
        assert_eq!(tier(""), None);
        // Unconfigured prices never match a missing price.
        assert_eq!(tier_for_price_id("", "", ""), None);
    }

    #[test]
    fn webhook_maps_both_prices_by_subscription_status() {
        for (price_id, tier) in [("price_supporter", "supporter"), ("price_pro", "pro")] {
            assert_eq!(outcome("active", price_id), Some((tier, "active")));
            assert_eq!(outcome("trialing", price_id), Some((tier, "active")));
            assert_eq!(outcome("past_due", price_id), Some((tier, "past_due")));
            assert_eq!(outcome("canceled", price_id), Some(("free", "canceled")));
            assert_eq!(outcome("incomplete", price_id), Some(("free", "none")));
        }
    }

    #[test]
    fn webhook_unknown_price_never_grants_but_still_revokes() {
        for status in ["active", "trialing", "past_due"] {
            assert_eq!(outcome(status, "price_other"), None, "{status}");
        }
        assert_eq!(
            outcome("canceled", "price_other"),
            Some(("free", "canceled"))
        );
        assert_eq!(
            subscription_outcome(&json!({"status": "active"}), "price_supporter", "price_pro"),
            None
        );
    }

    #[test]
    fn checkout_session_tier_comes_from_validated_metadata() {
        let tier = |metadata: Value| checkout_session_tier(&json!({ "metadata": metadata }));
        assert_eq!(tier(json!({"tier": "supporter"})), Some("supporter"));
        assert_eq!(tier(json!({"tier": "pro"})), Some("pro"));
        // Sessions created before the tier was recorded were Pro.
        assert_eq!(tier(json!({})), Some("pro"));
        assert_eq!(tier(json!({"tier": "admin"})), None);
        assert_eq!(tier(json!({"tier": ""})), None);
    }

    const WEBHOOK_TEST_SECRET: &str = "whsec_test";

    /// Sign an event as Stripe does and send it through the webhook handler.
    async fn deliver(event: &Value) -> Value {
        use hmac::Mac;

        let body = event.to_string();
        let mut mac = hmac::Hmac::<Sha256>::new_from_slice(WEBHOOK_TEST_SECRET.as_bytes()).unwrap();
        mac.update(format!("1700000000.{body}").as_bytes());
        let digest = hex::encode(mac.finalize().into_bytes());
        let request = lambda_http::http::Request::builder()
            .header("Stripe-Signature", format!("t=1700000000,v1={digest}"))
            .body(Body::from(body))
            .unwrap();

        let response = handle_webhook(&request, "test").await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        serde_json::from_slice(response.body()).unwrap()
    }

    async fn stored_tier(client: &tokio_postgres::Client, user_id: Uuid) -> (String, String) {
        let row = client
            .query_one(
                "select tier, subscription_status from users where id = $1",
                &[&user_id],
            )
            .await
            .unwrap();
        (row.get(0), row.get(1))
    }

    fn subscription_event(id: &str, created: i64, user_id: Uuid, price_id: &str) -> Value {
        let mut object = subscription("active", price_id);
        object["id"] = json!(format!("sub_{user_id}"));
        object["current_period_end"] = json!(1_900_000_000);
        json!({
            "id": format!("{id}_{user_id}"),
            "type": "customer.subscription.updated",
            "created": created,
            "data": {"object": object}
        })
    }

    /// Needs a migrated database, which CI provides. Without `DATABASE_URL`
    /// there is nothing to deduplicate against, so the test returns early.
    #[tokio::test]
    async fn duplicate_webhook_delivery_does_not_change_the_outcome() {
        if env::var("DATABASE_URL").is_err() {
            eprintln!("skipping: DATABASE_URL is not set");
            return;
        }
        // As `main` does; `db::connect` needs a TLS provider.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        env::set_var("STRIPE_WEBHOOK_SECRET", WEBHOOK_TEST_SECRET);
        env::set_var("STRIPE_SUPPORTER_PRICE_ID", "price_supporter");
        env::set_var("STRIPE_PRO_PRICE_ID", "price_pro");
        let client = db::connect().await.unwrap();
        let user_id = Uuid::new_v4();
        client
            .execute("insert into users (id) values ($1)", &[&user_id])
            .await
            .unwrap();

        let checkout = json!({
            "id": format!("evt_checkout_{user_id}"),
            "type": "checkout.session.completed",
            "created": 100,
            "data": {"object": {
                "subscription": format!("sub_{user_id}"),
                "metadata": {"user_id": user_id.to_string(), "tier": "supporter"}
            }}
        });
        // Same timestamp, so only the event id can stop a replay undoing the later one.
        let supporter = subscription_event("evt_supporter", 200, user_id, "price_supporter");
        let pro = subscription_event("evt_pro", 200, user_id, "price_pro");
        let unknown = subscription_event("evt_unknown", 300, user_id, "price_other");
        let active = |tier: &str| (tier.to_string(), "active".to_string());

        deliver(&checkout).await;
        assert_eq!(stored_tier(&client, user_id).await, active("supporter"));
        deliver(&supporter).await;
        assert_eq!(stored_tier(&client, user_id).await, active("supporter"));
        deliver(&pro).await;
        assert_eq!(stored_tier(&client, user_id).await, active("pro"));

        for replay in [&supporter, &checkout, &pro] {
            assert_eq!(deliver(replay).await["duplicate"], true);
            assert_eq!(stored_tier(&client, user_id).await, active("pro"));
        }

        deliver(&unknown).await;
        assert_eq!(stored_tier(&client, user_id).await, active("pro"));

        client
            .execute(
                "delete from stripe_webhook_events where id like '%' || $1",
                &[&user_id.to_string()],
            )
            .await
            .unwrap();
        client
            .execute("delete from users where id = $1", &[&user_id])
            .await
            .unwrap();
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
}
