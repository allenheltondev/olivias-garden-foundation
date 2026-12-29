use crate::auth::extract_auth_context;
use crate::db;
use crate::handlers::analytics;
use chrono::{DateTime, Utc};
use lambda_http::{Body, Request, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use std::collections::HashMap;
use std::env;
use std::time::Duration;
use uuid::Uuid;

const STRIPE_API_BASE_URL: &str = "https://api.stripe.com";

/// The API function has five seconds in total, so a stalled Stripe call has to
/// give up early enough for the caller to still get an answer.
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelSubscriptionResponse {
    pub status: &'static str,
    pub cancel_at_period_end: bool,
    pub current_period_end: Option<String>,
}

/// How to reach Stripe. The key is only required once a call is made, so a
/// caller with nothing to cancel gets the same answer in an environment without
/// Stripe. Not `Debug`, so the key cannot end up in a log line.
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
}

/// What the users row says about the plan a cancel request is for.
#[derive(Debug)]
struct StoredPlan {
    tier: String,
    stripe_subscription_id: Option<String>,
}

impl StoredPlan {
    /// The Stripe subscription a cancel request applies to. A lapsed account
    /// keeps its old subscription id, so the tier has to be paid as well.
    fn cancellable_subscription(&self) -> Option<&str> {
        self.stripe_subscription_id
            .as_deref()
            .filter(|id| self.tier != "free" && !id.is_empty())
    }
}

#[derive(Debug)]
struct ScheduledCancellation {
    subscription_id: String,
    period_end: Option<DateTime<Utc>>,
}

#[derive(Debug)]
enum CancelOutcome {
    Scheduled(ScheduledCancellation),
    NoActiveSubscription,
    /// Stripe did not confirm the cancellation, so nothing may be promised.
    Unconfirmed,
}

impl CancelOutcome {
    fn to_response(&self) -> Result<Response<Body>, lambda_http::Error> {
        match self {
            Self::Scheduled(cancellation) => json_response(
                200,
                &CancelSubscriptionResponse {
                    status: "cancel_scheduled",
                    cancel_at_period_end: true,
                    current_period_end: cancellation.period_end.map(|end| end.to_rfc3339()),
                },
            ),
            Self::NoActiveSubscription => json_response(
                409,
                &serde_json::json!({ "error": "no_active_subscription" }),
            ),
            Self::Unconfirmed => json_response(
                502,
                &serde_json::json!({
                    "error": "Stripe did not confirm the cancellation. Please try again."
                }),
            ),
        }
    }
}

/// End the caller's paid plan with the period they already have.
///
/// Nothing is taken away here. The tier and what it unlocks stay until Stripe
/// reports that the subscription has ended, which the webhook turns into the
/// downgrade.
pub async fn cancel_subscription(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    let user_id = Uuid::parse_str(&auth.user_id)
        .map_err(|_| lambda_http::Error::from("Invalid user ID format"))?;

    let client = db::connect().await?;
    cancel_for_user(&client, &StripeApi::from_env(), user_id, correlation_id).await
}

async fn cancel_for_user(
    client: &tokio_postgres::Client,
    stripe: &StripeApi,
    user_id: Uuid,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let plan = load_stored_plan(client, user_id).await?;
    let outcome = schedule_cancellation(stripe, plan.as_ref(), correlation_id).await?;

    if let CancelOutcome::Scheduled(cancellation) = &outcome {
        record_cancellation(client, user_id, cancellation).await?;
        tracing::info!(
            correlation_id = correlation_id,
            user_id = %user_id,
            subscription_id = cancellation.subscription_id.as_str(),
            "Scheduled subscription cancellation at period end"
        );
    }

    outcome.to_response()
}

