use crate::auth::extract_auth_context;
use crate::db;
use lambda_http::{Body, Request, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio_postgres::Row;
use uuid::Uuid;

const CROP_NOT_OWNED_MESSAGE: &str = "growerCropId does not reference one of your crops";

/// The crop ownership check runs in the same statement as the insert, so a
/// reminder can only be linked to one of the caller's own crops.
const CREATE_REMINDER_SQL: &str = "
    insert into reminder_rules (
      user_id, title, reminder_type, cadence_days, start_date, timezone, status, next_run_at,
      grower_crop_id
    )
    select $1::uuid, $2::text, $3::text, $4::int4, $5::date, $6::text, 'active',
           $7::timestamptz, $8::uuid
     where $8::uuid is null
        or exists (
             select 1 from grower_crop_library
              where id = $8::uuid and user_id = $1::uuid
           )
    returning id, title, reminder_type, cadence_days, start_date::text as start_date,
              timezone, status, next_run_at, last_run_at, created_at, grower_crop_id
";

/// A completion copies the reminder's crop link at completion time, so crop
/// care history is a recorded fact that survives later reminder changes.
const RECORD_COMPLETION_SQL: &str = "
    insert into reminder_completions (id, reminder_id, user_id, grower_crop_id)
    select $1, id, user_id, grower_crop_id
      from reminder_rules
     where id = $2 and user_id = $3 and deleted_at is null
    on conflict (id) do nothing
    returning id, grower_crop_id
";

const COMPLETE_REMINDER_SQL: &str = "
    update reminder_rules
       set last_run_at = now(),
           next_run_at = greatest(next_run_at, now()) + cadence_days * interval '1 day',
           updated_at = now()
     where id = $1
       and user_id = $2
       and deleted_at is null
    returning id, title, reminder_type, cadence_days, start_date::text as start_date,
              timezone, status, next_run_at, last_run_at, created_at, grower_crop_id
";

const SELECT_REMINDER_SQL: &str = "
    select id, title, reminder_type, cadence_days, start_date::text as start_date,
           timezone, status, next_run_at, last_run_at, created_at, grower_crop_id
      from reminder_rules
     where id = $1 and user_id = $2 and deleted_at is null
";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateReminderRequest {
    pub title: String,
    pub reminder_type: String,
    pub cadence_days: i32,
    pub start_date: String,
    pub timezone: Option<String>,
    /// Optional link to one of the caller's own crops. Older clients omit it
    /// and get a garden-wide reminder.
    #[serde(default)]
    pub grower_crop_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReminderStatusRequest {
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderResponse {
    pub id: String,
    pub title: String,
    pub reminder_type: String,
    pub cadence_days: i32,
    pub start_date: String,
    pub timezone: String,
    pub status: String,
    pub next_run_at: String,
    pub last_run_at: Option<String>,
    pub created_at: String,
    pub grower_crop_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderListResponse {
    pub items: Vec<ReminderResponse>,
}

pub async fn list_reminders(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let user_id = extract_user_id(request)?;
    let client = db::connect().await?;

    let rows = client
        .query(
            "
            select id, title, reminder_type, cadence_days, start_date::text as start_date,
                   timezone, status, next_run_at, last_run_at, created_at, grower_crop_id
              from reminder_rules
             where user_id = $1
               and deleted_at is null
             order by next_run_at asc
            ",
            &[&user_id],
        )
        .await
        .map_err(|e| db_error(&e))?;

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        reminder_count = rows.len(),
        "Listed deterministic reminders"
    );

    json_response(
        200,
        &ReminderListResponse {
            items: rows.iter().map(row_to_response).collect(),
        },
    )
}

pub async fn create_reminder(
    request: &Request,
    correlation_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let user_id = extract_user_id(request)?;
    let payload: CreateReminderRequest = parse_json_body(request)?;

    if payload.title.trim().is_empty() {
        return error_response(400, "title is required");
    }

    if !matches!(
        payload.reminder_type.as_str(),
        "watering" | "harvest" | "checkin" | "custom"
    ) {
        return error_response(
            400,
            "reminderType must be one of watering|harvest|checkin|custom",
        );
    }

    if !(1..=365).contains(&payload.cadence_days) {
        return error_response(400, "cadenceDays must be between 1 and 365");
    }

    let start_date = chrono::NaiveDate::parse_from_str(&payload.start_date, "%Y-%m-%d")
        .map_err(|_| lambda_http::Error::from("startDate must use YYYY-MM-DD"))?;
    let Ok(grower_crop_id) = parse_optional_crop_id(payload.grower_crop_id.as_deref()) else {
        return error_response(400, "growerCropId must be a valid UUID");
    };
    let timezone = payload.timezone.unwrap_or_else(|| "UTC".to_string());

    let next_run_at = calculate_next_run_at(start_date, payload.cadence_days);

    let client = db::connect().await?;
    let row = client
        .query_opt(
            CREATE_REMINDER_SQL,
            &[
                &user_id,
                &payload.title.trim(),
                &payload.reminder_type,
                &payload.cadence_days,
                &start_date,
                &timezone,
                &next_run_at,
                &grower_crop_id,
            ],
        )
        .await
        .map_err(|e| db_error(&e))?;

    let Some(row) = row else {
        tracing::warn!(
            correlation_id = correlation_id,
            user_id = %user_id,
            "Rejected reminder linked to a crop the user does not own"
        );
        return error_response(400, CROP_NOT_OWNED_MESSAGE);
    };

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        reminder_id = %row.get::<_, Uuid>("id"),
        grower_crop_id = ?grower_crop_id,
        "Created deterministic reminder"
    );

    json_response(201, &row_to_response(&row))
}

pub async fn update_reminder_status(
    request: &Request,
    correlation_id: &str,
    reminder_id: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let user_id = extract_user_id(request)?;
    let reminder_uuid = Uuid::parse_str(reminder_id)
        .map_err(|_| lambda_http::Error::from("Invalid reminder id"))?;
    let payload: UpdateReminderStatusRequest = parse_json_body(request)?;

    if !is_valid_reminder_status(&payload.status) {
        return error_response(400, "status must be active, paused, or completed");
    }

    if payload.status == "completed" {
        let Some(idempotency_key) = extract_idempotency_key(request) else {
            return error_response(400, "Idempotency-Key header is required for completion");
        };
        return complete_reminder(correlation_id, user_id, reminder_uuid, &idempotency_key).await;
    }

    let client = db::connect().await?;
    let row = client
        .query_opt(
            "
            update reminder_rules
               set status = $3,
                   updated_at = now()
             where id = $1
               and user_id = $2
               and deleted_at is null
            returning id, title, reminder_type, cadence_days, start_date::text as start_date,
                      timezone, status, next_run_at, last_run_at, created_at, grower_crop_id
            ",
            &[&reminder_uuid, &user_id, &payload.status],
        )
        .await
        .map_err(|e| db_error(&e))?;

    let Some(row) = row else {
        return error_response(404, "Reminder not found");
    };

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        reminder_id,
        status = payload.status,
        "Updated deterministic reminder status"
    );

    json_response(200, &row_to_response(&row))
}

