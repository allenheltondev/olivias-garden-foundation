use crate::auth::extract_auth_context;
use crate::db;
use crate::handlers::analytics;
use lambda_http::{Body, Request, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use std::collections::HashMap;
use std::env;
use std::future::Future;
use std::time::Duration;
use uuid::Uuid;

/// Kept under the function's 5 second limit, so a slow answer from Stripe
/// reaches the caller as a failure they can retry rather than a gateway error.
const STRIPE_CANCEL_TIMEOUT: Duration = Duration::from_secs(3);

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

/// Stop the caller's plan from renewing.
///
/// Stripe keeps the subscription running until the period it is in ends, so
/// tier and access are left alone here. The webhook moves the account to free
/// once Stripe reports that the subscription is over.
pub async fn cancel_subscription(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;
    let client = db::connect().await?;

    schedule_cancellation(&LiveBilling { client: &client }, user_id, correlation_id).await
}

#[derive(Clone)]
struct BillingAccount {
    tier: String,
    stripe_subscription_id: Option<String>,
}

impl BillingAccount {
    /// A free account can still hold the id of a subscription that has ended,
    /// so the id alone does not mean there is something to cancel.
    fn active_subscription_id(&self) -> Option<&str> {
        self.stripe_subscription_id
            .as_deref()
            .filter(|_| self.tier != "free")
    }
}

/// The database and Stripe, as far as cancelling needs them. A trait so tests
/// can prove when Stripe is, and is not, called.
trait Billing: Sync {
    fn load_account(
        &self,
        user_id: Uuid,
    ) -> impl Future<Output = Result<Option<BillingAccount>, lambda_http::Error>> + Send;

    /// Returns the updated Stripe subscription, or why Stripe did not update it.
    fn cancel_at_period_end(
        &self,
        subscription_id: &str,
    ) -> impl Future<Output = Result<Result<Value, String>, lambda_http::Error>> + Send;

    fn record_cancellation(
        &self,
        user_id: Uuid,
        subscription_id: &str,
        current_period_end_unix: Option<i64>,
    ) -> impl Future<Output = Result<(), lambda_http::Error>> + Send;
}

struct LiveBilling<'a> {
    client: &'a tokio_postgres::Client,
}

impl Billing for LiveBilling<'_> {
    async fn load_account(
        &self,
        user_id: Uuid,
    ) -> Result<Option<BillingAccount>, lambda_http::Error> {
        let row = self
            .client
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

        Ok(row.map(|row| BillingAccount {
            tier: row.get("tier"),
            stripe_subscription_id: row.get("stripe_subscription_id"),
        }))
    }

    async fn cancel_at_period_end(
        &self,
        subscription_id: &str,
    ) -> Result<Result<Value, String>, lambda_http::Error> {
        let stripe_secret = required_env_var("STRIPE_SECRET_KEY")?;
        let request = cancel_at_period_end_request(&stripe_secret, subscription_id);
        Ok(send_to_stripe(request).await)
    }

    async fn record_cancellation(
        &self,
        user_id: Uuid,
        subscription_id: &str,
        current_period_end_unix: Option<i64>,
    ) -> Result<(), lambda_http::Error> {
        // Matching on the subscription keeps a plan bought in the meantime from
        // being marked as cancelled.
        self.client
            .execute(
                "
                update users
                   set subscription_cancel_at_period_end = true,
                       pro_expires_at = coalesce(to_timestamp($3::bigint), pro_expires_at),
                       updated_at = now()
                 where id = $1
                   and stripe_subscription_id = $2
                   and deleted_at is null
                ",
                &[&user_id, &subscription_id, &current_period_end_unix],
            )
            .await
            .map_err(|e| db_error(&e))?;

        Ok(())
    }
}