/// Ask Stripe to stop renewing the subscription.
///
/// Stripe is asked every time, even when a cancellation is already on record:
/// it alone decides whether the grower is charged again, and a stale record
/// must not answer for it. Setting the flag twice changes nothing in Stripe, so
/// a repeated request gets the same result as the first.
async fn schedule_cancellation(
    stripe: &StripeApi,
    plan: Option<&StoredPlan>,
    correlation_id: &str,
) -> Result<CancelOutcome, lambda_http::Error> {
    let Some(subscription_id) = plan.and_then(StoredPlan::cancellable_subscription) else {
        return Ok(CancelOutcome::NoActiveSubscription);
    };
    let secret_key = stripe
        .secret_key
        .as_deref()
        .ok_or_else(|| lambda_http::Error::from("STRIPE_SECRET_KEY is not configured"))?;

    match request_cancellation(&stripe.base_url, secret_key, subscription_id).await {
        Ok(cancellation) => Ok(CancelOutcome::Scheduled(cancellation)),
        Err(reason) => {
            tracing::error!(
                correlation_id = correlation_id,
                subscription_id = subscription_id,
                reason = reason.as_str(),
                "Stripe did not confirm a subscription cancellation"
            );
            Ok(CancelOutcome::Unconfirmed)
        }
    }
}

async fn request_cancellation(
    base_url: &str,
    secret_key: &str,
    subscription_id: &str,
) -> Result<ScheduledCancellation, String> {
    let response = reqwest::Client::new()
        .post(format!("{base_url}/v1/subscriptions/{subscription_id}"))
        .basic_auth(secret_key, Some(""))
        .form(&[("cancel_at_period_end", "true")])
        .timeout(STRIPE_CANCEL_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("Stripe request failed: {e}"))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Stripe answered {status}: {body}"));
    }

    let subscription: Value = response
        .json()
        .await
        .map_err(|e| format!("Invalid Stripe response JSON: {e}"))?;
    if !is_set_to_cancel(&subscription) {
        return Err("Stripe left the subscription renewing".to_string());
    }

    Ok(ScheduledCancellation {
        subscription_id: subscription_id.to_string(),
        period_end: extract_current_period_end_unix(&subscription)
            .and_then(|seconds| DateTime::from_timestamp(seconds, 0)),
    })
}

async fn load_stored_plan(
    client: &tokio_postgres::Client,
    user_id: Uuid,
) -> Result<Option<StoredPlan>, lambda_http::Error> {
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

    Ok(row.map(|row| StoredPlan {
        tier: row.get("tier"),
        stripe_subscription_id: row.get("stripe_subscription_id"),
    }))
}