async fn complete_reminder(
    correlation_id: &str,
    user_id: Uuid,
    reminder_id: Uuid,
    idempotency_key: &str,
) -> Result<Response<Body>, lambda_http::Error> {
    let completion_id = derive_completion_id(user_id, reminder_id, idempotency_key);
    let mut client = db::connect().await?;
    let transaction = client
        .transaction()
        .await
        .map_err(|event| db_error(&event))?;
    let inserted = transaction
        .query_opt(
            RECORD_COMPLETION_SQL,
            &[&completion_id, &reminder_id, &user_id],
        )
        .await
        .map_err(|event| db_error(&event))?;

    let (row, is_replay) = if inserted.is_some() {
        let row = transaction
            .query_opt(COMPLETE_REMINDER_SQL, &[&reminder_id, &user_id])
            .await
            .map_err(|event| db_error(&event))?;
        (row, false)
    } else {
        let replay = transaction
            .query_opt(
                "select id from reminder_completions where id = $1 and reminder_id = $2 and user_id = $3",
                &[&completion_id, &reminder_id, &user_id],
            )
            .await
            .map_err(|event| db_error(&event))?;
        if replay.is_none() {
            return error_response(409, "Idempotency key collision for reminder completion");
        }
        let row = transaction
            .query_opt(SELECT_REMINDER_SQL, &[&reminder_id, &user_id])
            .await
            .map_err(|event| db_error(&event))?;
        (row, true)
    };

    let Some(row) = row else {
        return error_response(404, "Reminder not found");
    };
    transaction
        .commit()
        .await
        .map_err(|event| db_error(&event))?;

    tracing::info!(
        correlation_id = correlation_id,
        user_id = %user_id,
        reminder_id = %reminder_id,
        completion_id = %completion_id,
        grower_crop_id = ?row.get::<_, Option<Uuid>>("grower_crop_id"),
        idempotency_replay = is_replay,
        "Recorded deterministic reminder completion"
    );
    json_response(200, &row_to_response(&row))
}