/// Every call goes to Stripe, including repeats: setting the flag again changes
/// nothing, and it still works if the plan was resumed in Stripe since.
async fn schedule_cancellation(
    billing: &impl Billing,
    user_id: Uuid,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let account = billing.load_account(user_id).await?;
    let Some(subscription_id) = account
        .as_ref()
        .and_then(BillingAccount::active_subscription_id)
    else {
        return json_response(409, &serde_json::json!({"error": "no_active_subscription"}));
    };

    let subscription = match billing.cancel_at_period_end(subscription_id).await? {
        Ok(subscription) => subscription,
        Err(reason) => {
            tracing::error!(
                correlation_id = correlation_id,
                user_id = %user_id,
                subscription_id = subscription_id,
                reason = reason,
                "Stripe did not schedule the cancellation"
            );
            return json_response(502, &serde_json::json!({"error": "cancellation_failed"}));
        }
    };

    let current_period_end_unix = extract_current_period_end_unix(&subscription);
    billing
        .record_cancellation(user_id, subscription_id, current_period_end_unix)
        .await?;

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        subscription_id = subscription_id,
        "Scheduled subscription cancellation at period end"
    );

    json_response(
        200,
        &CancelSubscriptionResponse {
            status: "cancel_scheduled",
            cancel_at_period_end: true,
            current_period_end: current_period_end_unix
                .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
                .map(|end| end.to_rfc3339()),
        },
    )
}

/// An update, never a DELETE: deleting ends the subscription immediately and
/// would take away time the grower has already paid for.
fn cancel_at_period_end_request(
    stripe_secret: &str,
    subscription_id: &str,
) -> reqwest::RequestBuilder {
    reqwest::Client::new()
        .post(format!(
            "https://api.stripe.com/v1/subscriptions/{subscription_id}"
        ))
        .timeout(STRIPE_CANCEL_TIMEOUT)
        .basic_auth(stripe_secret, Some(""))
        .form(&[("cancel_at_period_end", "true")])
}