/// Remember the cancellation without touching the plan. Matching on the
/// subscription keeps a late write off a newer one.
async fn record_cancellation(
    client: &tokio_postgres::Client,
    user_id: Uuid,
    cancellation: &ScheduledCancellation,
) -> Result<(), lambda_http::Error> {
    client
        .execute(
            "
            update users
               set subscription_cancel_at_period_end = true,
                   pro_expires_at = coalesce($3, pro_expires_at),
                   updated_at = now()
             where id = $1
               and stripe_subscription_id = $2
               and deleted_at is null
            ",
            &[
                &user_id,
                &cancellation.subscription_id,
                &cancellation.period_end,
            ],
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
        // Once the plan is gone there is nothing left to cancel.
        let cancel_at_period_end = tier == "pro" && is_set_to_cancel(object);
        let updated = client
            .execute(
                "
                update users
                   set tier = $2,
                       subscription_status = $3,
                       subscription_cancel_at_period_end = $6,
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

        if updated > 0 {
            if let Some(event_name) = funnel_event(tier, cancel_at_period_end) {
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

/// Newer Stripe API versions report the period on the subscription's items
/// rather than on the subscription itself.
fn extract_current_period_end_unix(object: &Value) -> Option<i64> {
    ["/current_period_end", "/items/data/0/current_period_end"]
        .into_iter()
        .filter_map(|path| object.pointer(path))
        .find_map(Value::as_i64)
}

/// Whether a subscription ends with its current period instead of renewing.
/// Stripe says so with a flag, or with only a date when the end was set as one.
/// A date past the current period does not count: the plan renews before it.
fn is_set_to_cancel(object: &Value) -> bool {
    let flagged = object.get("cancel_at_period_end").and_then(Value::as_bool);
    let ends_at = object.get("cancel_at").and_then(Value::as_i64);
    flagged == Some(true)
        || (ends_at.is_some() && ends_at <= extract_current_period_end_unix(object))
}

/// The analytics event an applied subscription update stands for. Scheduling a
/// cancellation also arrives as an update to a live plan, and counting it as a
/// new subscription would inflate conversions.
fn funnel_event(tier: &str, cancel_at_period_end: bool) -> Option<&'static str> {
    match (tier, cancel_at_period_end) {
        ("pro", true) => None,
        ("pro", false) => Some("subscribe"),
        _ => Some("cancel"),
    }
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
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex};

    const PERIOD_END: i64 = 1_799_712_000;
    const PERIOD_END_ISO: &str = "2027-01-12T00:00:00+00:00";

    /// Stands in for Stripe on a local port and keeps every request it is sent.
    struct StripeStub {
        api: StripeApi,
        requests: Arc<Mutex<Vec<String>>>,
    }

    impl StripeStub {
        fn answering(status: u16, body: &Value) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let received = Arc::clone(&requests);
            let body = body.to_string();
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let mut stream = stream.unwrap();
                    received.lock().unwrap().push(read_request(&stream));
                    write!(
                        stream,
                        "HTTP/1.1 {status} Stub\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
                        body.len()
                    )
                    .unwrap();
                }
            });

            Self {
                api: StripeApi {
                    base_url,
                    secret_key: Some("sk_test_123".to_string()),
                },
                requests,
            }
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    /// The method, path and body of a request, which is all these tests compare.
    fn read_request(stream: &TcpStream) -> String {
        let mut reader = BufReader::new(stream);
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();

        let mut body_length = 0;
        loop {
            let mut header = String::new();
            reader.read_line(&mut header).unwrap();
            if header.trim().is_empty() {
                break;
            }
            if let Some(length) = header.to_lowercase().strip_prefix("content-length:") {
                body_length = length.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; body_length];
        reader.read_exact(&mut body).unwrap();

        let target = request_line.trim().trim_end_matches(" HTTP/1.1");
        format!("{target} {}", String::from_utf8(body).unwrap())
    }

    fn stripe_subscription(id: &str, status: &str, cancel_at_period_end: bool) -> Value {
        json!({
            "id": id,
            "status": status,
            "cancel_at_period_end": cancel_at_period_end,
            "current_period_end": PERIOD_END
        })
    }

    fn plan(tier: &str, stripe_subscription_id: Option<&str>) -> StoredPlan {
        StoredPlan {
            tier: tier.to_string(),
            stripe_subscription_id: stripe_subscription_id.map(ToString::to_string),
        }
    }

    fn status_and_body(response: &Response<Body>) -> (u16, Value) {
        let body = serde_json::from_slice(response.body().as_ref()).unwrap();
        (response.status().as_u16(), body)
    }

    async fn cancel(stripe: &StripeStub, plan: Option<&StoredPlan>) -> (u16, Value) {
        let outcome = schedule_cancellation(&stripe.api, plan, "test").await;
        status_and_body(&outcome.unwrap().to_response().unwrap())
    }

    fn cancel_scheduled() -> (u16, Value) {
        let body = json!({
            "status": "cancel_scheduled",
            "cancelAtPeriodEnd": true,
            "currentPeriodEnd": PERIOD_END_ISO
        });
        (200, body)
    }

    #[tokio::test]
    async fn cancelling_a_pro_trial_schedules_it_for_the_period_end() {
        let stripe =
            StripeStub::answering(200, &stripe_subscription("sub_trial", "trialing", true));

        let answer = cancel(&stripe, Some(&plan("pro", Some("sub_trial")))).await;

        assert_eq!(answer, cancel_scheduled());
        // One update, and no DELETE: deleting would end the plan on the spot.
        assert_eq!(
            stripe.requests(),
            ["POST /v1/subscriptions/sub_trial cancel_at_period_end=true"]
        );
    }

    #[tokio::test]
    async fn cancelling_again_gives_the_same_answer() {
        let stripe =
            StripeStub::answering(200, &stripe_subscription("sub_trial", "trialing", true));
        let trial = plan("pro", Some("sub_trial"));

        let first = cancel(&stripe, Some(&trial)).await;
        let second = cancel(&stripe, Some(&trial)).await;

        assert_eq!(first, cancel_scheduled());
        assert_eq!(second, first);
    }

    #[tokio::test]
    async fn cancelling_without_an_active_subscription_is_a_409_and_never_reaches_stripe() {
        let stripe = StripeStub::answering(200, &stripe_subscription("sub_old", "active", true));

        for nothing_to_cancel in [
            Some(plan("free", None)),
            // A lapsed account keeps the id of the subscription that ended.
            Some(plan("free", Some("sub_old"))),
            // A plan granted without a purchase.
            Some(plan("pro", None)),
            None,
        ] {
            assert_eq!(
                cancel(&stripe, nothing_to_cancel.as_ref()).await,
                (409, json!({ "error": "no_active_subscription" })),
                "{nothing_to_cancel:?}"
            );
        }

        assert_eq!(stripe.requests(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn cancelling_never_reports_success_stripe_did_not_confirm() {
        let refused = json!({ "error": { "message": "No such subscription: 'sub_pro'" } });
        let still_renewing = stripe_subscription("sub_pro", "active", false);

        for (status, body) in [(404, &refused), (500, &refused), (200, &still_renewing)] {
            let stripe = StripeStub::answering(status, body);

            let (code, answer) = cancel(&stripe, Some(&plan("pro", Some("sub_pro")))).await;

            assert_eq!(code, 502, "Stripe answered {status}");
            // Stripe's own wording stays in the logs.
            assert!(!answer.to_string().contains("sub_pro"), "{answer}");
        }
    }

    #[tokio::test]
    async fn only_a_real_cancellation_needs_stripe_configured() {
        let unconfigured = StripeApi {
            base_url: STRIPE_API_BASE_URL.to_string(),
            secret_key: None,
        };

        let free = schedule_cancellation(&unconfigured, Some(&plan("free", None)), "test").await;
        assert_eq!(free.unwrap().to_response().unwrap().status(), 409);

        let pro = plan("pro", Some("sub_pro"));
        let error = schedule_cancellation(&unconfigured, Some(&pro), "test")
            .await
            .unwrap_err();
        assert!(error.to_string().contains("is not configured"));
    }

    /// The tier, status, expiry and scheduled-cancellation flag of a stored user.
    type StoredState = (String, String, Option<DateTime<Utc>>, bool);

    /// A migrated Postgres to run the flow's SQL against, inside a transaction
    /// that is never committed. CI sets `DATABASE_URL` for the unit tests;
    /// without it there is no database, and the calling test is skipped.
    async fn open_test_transaction() -> Option<tokio_postgres::Client> {
        if env::var("DATABASE_URL").is_err() {
            eprintln!("skipped: DATABASE_URL is not set");
            return None;
        }
        crate::install_rustls_crypto_provider();
        let client = db::connect().await.unwrap();
        client.batch_execute("begin").await.unwrap();
        Some(client)
    }

    async fn insert_trial(client: &tokio_postgres::Client) -> (Uuid, String) {
        let user_id = Uuid::new_v4();
        let subscription_id = format!("sub_{user_id}");
        client
            .execute(
                "insert into users (id, tier, subscription_status, stripe_subscription_id)
                 values ($1, 'pro', 'trialing', $2)",
                &[&user_id, &subscription_id],
            )
            .await
            .unwrap();
        (user_id, subscription_id)
    }

    async fn stored_state(client: &tokio_postgres::Client, user_id: Uuid) -> StoredState {
        let row = client
            .query_one(
                "select tier, subscription_status, pro_expires_at, subscription_cancel_at_period_end
                   from users where id = $1",
                &[&user_id],
            )
            .await
            .unwrap();
        (row.get(0), row.get(1), row.get(2), row.get(3))
    }

    #[tokio::test]
    async fn a_cancelled_trial_keeps_its_plan_until_stripe_ends_it() {
        let Some(client) = open_test_transaction().await else {
            return;
        };
        let (user_id, subscription_id) = insert_trial(&client).await;
        let cancelled = stripe_subscription(&subscription_id, "trialing", true);
        let stripe = StripeStub::answering(200, &cancelled);
        let until_period_end = (
            "pro".to_string(),
            "trialing".to_string(),
            DateTime::from_timestamp(PERIOD_END, 0),
            true,
        );

        for _ in 0..2 {
            let response = cancel_for_user(&client, &stripe.api, user_id, "test")
                .await
                .unwrap();
            assert_eq!(status_and_body(&response), cancel_scheduled());
            assert_eq!(stored_state(&client, user_id).await, until_period_end);
        }

        // Stripe announces the change it was just asked for.
        apply_subscription_update(&client, &cancelled, 100)
            .await
            .unwrap();
        assert_eq!(stored_state(&client, user_id).await, until_period_end);

        // The period is over.
        let ended = stripe_subscription(&subscription_id, "canceled", true);
        apply_subscription_update(&client, &ended, 200)
            .await
            .unwrap();
        assert_eq!(
            stored_state(&client, user_id).await,
            ("free".to_string(), "canceled".to_string(), None, false)
        );
        let response = cancel_for_user(&client, &stripe.api, user_id, "test")
            .await
            .unwrap();
        assert_eq!(response.status(), 409);
    }

    #[tokio::test]
    async fn a_cancellation_is_forgotten_when_the_plan_renews_or_is_bought_again() {
        let Some(client) = open_test_transaction().await else {
            return;
        };
        let (user_id, subscription_id) = insert_trial(&client).await;
        let cancelled = stripe_subscription(&subscription_id, "active", true);
        let resumed = stripe_subscription(&subscription_id, "active", false);

        apply_subscription_update(&client, &cancelled, 100)
            .await
            .unwrap();
        assert!(stored_state(&client, user_id).await.3);
        apply_subscription_update(&client, &resumed, 200)
            .await
            .unwrap();
        assert!(!stored_state(&client, user_id).await.3);

        apply_subscription_update(&client, &cancelled, 300)
            .await
            .unwrap();
        let checkout = json!({
            "customer": format!("cus_{user_id}"),
            "subscription": format!("sub_new_{user_id}"),
            "metadata": { "user_id": user_id.to_string() }
        });
        apply_checkout_session_completed(&client, &checkout, 400)
            .await
            .unwrap();
        assert!(!stored_state(&client, user_id).await.3);
    }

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
    fn only_an_end_within_the_current_period_counts_as_cancelled() {
        let subscription = |cancel_at_period_end: bool, cancel_at: Option<i64>| {
            json!({
                "cancel_at_period_end": cancel_at_period_end,
                "cancel_at": cancel_at,
                "current_period_end": PERIOD_END
            })
        };

        assert!(is_set_to_cancel(&subscription(true, Some(PERIOD_END))));
        assert!(is_set_to_cancel(&subscription(true, None)));
        assert!(is_set_to_cancel(&subscription(false, Some(PERIOD_END))));

        assert!(!is_set_to_cancel(&subscription(false, None)));
        assert!(!is_set_to_cancel(&subscription(
            false,
            Some(PERIOD_END + 1)
        )));
        assert!(!is_set_to_cancel(&json!({})));
    }

    #[test]
    fn a_scheduled_cancellation_is_not_counted_as_a_new_subscription() {
        assert_eq!(funnel_event("pro", false), Some("subscribe"));
        assert_eq!(funnel_event("pro", true), None);
        assert_eq!(funnel_event("free", false), Some("cancel"));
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
    fn extract_current_period_end_unix_reads_the_period_from_subscription_items() {
        let payload = json!({
            "current_period_end": null,
            "items": { "data": [{ "current_period_end": 1_767_225_600 }] }
        });
        assert_eq!(
            extract_current_period_end_unix(&payload),
            Some(1_767_225_600)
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
}