fn derive_completion_id(user_id: Uuid, reminder_id: Uuid, idempotency_key: &str) -> Uuid {
    let mut hasher = Sha256::new();
    hasher.update(user_id.as_bytes());
    hasher.update(reminder_id.as_bytes());
    hasher.update(idempotency_key.as_bytes());
    let digest = hasher.finalize();
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes)
}

/// Absent or blank means a garden-wide reminder; anything else must be a UUID.
fn parse_optional_crop_id(value: Option<&str>) -> Result<Option<Uuid>, uuid::Error> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(Uuid::parse_str)
        .transpose()
}

fn extract_idempotency_key(request: &Request) -> Option<String> {
    request
        .headers()
        .get("idempotency-key")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn is_valid_reminder_status(status: &str) -> bool {
    matches!(status, "active" | "paused" | "completed")
}

fn calculate_next_run_at(
    start_date: chrono::NaiveDate,
    cadence_days: i32,
) -> chrono::DateTime<chrono::Utc> {
    use chrono::{Datelike, Duration, TimeZone, Utc};

    let now = Utc::now();
    let mut next = Utc
        .with_ymd_and_hms(
            start_date.year(),
            start_date.month(),
            start_date.day(),
            9,
            0,
            0,
        )
        .single()
        .unwrap_or(now);

    while next < now {
        next += Duration::days(i64::from(cadence_days));
    }

    next
}

fn row_to_response(row: &Row) -> ReminderResponse {
    ReminderResponse {
        id: row.get::<_, Uuid>("id").to_string(),
        title: row.get("title"),
        reminder_type: row.get("reminder_type"),
        cadence_days: row.get("cadence_days"),
        start_date: row.get("start_date"),
        timezone: row.get("timezone"),
        status: row.get("status"),
        next_run_at: row
            .get::<_, chrono::DateTime<chrono::Utc>>("next_run_at")
            .to_rfc3339(),
        last_run_at: row
            .get::<_, Option<chrono::DateTime<chrono::Utc>>>("last_run_at")
            .map(|v| v.to_rfc3339()),
        created_at: row
            .get::<_, chrono::DateTime<chrono::Utc>>("created_at")
            .to_rfc3339(),
        grower_crop_id: row
            .get::<_, Option<Uuid>>("grower_crop_id")
            .map(|id| id.to_string()),
    }
}

fn extract_user_id(request: &Request) -> Result<Uuid, lambda_http::Error> {
    let auth = extract_auth_context(request)?;
    Uuid::parse_str(&auth.user_id).map_err(|_| lambda_http::Error::from("Invalid user ID format"))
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

fn db_error(error: &tokio_postgres::Error) -> lambda_http::Error {
    lambda_http::Error::from(format!("Database query error: {error}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn next_run_calculation_is_deterministic_and_future() {
        let start_date = chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let next = calculate_next_run_at(start_date, 7);
        assert!(next > chrono::Utc::now() - chrono::Duration::days(7));
    }

    #[test]
    fn completed_is_a_supported_reminder_action() {
        assert!(is_valid_reminder_status("completed"));
        assert!(!is_valid_reminder_status("done"));
    }

    #[test]
    fn completion_records_the_run_and_advances_the_schedule() {
        assert!(COMPLETE_REMINDER_SQL.contains("last_run_at = now()"));
        assert!(COMPLETE_REMINDER_SQL.contains("greatest(next_run_at, now())"));
        assert!(COMPLETE_REMINDER_SQL.contains("cadence_days"));
    }

    #[test]
    fn old_client_reminder_payload_without_crop_is_garden_wide() {
        let payload: CreateReminderRequest = serde_json::from_value(serde_json::json!({
            "title": "Water",
            "reminderType": "watering",
            "cadenceDays": 3,
            "startDate": "2026-07-02",
        }))
        .unwrap();
        let crop = parse_optional_crop_id(payload.grower_crop_id.as_deref()).unwrap();
        assert_eq!(crop, None);
    }

    #[test]
    fn reminder_crop_link_must_be_a_uuid() {
        let crop = Uuid::new_v4();
        let padded = format!(" {crop} ");
        assert_eq!(parse_optional_crop_id(Some(&padded)).unwrap(), Some(crop));
        assert_eq!(parse_optional_crop_id(Some("  ")).unwrap(), None);
        assert!(parse_optional_crop_id(Some("okra")).is_err());
    }

    #[test]
    fn reminder_writes_only_link_crops_the_caller_owns() {
        assert!(CREATE_REMINDER_SQL.contains("$8::uuid is null"));
        assert!(CREATE_REMINDER_SQL.contains("where id = $8::uuid and user_id = $1::uuid"));
        assert!(CREATE_REMINDER_SQL.contains("grower_crop_id"));
    }

    #[test]
    fn completion_records_the_reminder_crop_idempotently() {
        assert!(RECORD_COMPLETION_SQL.contains("select $1, id, user_id, grower_crop_id"));
        assert!(RECORD_COMPLETION_SQL.contains("on conflict (id) do nothing"));
    }

    #[test]
    fn reminder_response_exposes_the_crop_link() {
        let response = ReminderResponse {
            id: Uuid::new_v4().to_string(),
            title: "Water okra".to_string(),
            reminder_type: "watering".to_string(),
            cadence_days: 2,
            start_date: "2026-07-02".to_string(),
            timezone: "UTC".to_string(),
            status: "active".to_string(),
            next_run_at: "2026-07-04T09:00:00+00:00".to_string(),
            last_run_at: None,
            created_at: "2026-07-02T09:00:00+00:00".to_string(),
            grower_crop_id: None,
        };
        let json = serde_json::to_value(response).unwrap();
        assert!(json["growerCropId"].is_null());
        assert_eq!(json["reminderType"], "watering");
    }

    #[test]
    fn completion_id_is_stable_for_retries_and_scoped_to_the_reminder() {
        let user_id = Uuid::new_v4();
        let reminder_a = Uuid::new_v4();
        let reminder_b = Uuid::new_v4();
        assert_eq!(
            derive_completion_id(user_id, reminder_a, "retry-key"),
            derive_completion_id(user_id, reminder_a, "retry-key")
        );
        assert_ne!(
            derive_completion_id(user_id, reminder_a, "retry-key"),
            derive_completion_id(user_id, reminder_b, "retry-key")
        );
    }
}