async fn send_to_stripe(request: reqwest::RequestBuilder) -> Result<Value, String> {
    let response = request
        .send()
        .await
        .map_err(|e| format!("Stripe request failed: {e}"))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Stripe answered {status}: {body}"));
    }

    response
        .json()
        .await
        .map_err(|e| format!("Invalid Stripe response JSON: {e}"))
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
                       subscription_cancel_at_period_end = false,
                       stripe_customer_id = coalesce($2, stripe_customer_id),
                       stripe_subscription_id = coalesce($3, stripe_subscription_id),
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
        let cancel_at_period_end = object
            .get("cancel_at_period_end")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        // The casts on $5 are required: Postgres cannot infer its type from
        // these uses and rejects the statement without them.
        let updated = client
            .execute(
                "
                update users
                   set tier = $2,
                       subscription_status = $3,
                       subscription_cancel_at_period_end = ($2 = 'pro' and $6),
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
                &[
                    &subscription_id,
                    &tier,
                    &sub_status,
                    &event_created,
                    &current_period_end_unix,
                    &cancel_at_period_end,
                ],
            )
            .await
            .map_err(|e| format!("Failed to apply subscription update: {e}"))?;

        // Scheduling a cancellation is not a new subscription, and it is counted
        // as a cancel when Stripe ends it, so it is neither event yet.
        if updated > 0 && !(tier == "pro" && cancel_at_period_end) {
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

/// Stripe API versions from 2025-03-31 on report the period on each
/// subscription item instead of on the subscription. We sell one item per plan.
fn extract_current_period_end_unix(object: &Value) -> Option<i64> {
    let period_end = |value: &Value| value.get("current_period_end").and_then(Value::as_i64);

    period_end(object).or_else(|| {
        object
            .get("items")?
            .get("data")?
            .as_array()?
            .iter()
            .find_map(period_end)
    })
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
    use serde_json::json;
    use std::future::ready;
    use std::sync::Mutex;

    #[test]
    fn map_subscription_status_active_maps_to_pro_active() {
        let (tier, status) = map_subscription_status("active");
        assert_eq!(tier, "pro");
        assert_eq!(status, "active");
    }

    /// The trial countdown is shown while the status is `trialing`, so the
    /// webhook must not flatten a trial into `active`.
    #[test]
    fn map_subscription_status_trialing_stays_trialing() {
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
    fn extract_current_period_end_unix_reads_the_item_on_newer_api_versions() {
        let payload = json!({
            "items": {"data": [{"current_period_end": 1_767_225_600}]}
        });
        assert_eq!(
            extract_current_period_end_unix(&payload),
            Some(1_767_225_600)
        );
        assert_eq!(
            extract_current_period_end_unix(&json!({"items": {"data": []}})),
            None
        );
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

    const PERIOD_END: i64 = 1_767_225_600;

    /// Stripe's answer to a cancelled trial.
    fn ending_trial() -> Value {
        json!({
            "id": "sub_trial",
            "status": "trialing",
            "cancel_at_period_end": true,
            "current_period_end": PERIOD_END
        })
    }

    /// Stands in for the database and Stripe, remembering what it was asked.
    struct FakeBilling {
        account: Option<BillingAccount>,
        stripe: Result<Value, String>,
        stripe_calls: Mutex<Vec<String>>,
        recorded: Mutex<Vec<(String, Option<i64>)>>,
    }

    impl FakeBilling {
        fn new(tier: &str, subscription_id: Option<&str>) -> Self {
            Self {
                account: Some(BillingAccount {
                    tier: tier.to_string(),
                    stripe_subscription_id: subscription_id.map(ToString::to_string),
                }),
                stripe: Ok(ending_trial()),
                stripe_calls: Mutex::default(),
                recorded: Mutex::default(),
            }
        }

        async fn cancel(&self) -> (u16, Value) {
            status_and_body(
                &schedule_cancellation(self, Uuid::new_v4(), "test")
                    .await
                    .unwrap(),
            )
        }
    }

    impl Billing for FakeBilling {
        fn load_account(
            &self,
            _user_id: Uuid,
        ) -> impl Future<Output = Result<Option<BillingAccount>, lambda_http::Error>> + Send
        {
            ready(Ok(self.account.clone()))
        }

        fn cancel_at_period_end(
            &self,
            subscription_id: &str,
        ) -> impl Future<Output = Result<Result<Value, String>, lambda_http::Error>> + Send
        {
            self.stripe_calls
                .lock()
                .unwrap()
                .push(subscription_id.to_string());
            ready(Ok(self.stripe.clone()))
        }

        fn record_cancellation(
            &self,
            _user_id: Uuid,
            subscription_id: &str,
            current_period_end_unix: Option<i64>,
        ) -> impl Future<Output = Result<(), lambda_http::Error>> + Send {
            self.recorded
                .lock()
                .unwrap()
                .push((subscription_id.to_string(), current_period_end_unix));
            ready(Ok(()))
        }
    }

    fn status_and_body(response: &Response<Body>) -> (u16, Value) {
        let body = serde_json::from_slice(response.body().as_ref()).unwrap();
        (response.status().as_u16(), body)
    }

    fn cancel_scheduled() -> (u16, Value) {
        let body = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": "2026-01-01T00:00:00+00:00"
        });
        (200, body)
    }

    #[tokio::test]
    async fn cancelling_a_pro_trial_schedules_it_for_the_period_end() {
        let billing = FakeBilling::new("pro", Some("sub_trial"));

        assert_eq!(billing.cancel().await, cancel_scheduled());
        assert_eq!(*billing.stripe_calls.lock().unwrap(), ["sub_trial"]);
        assert_eq!(
            *billing.recorded.lock().unwrap(),
            [("sub_trial".to_string(), Some(PERIOD_END))]
        );
    }

    #[tokio::test]
    async fn cancelling_again_returns_the_same_result() {
        let billing = FakeBilling::new("pro", Some("sub_trial"));

        let first = billing.cancel().await;
        assert_eq!(billing.cancel().await, first);
        assert_eq!(first, cancel_scheduled());
    }

    #[tokio::test]
    async fn accounts_without_an_active_subscription_never_reach_stripe() {
        let mut unknown = FakeBilling::new("free", None);
        unknown.account = None;

        for billing in [
            FakeBilling::new("free", None),
            // Left over from a subscription that has already ended.
            FakeBilling::new("free", Some("sub_ended")),
            // A paid tier that Stripe does not bill.
            FakeBilling::new("pro", None),
            unknown,
        ] {
            assert_eq!(
                billing.cancel().await,
                (409, json!({"error": "no_active_subscription"}))
            );
            assert!(billing.stripe_calls.lock().unwrap().is_empty());
            assert!(billing.recorded.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn an_unknown_period_end_is_reported_as_null() {
        let mut billing = FakeBilling::new("supporter", Some("sub_1"));
        billing.stripe = Ok(json!({"id": "sub_1", "cancel_at_period_end": true}));

        let (status, body) = billing.cancel().await;
        assert_eq!(status, 200);
        assert_eq!(body["currentPeriodEnd"], Value::Null);
    }

    /// Stripe's own error text can name the account and its settings, so the
    /// caller only gets a code. Nothing is recorded, because nothing changed.
    #[tokio::test]
    async fn a_stripe_failure_is_not_recorded_or_shown() {
        let mut billing = FakeBilling::new("pro", Some("sub_trial"));
        billing.stripe = Err("Stripe answered 404: No such subscription".to_string());

        assert_eq!(
            billing.cancel().await,
            (502, json!({"error": "cancellation_failed"}))
        );
        assert!(billing.recorded.lock().unwrap().is_empty());
    }

    #[test]
    fn stripe_is_asked_to_stop_renewing_not_to_delete() {
        let request = cancel_at_period_end_request("sk_test_123", "sub_trial")
            .build()
            .unwrap();

        assert_eq!(request.method(), "POST");
        assert_eq!(
            request.url().as_str(),
            "https://api.stripe.com/v1/subscriptions/sub_trial"
        );
        assert_eq!(
            request.body().and_then(reqwest::Body::as_bytes),
            Some(b"cancel_at_period_end=true".as_slice())
        );
        assert_eq!(request.timeout(), Some(&STRIPE_CANCEL_TIMEOUT));
    }

    /// Runs the real statements against the migrated database CI provides, with
    /// a stand-in for Stripe only. All of it happens in one transaction that is
    /// never committed.
    struct TestAccount {
        client: tokio_postgres::Client,
        user_id: Uuid,
        subscription_id: String,
    }

    #[derive(Debug, PartialEq, Eq)]
    struct StoredPlan {
        tier: String,
        status: String,
        cancel_at_period_end: bool,
        expires_unix: Option<i64>,
    }

    impl TestAccount {
        async fn on_trial() -> Option<Self> {
            if env::var("DATABASE_URL").is_err() {
                eprintln!("skipped: DATABASE_URL is not set");
                return None;
            }

            crate::install_rustls_crypto_provider();
            let client = db::connect().await.unwrap();
            client.batch_execute("begin").await.unwrap();

            let user_id = Uuid::new_v4();
            let subscription_id = format!("sub_{}", user_id.simple());
            client
                .execute(
                    "
                    insert into users
                        (id, tier, subscription_status, stripe_subscription_id, pro_expires_at)
                    values ($1, 'pro', 'trialing', $2, to_timestamp(1))
                    ",
                    &[&user_id, &subscription_id],
                )
                .await
                .unwrap();

            Some(Self {
                client,
                user_id,
                subscription_id,
            })
        }

        async fn stored(&self) -> StoredPlan {
            let row = self
                .client
                .query_one(
                    "
                    select tier, subscription_status, subscription_cancel_at_period_end,
                           extract(epoch from pro_expires_at)::bigint as expires_unix
                      from users
                     where id = $1
                    ",
                    &[&self.user_id],
                )
                .await
                .unwrap();

            StoredPlan {
                tier: row.get("tier"),
                status: row.get("subscription_status"),
                cancel_at_period_end: row.get("subscription_cancel_at_period_end"),
                expires_unix: row.get("expires_unix"),
            }
        }

        /// Apply a `customer.subscription.*` webhook for this account.
        async fn webhook(&self, status: &str, cancel_at_period_end: bool, created: i64) {
            let object = json!({
                "id": self.subscription_id,
                "status": status,
                "cancel_at_period_end": cancel_at_period_end,
                "current_period_end": PERIOD_END
            });
            apply_subscription_update(&self.client, &object, created)
                .await
                .unwrap();
        }

        async fn analytics_events(&self) -> Vec<String> {
            self.client
                .query(
                    "select event_name from pro_analytics_events where occurred_at = now() order by id",
                    &[],
                )
                .await
                .unwrap()
                .iter()
                .map(|row| row.get("event_name"))
                .collect()
        }
    }

    impl Billing for TestAccount {
        async fn load_account(
            &self,
            user_id: Uuid,
        ) -> Result<Option<BillingAccount>, lambda_http::Error> {
            let live = LiveBilling {
                client: &self.client,
            };
            live.load_account(user_id).await
        }

        fn cancel_at_period_end(
            &self,
            subscription_id: &str,
        ) -> impl Future<Output = Result<Result<Value, String>, lambda_http::Error>> + Send
        {
            assert_eq!(subscription_id, self.subscription_id);
            ready(Ok(Ok(ending_trial())))
        }

        async fn record_cancellation(
            &self,
            user_id: Uuid,
            subscription_id: &str,
            current_period_end_unix: Option<i64>,
        ) -> Result<(), lambda_http::Error> {
            let live = LiveBilling {
                client: &self.client,
            };
            live.record_cancellation(user_id, subscription_id, current_period_end_unix)
                .await
        }
    }

    fn plan(tier: &str, status: &str, cancel: bool, expires_unix: Option<i64>) -> StoredPlan {
        StoredPlan {
            tier: tier.to_string(),
            status: status.to_string(),
            cancel_at_period_end: cancel,
            expires_unix,
        }
    }

    #[tokio::test]
    async fn an_already_cancelled_trial_gets_the_same_result_and_keeps_its_access() {
        let Some(account) = TestAccount::on_trial().await else {
            return;
        };

        for _ in 0..2 {
            let response = schedule_cancellation(&account, account.user_id, "test")
                .await
                .unwrap();
            assert_eq!(status_and_body(&response), cancel_scheduled());
            assert_eq!(
                account.stored().await,
                plan("pro", "trialing", true, Some(PERIOD_END))
            );
        }
    }

    #[tokio::test]
    async fn recording_a_cancellation_touches_only_what_it_knows() {
        let Some(account) = TestAccount::on_trial().await else {
            return;
        };

        // A plan bought since must not be marked as ending.
        account
            .record_cancellation(account.user_id, "sub_previous", Some(PERIOD_END))
            .await
            .unwrap();
        assert_eq!(
            account.stored().await,
            plan("pro", "trialing", false, Some(1))
        );

        // Without a new end date, the stored one stands.
        account
            .record_cancellation(account.user_id, &account.subscription_id, None)
            .await
            .unwrap();
        assert_eq!(
            account.stored().await,
            plan("pro", "trialing", true, Some(1))
        );
    }

    #[tokio::test]
    async fn webhooks_follow_a_cancellation_through_to_the_next_plan() {
        let Some(account) = TestAccount::on_trial().await else {
            return;
        };

        // The update Stripe sends for our own cancel call: still a trial, and
        // not a new subscription.
        account.webhook("trialing", true, 10).await;
        assert_eq!(
            account.stored().await,
            plan("pro", "trialing", true, Some(PERIOD_END))
        );
        assert!(account.analytics_events().await.is_empty());

        // Resumed in Stripe, then cancelled again and left to end.
        account.webhook("active", false, 20).await;
        assert!(!account.stored().await.cancel_at_period_end);
        account.webhook("canceled", true, 30).await;
        assert_eq!(
            account.stored().await,
            plan("free", "canceled", false, None)
        );
        assert_eq!(account.analytics_events().await, ["subscribe", "cancel"]);

        // Subscribing again must not inherit the old cancellation.
        account
            .client
            .execute(
                "update users set subscription_cancel_at_period_end = true where id = $1",
                &[&account.user_id],
            )
            .await
            .unwrap();
        let checkout = json!({
            "subscription": format!("{}_next", account.subscription_id),
            "metadata": {"user_id": account.user_id.to_string()}
        });
        apply_checkout_session_completed(&account.client, &checkout, 40)
            .await
            .unwrap();
        assert_eq!(account.stored().await, plan("pro", "active", false, None));
    }
}
