mod plan;
mod store;

use super::crop::{error_response, json_response};
use crate::auth;
use lambda_http::{Body, Error, Request, Response};
use plan::{Invalid, Plan, Update};
use store::Store;

fn parse(body: &Body) -> Result<Update, Invalid> {
    let bytes: &[u8] = body.as_ref();
    if bytes.len() > 4096 {
        return Err((400, "Guidance update too large"));
    }
    let update: Update =
        serde_json::from_slice(bytes).map_err(|_| (400, "Invalid guidance update"))?;
    if !update.confirmed {
        return Err((403, "Grower confirmation required"));
    }
    if update.request_id.is_nil() || !matches!(update.status.as_str(), "done" | "skipped" | "n/a") {
        return Err((400, "Invalid request ID or objective status"));
    }
    Ok(update)
}

pub async fn route(
    event: &Request,
    correlation: &str,
    path: &str,
) -> Result<Response<Body>, Error> {
    let Ok(ctx) = auth::extract_auth_context_with_fallback(event).await else {
        return error_response(401, "Authentication required");
    };
    if auth::require_grower(&ctx).is_err() {
        return error_response(403, "Grower profile required");
    }
    let plan = Plan::load()?;
    let parts = path.split('/').collect::<Vec<_>>();
    if parts.first() != Some(&plan.id.as_str()) {
        return error_response(404, "Unknown guidance plan");
    }
    let result = match parts.as_slice() {
        [_, "progress"] if event.method() == "GET" => {
            let store = Store::new(&plan, &ctx.user_id).await?;
            store.progress().await.map(Ok)
        }
        [_, "objectives", id] if event.method() == "PUT" => {
            if auth::authenticated_with_api_key(event) {
                return error_response(403, "Grower session required");
            }
            if plan.objective(id).is_none() {
                return error_response(404, "Unknown objective");
            }
            let update = match parse(event.body()) {
                Ok(u) => u,
                Err((code, message)) => return error_response(code, message),
            };
            let store = Store::new(&plan, &ctx.user_id).await?;
            store.update(id, &update, &ctx.user_id, correlation).await
        }
        [_, "progress"] | [_, "objectives", _] => return error_response(405, "Method not allowed"),
        _ => return error_response(404, "Unknown guidance route"),
    };
    match result {
        Ok(Ok(progress)) => json_response(200, &progress),
        Ok(Err((code, message))) => error_response(code, message),
        Err(error) => {
            tracing::error!(correlation_id=correlation,error=%error,"Guidance storage unavailable");
            error_response(503, "Guidance temporarily unavailable")
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests;
