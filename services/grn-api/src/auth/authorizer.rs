use aws_lambda_events::event::apigw::ApiGatewayCustomAuthorizerRequestTypeRequest;
use aws_sdk_cognitoidentityprovider::Client as CognitoClient;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use lambda_runtime::{run, service_fn, Error, LambdaEvent};
use rustls::{ClientConfig, RootCertStore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::str::FromStr;
use tokio_postgres::config::{ChannelBinding, Config};
use tokio_postgres::Client;
use tokio_postgres_rustls::MakeRustlsConnect;
use tracing::{error, info, warn};
use uuid::Uuid;

/// Prefix on every GRN API key. Used to distinguish an API key from a JWT when
/// both arrive in the `Authorization: Bearer <token>` header. Must match the
/// prefix produced by the API key handler.
const API_KEY_PREFIX: &str = "grnk_";
#[derive(Clone)]
struct AppState {
    cognito: CognitoClient,
    user_pool_id: String,
    user_pool_client_id: String,
    database_url: String,
}

#[derive(Debug, Deserialize)]
struct JwtClaims {
    #[serde(default)]
    sub: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    token_use: Option<String>,
    #[serde(default, rename = "cognito:groups")]
    cognito_groups: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "PascalCase")]
struct PolicyDocument {
    version: String,
    statement: Vec<PolicyStatement>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "PascalCase")]
struct PolicyStatement {
    action: String,
    effect: String,
    resource: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PolicyResponse {
    principal_id: String,
    policy_document: PolicyDocument,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<HashMap<String, String>>,
    /// The API Gateway key this request should be metered against.
    ///
    /// Only consulted when the API's key source is AUTHORIZER and the method
    /// requires a key; otherwise API Gateway ignores it. Returning it always
    /// means enforcement can be switched on without another authorizer change,
    /// and means the integrator never sends an `x-api-key` header — their GRN
    /// key doubles as the usage-plan key, so the plan is invisible to them.
    #[serde(skip_serializing_if = "Option::is_none")]
    usage_identifier_key: Option<String>,
}

fn install_rustls_crypto_provider() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}
#[tokio::main]
async fn main() -> Result<(), Error> {
    install_rustls_crypto_provider();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .json()
        .init();

    let user_pool_id = std::env::var("USER_POOL_ID")?;
    let user_pool_client_id = std::env::var("USER_POOL_CLIENT_ID")?;
    let database_url = std::env::var("DATABASE_URL")?;

    let config = aws_config::load_from_env().await;
    let state = AppState {
        cognito: CognitoClient::new(&config),
        user_pool_id,
        user_pool_client_id,
        database_url,
    };

    run(service_fn(
        |event: LambdaEvent<ApiGatewayCustomAuthorizerRequestTypeRequest>| {
            let state = state.clone();
            async move { handler(event.payload, &state).await }
        },
    ))
    .await
}

async fn handler(
    event: ApiGatewayCustomAuthorizerRequestTypeRequest,
    state: &AppState,
) -> Result<PolicyResponse, Error> {
    // Allow OPTIONS requests through without authentication for CORS preflight
    if event.http_method.as_ref().map(reqwest::Method::as_str) == Some("OPTIONS") {
        let api_arn = get_api_arn_pattern(event.method_arn.as_deref().unwrap_or_default());
        return Ok(generate_policy("anonymous", "Allow", &api_arn, None));
    }

    match handle_authorization(&event, state).await {
        Ok(policy) => Ok(policy),
        Err(err) => {
            error!(error = %err, "Authorization failed");
            let api_arn = get_api_arn_pattern(event.method_arn.as_deref().unwrap_or_default());
            Ok(generate_policy("user", "Deny", &api_arn, None))
        }
    }
}

async fn handle_authorization(
    event: &ApiGatewayCustomAuthorizerRequestTypeRequest,
    state: &AppState,
) -> Result<PolicyResponse, Error> {
    if is_public_route(event) {
        let api_arn = get_api_arn_pattern(event.method_arn.as_deref().unwrap_or_default());
        return Ok(generate_policy("anonymous", "Allow", &api_arn, None));
    }

    let auth_header = get_authorization_header(event).ok_or("No Authorization header provided")?;

    if !auth_header.starts_with("Bearer ") {
        return Err("Invalid authorization header format".into());
    }

    let token = auth_header.trim_start_matches("Bearer ");

    // API keys and JWTs both travel in the Authorization header; the key prefix
    // tells them apart. That keeps Authorization the only identity source.
    if looks_like_api_key(token) {
        handle_api_key_auth(token, event, state).await
    } else {
        handle_jwt_auth(token, event, state).await
    }
}

fn looks_like_api_key(token: &str) -> bool {
    token.starts_with(API_KEY_PREFIX)
}

async fn handle_api_key_auth(
    token: &str,
    event: &ApiGatewayCustomAuthorizerRequestTypeRequest,
    state: &AppState,
) -> Result<PolicyResponse, Error> {
    let key_hash = sha256_hex(token);

    let client = connect_db(&state.database_url)
        .await
        .ok_or("Database unavailable for API key authorization")?;

    let row = client
        .query_opt(
            "select ak.id, ak.user_id, ak.aws_api_key_id, u.user_type, u.tier,
                    u.email::text as email
               from api_keys ak
               join users u on u.id = ak.user_id
              where ak.key_hash = $1
                and ak.revoked_at is null
                and u.deleted_at is null",
            &[&key_hash],
        )
        .await
        .map_err(|err| format!("API key lookup failed: {err}"))?
        .ok_or("Invalid or revoked API key")?;

    let key_id: Uuid = row.get("id");
    let user_id: Uuid = row.get("user_id");
    let user_type = row
        .get::<_, Option<String>>("user_type")
        .and_then(|raw| normalize_user_type(&raw));
    let tier = normalize_db_tier(row.get("tier"));
    let email = row.get::<_, Option<String>>("email");
    let aws_api_key_id = row.get::<_, Option<String>>("aws_api_key_id");

    // Best-effort last-used tracking; a failure here must not block auth.
    if let Err(err) = client
        .execute(
            "update api_keys set last_used_at = now() where id = $1",
            &[&key_id],
        )
        .await
    {
        warn!(error = %err, api_key_id = %key_id, "Failed to update api key last_used_at");
    }

    let principal_id = user_id.to_string();
    let api_arn = get_api_arn_pattern(event.method_arn.as_deref().unwrap_or_default());
    let context = build_context([
        ("userId", Some(principal_id.clone())),
        ("userType", user_type),
        ("email", email),
        ("tier", Some(tier)),
        ("isAdmin", Some("false".to_string())),
        ("authMethod", Some("api_key".to_string())),
    ]);

    Ok(generate_policy_with_usage_key(
        &principal_id,
        "Allow",
        &api_arn,
        context,
        api_key_usage_identifier(aws_api_key_id.as_deref(), key_hash, first_party_usage_key()),
    ))
}

/// Which usage plan an API key caller is metered against.
///
/// A key provisioned through the approval flow has an API Gateway key behind
/// it whose *value* is this same hash, so returning the hash puts the caller on
/// the integration plan with no extra lookup and no second secret at rest.
///
/// Keys predating that flow — the self-serve keys from migration 0038 — have no
/// API Gateway key at all. Returning their hash would hand API Gateway an
/// identifier it cannot resolve, and once enforcement is on that is a 403 for
/// every grandfathered integration. They fall back to the first-party key
/// instead, so they keep working until they are reissued.
fn api_key_usage_identifier(
    aws_api_key_id: Option<&str>,
    key_hash: String,
    first_party: Option<String>,
) -> Option<String> {
    if aws_api_key_id.is_some_and(|id| !id.trim().is_empty()) {
        Some(key_hash)
    } else {
        first_party
    }
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

fn get_authorization_header(
    event: &ApiGatewayCustomAuthorizerRequestTypeRequest,
) -> Option<String> {
    event
        .headers
        .get("authorization")
        .or_else(|| event.headers.get("Authorization"))
        .and_then(|value| value.to_str().ok())
        .map(ToString::to_string)
}

async fn handle_jwt_auth(
    token: &str,
    event: &ApiGatewayCustomAuthorizerRequestTypeRequest,
    state: &AppState,
) -> Result<PolicyResponse, Error> {
    let claims = verify_jwt(token, &state.user_pool_id, &state.user_pool_client_id).await?;
    let user_info = get_user_attributes(token, &state.cognito).await;

    let principal_id = user_info
        .get("sub")
        .cloned()
        .or_else(|| claims.sub.clone())
        .ok_or("Missing sub claim")?;

    let principal_uuid = Uuid::parse_str(&principal_id).map_err(|_| "Invalid sub claim format")?;
    let principal_id = principal_uuid.to_string();

    let db_user = load_db_user(&state.database_url, &principal_uuid).await;

    let api_arn = get_api_arn_pattern(event.method_arn.as_deref().unwrap_or_default());
    let context = jwt_context(&principal_id, &claims, &user_info, db_user);

    Ok(generate_policy(&principal_id, "Allow", &api_arn, context))
}

/// The context handlers receive for a Cognito-authenticated caller.
///
/// Cognito supplies identity and admin membership. User type and tier come only
/// from `db_user`, whatever groups the token or the Cognito profile lists.
fn jwt_context(
    principal_id: &str,
    claims: &JwtClaims,
    user_info: &HashMap<String, String>,
    db_user: DbUser,
) -> Option<HashMap<String, String>> {
    let is_admin = user_info.get("cognito:groups").map_or_else(
        || {
            claims
                .cognito_groups
                .iter()
                .any(|group| group.eq_ignore_ascii_case("admin"))
        },
        |groups| {
            groups
                .split(',')
                .map(str::trim)
                .any(|group| group.eq_ignore_ascii_case("admin"))
        },
    );

    build_context([
        ("userId", Some(principal_id.to_string())),
        ("userType", db_user.user_type),
        ("email", user_info.get("email").cloned()),
        ("firstName", user_info.get("given_name").cloned()),
        ("lastName", user_info.get("family_name").cloned()),
        ("tier", Some(db_user.tier)),
        (
            "isAdmin",
            Some(if is_admin { "true" } else { "false" }.to_string()),
        ),
    ])
}

/// Whether this request is one of the routes that needs no token.
///
/// This is now a backstop rather than the live gate. The three public reads
/// have their own API Gateway resources with no authorizer attached, so they
/// never reach this function — which is the point: the shared authorizer
/// declares Authorization as an identity source, and API Gateway answers 401
/// without invoking it when that header is absent, so an allow-list here could
/// never serve a signed-out visitor.
///
/// It is kept so that moving one of those paths back onto `/{proxy+}` degrades
/// to "authenticated callers can still read it" rather than to a hard denial.
fn is_public_route(event: &ApiGatewayCustomAuthorizerRequestTypeRequest) -> bool {
    let method = request_method(event);
    let path = request_path(event);
    let public = method.as_deref() == Some("GET") && is_public_get_path(&path);

    // Public routes are being denied in deployed environments while this same
    // check passes against the documented event shape in tests, so record what
    // the authorizer actually resolved. Authorizer results are not cached, so
    // this runs on every request that reaches the authorizer.
    info!(
        method = method.as_deref().unwrap_or("<none>"),
        path = path.as_str(),
        event_path = event.path.as_deref().unwrap_or("<none>"),
        method_arn = event.method_arn.as_deref().unwrap_or("<none>"),
        resource = event.resource.as_deref().unwrap_or("<none>"),
        public,
        "Resolved route for authorization"
    );

    public
}

/// The request method, preferring the event's own field.
///
/// Falls back to the method ARN, which always carries it. A missing field
/// should not silently turn a public GET into a denial.
fn request_method(event: &ApiGatewayCustomAuthorizerRequestTypeRequest) -> Option<String> {
    event
        .http_method
        .as_ref()
        .map(|method| reqwest::Method::as_str(method).to_string())
        .or_else(|| method_arn_parts(event.method_arn.as_deref()?).map(|(method, _)| method))
}

/// The request path, preferring the event's own field.
///
/// Same reasoning as `request_method`: the method ARN is the second source.
fn request_path(event: &ApiGatewayCustomAuthorizerRequestTypeRequest) -> String {
    let from_event = event
        .path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty());

    if let Some(path) = from_event {
        return path.to_string();
    }

    event
        .method_arn
        .as_deref()
        .and_then(method_arn_parts)
        .map_or_else(String::new, |(_, path)| path)
}

/// Split `arn:…:api-id/stage/METHOD/resource/path` into its method and path.
///
/// Everything after the method is the path, rejoined, so a resource with
/// slashes in it survives.
fn method_arn_parts(method_arn: &str) -> Option<(String, String)> {
    let mut parts = method_arn.split('/');
    let _api = parts.next()?;
    let _stage = parts.next()?;
    let method = parts.next()?;

    let path: Vec<&str> = parts.collect();
    if method.is_empty() {
        return None;
    }

    Some((method.to_string(), format!("/{}", path.join("/"))))
}

fn is_public_get_path(path: &str) -> bool {
    // The authorizer sees the raw request path: direct execute-api calls may
    // carry the `/api` stage, and requests through the shared custom domain
    // (api.<domain>/grn/...) carry the `grn` base path, which API Gateway
    // does not strip for REST proxy events. Remove both before matching the
    // allow-list.
    let path = strip_path_prefix(strip_path_prefix(path, "/api"), "/grn");

    path == "/catalog/crops"
        || (path.starts_with("/catalog/crops/") && path.ends_with("/varieties"))
        // Read-only shared-garden views are addressed by an unguessable
        // token; the handler returns a privacy-trimmed payload and a
        // constant 404 for unknown or revoked tokens.
        || path.starts_with("/gardens/")
}

fn strip_path_prefix<'a>(path: &'a str, prefix: &str) -> &'a str {
    if path == prefix {
        return "/";
    }
    path.strip_prefix(prefix)
        .filter(|stripped| stripped.starts_with('/'))
        .unwrap_or(path)
}

async fn get_user_attributes(
    access_token: &str,
    client: &CognitoClient,
) -> HashMap<String, String> {
    match client.get_user().access_token(access_token).send().await {
        Ok(response) => response
            .user_attributes
            .into_iter()
            .filter_map(|attr| attr.value.map(|value| (attr.name, value)))
            .collect(),
        Err(err) => {
            error!(error = %err, "Error fetching user attributes");
            HashMap::new()
        }
    }
}

/// Open a one-shot Postgres connection for the authorizer. Returns None on any
/// failure (logged) so callers can degrade gracefully. Shared by the JWT user
/// lookup and API key authorization paths.
async fn connect_db(database_url: &str) -> Option<Client> {
    let mut config = match Config::from_str(database_url) {
        Ok(config) => config,
        Err(err) => {
            error!(error = %err, "Invalid DATABASE_URL in authorizer");
            return None;
        }
    };

    if matches!(config.get_channel_binding(), ChannelBinding::Require) {
        warn!(
            "DATABASE_URL requested channel_binding=require; downgrading to prefer in authorizer"
        );
        config.channel_binding(ChannelBinding::Prefer);
    }

    let cert_result = rustls_native_certs::load_native_certs();
    if !cert_result.errors.is_empty() {
        error!(
            error_count = cert_result.errors.len(),
            "Errors occurred while loading native root certificates for authorizer db connection"
        );
    }

    let mut root_store = RootCertStore::empty();
    let (added, _) = root_store.add_parsable_certificates(cert_result.certs);
    if added == 0 {
        error!("No native root certificates available for authorizer db connection");
        return None;
    }

    let tls_config = ClientConfig::builder()
        .with_root_certificates(root_store)
        .with_no_client_auth();
    let tls = MakeRustlsConnect::new(tls_config);

    let (client, connection) = match config.connect(tls).await {
        Ok(parts) => parts,
        Err(err) => {
            error!(
                error = %err,
                error_debug = ?err,
                "Failed to connect to database in authorizer"
            );
            return None;
        }
    };

    tokio::spawn(async move {
        if let Err(err) = connection.await {
            error!(error = %err, error_debug = ?err, "Postgres connection error in authorizer");
        }
    });

    Some(client)
}

/// What the authorizer takes from the caller's `users` row.
#[derive(Debug, PartialEq, Eq)]
struct DbUser {
    user_type: Option<String>,
    tier: String,
}

impl DbUser {
    fn from_columns(user_type: Option<&str>, tier: Option<&str>) -> Self {
        Self {
            user_type: user_type.and_then(normalize_user_type),
            tier: normalize_db_tier(tier),
        }
    }
}

/// Read the caller's user type and tier from the database.
///
/// This runs on every authorization and keeps nothing between calls, so a tier
/// written by the Stripe webhook applies to the caller's next request. With no
/// active row, or no reachable database, the caller is still authorized, on the
/// free tier. Cognito is never consulted for a tier, not even as a fallback.
async fn load_db_user(database_url: &str, user_id: &Uuid) -> DbUser {
    match connect_db(database_url).await {
        Some(client) => query_db_user(&client, user_id).await,
        None => DbUser::from_columns(None, None),
    }
}

async fn query_db_user(client: &Client, user_id: &Uuid) -> DbUser {
    match client
        .query_opt(
            "select user_type, tier from users where id = $1 and deleted_at is null",
            &[user_id],
        )
        .await
    {
        Ok(Some(row)) => DbUser::from_columns(row.get("user_type"), row.get("tier")),
        Ok(None) => DbUser::from_columns(None, None),
        Err(err) => {
            error!(
                error = %err,
                user_id = %user_id,
                "Failed to query user from database; authorizing on the free tier"
            );
            DbUser::from_columns(None, None)
        }
    }
}

/// Map a stored `users.tier` value to a tier label.
///
/// The match is exact on purpose. A value that is missing, unknown, or only
/// looks like a paid label (`"Pro"`, `" pro"`) must never unlock paid features.
pub(crate) fn normalize_db_tier(raw: Option<&str>) -> String {
    let tier = match raw {
        Some("pro") => "pro",
        Some("supporter") => "supporter",
        _ => "free",
    };
    tier.to_string()
}

fn normalize_user_type(value: &str) -> Option<String> {
    match value.to_lowercase().as_str() {
        "grower" => Some("grower".to_string()),
        _ => None,
    }
}

async fn verify_jwt(token: &str, user_pool_id: &str, client_id: &str) -> Result<JwtClaims, Error> {
    let jwks = fetch_jwks(user_pool_id).await?;
    let header = decode_header(token)?;
    let kid = header.kid.ok_or("Missing kid")?;

    let jwk = jwks
        .keys
        .into_iter()
        .find(|key| key.common.key_id.as_deref() == Some(&kid))
        .ok_or("Matching JWK not found")?;

    let decoding_key = DecodingKey::from_jwk(&jwk)?;
    let mut validation = Validation::new(Algorithm::RS256);
    validation.validate_exp = true;
    validation.set_issuer(&[issuer_for_pool(user_pool_id)?]);

    let token_data = decode::<JwtClaims>(token, &decoding_key, &validation)?;

    if token_data
        .claims
        .token_use
        .as_deref()
        .filter(|value| *value == "access")
        .is_none()
    {
        return Err("Invalid token_use claim".into());
    }

    if token_data
        .claims
        .client_id
        .as_deref()
        .filter(|value| *value == client_id)
        .is_none()
    {
        return Err("Invalid client_id claim".into());
    }

    Ok(token_data.claims)
}

fn issuer_for_pool(user_pool_id: &str) -> Result<String, Error> {
    let region = user_pool_id
        .split('_')
        .next()
        .ok_or("Invalid USER_POOL_ID")?;
    Ok(format!(
        "https://cognito-idp.{region}.amazonaws.com/{user_pool_id}"
    ))
}

#[derive(Debug, Deserialize)]
struct JwkSet {
    keys: Vec<jsonwebtoken::jwk::Jwk>,
}

async fn fetch_jwks(user_pool_id: &str) -> Result<JwkSet, Error> {
    let region = user_pool_id
        .split('_')
        .next()
        .ok_or("Invalid USER_POOL_ID")?;
    let url =
        format!("https://cognito-idp.{region}.amazonaws.com/{user_pool_id}/.well-known/jwks.json");
    let response = reqwest::get(url).await?.error_for_status()?;
    let jwks = response.json::<JwkSet>().await?;
    Ok(jwks)
}

fn build_context<const N: usize>(
    entries: [(&'static str, Option<String>); N],
) -> Option<HashMap<String, String>> {
    let mut context = HashMap::new();
    for (key, value) in entries {
        if let Some(value) = value {
            context.insert(key.to_string(), value);
        }
    }

    if context.is_empty() {
        None
    } else {
        Some(context)
    }
}

fn generate_policy(
    principal_id: &str,
    effect: &str,
    resource: &str,
    context: Option<HashMap<String, String>>,
) -> PolicyResponse {
    generate_policy_with_usage_key(
        principal_id,
        effect,
        resource,
        context,
        first_party_usage_key(),
    )
}

/// The shared key every first-party caller (the web app, signed in with
/// Cognito) is metered against. Without it, switching enforcement on would
/// reject browser traffic, which carries no API key of its own.
fn first_party_usage_key() -> Option<String> {
    std::env::var("FIRST_PARTY_API_KEY_VALUE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn generate_policy_with_usage_key(
    principal_id: &str,
    effect: &str,
    resource: &str,
    context: Option<HashMap<String, String>>,
    usage_identifier_key: Option<String>,
) -> PolicyResponse {
    PolicyResponse {
        principal_id: principal_id.to_string(),
        policy_document: PolicyDocument {
            version: "2012-10-17".to_string(),
            statement: vec![PolicyStatement {
                action: "execute-api:Invoke".to_string(),
                effect: effect.to_string(),
                resource: resource.to_string(),
            }],
        },
        context: if effect == "Allow" { context } else { None },
        usage_identifier_key: if effect == "Allow" {
            usage_identifier_key
        } else {
            None
        },
    }
}

fn get_api_arn_pattern(method_arn: &str) -> String {
    let mut parts = method_arn.split('/');
    let first = parts.next();
    let second = parts.next();
    match (first, second) {
        (Some(part1), Some(part2)) => format!("{part1}/{part2}/*/*"),
        _ => method_arn.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_key_prefix_is_recognized() {
        assert!(looks_like_api_key("grnk_abc123"));
        assert!(!looks_like_api_key(
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig"
        ));
        assert!(!looks_like_api_key(""));
        assert!(!looks_like_api_key("grnkabc"));
    }

    #[test]
    fn sha256_hex_is_stable_and_lowercase_hex() {
        let a = sha256_hex("grnk_sample");
        let b = sha256_hex("grnk_sample");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
        assert!(a
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(sha256_hex("grnk_a"), sha256_hex("grnk_b"));
    }

    #[test]
    fn get_api_arn_pattern_expands_resource() {
        let arn = "arn:aws:execute-api:us-east-1:123456789012:apiId/prod/GET/resource";
        assert_eq!(
            get_api_arn_pattern(arn),
            "arn:aws:execute-api:us-east-1:123456789012:apiId/prod/*/*"
        );
    }

    #[test]
    fn get_api_arn_pattern_returns_input_when_short() {
        let arn = "invalid";
        assert_eq!(get_api_arn_pattern(arn), arn);
    }

    #[test]
    fn normalize_db_tier_keeps_known_labels() {
        assert_eq!(normalize_db_tier(Some("pro")), "pro");
        assert_eq!(normalize_db_tier(Some("supporter")), "supporter");
        assert_eq!(normalize_db_tier(Some("free")), "free");
    }

    #[test]
    fn normalize_db_tier_treats_a_missing_value_as_free() {
        assert_eq!(normalize_db_tier(None), "free");
    }

    /// Nothing that merely resembles a paid label may unlock one.
    #[test]
    fn normalize_db_tier_treats_unknown_values_as_free() {
        for raw in [
            "",
            "premium",
            "Pro",
            "PRO",
            "Supporter",
            " pro",
            "pro ",
            "pro\n",
            "pro-tier",
            "supporter-tier",
        ] {
            assert_eq!(normalize_db_tier(Some(raw)), "free", "{raw:?}");
        }
    }

    /// The handler context for a caller whose token lists `groups` and whose
    /// `users` row holds `db_tier`.
    fn context_for(groups: &[&str], db_tier: Option<&str>) -> HashMap<String, String> {
        let claims = JwtClaims {
            sub: None,
            client_id: None,
            token_use: None,
            cognito_groups: groups.iter().map(|group| (*group).to_string()).collect(),
        };

        jwt_context(
            "user-1",
            &claims,
            &HashMap::new(),
            DbUser::from_columns(Some("grower"), db_tier),
        )
        .unwrap_or_default()
    }

    /// Cognito still has tier groups, and a token keeps the ones it was issued
    /// with. An upgrade and a downgrade must both apply without a new token.
    #[test]
    fn database_tier_wins_over_cognito_groups() {
        let cases: [(&[&str], &str); 4] = [
            (&["free-tier"], "pro"),
            (&["pro-tier"], "free"),
            (&["free-tier", "pro-tier"], "supporter"),
            (&[], "pro"),
        ];

        for (groups, db_tier) in cases {
            let context = context_for(groups, Some(db_tier));
            assert_eq!(
                context.get("tier").map(String::as_str),
                Some(db_tier),
                "{groups:?}"
            );
        }
    }

    #[test]
    fn missing_database_tier_does_not_fall_back_to_cognito_groups() {
        let context = context_for(&["pro-tier"], None);
        assert_eq!(context.get("tier").map(String::as_str), Some("free"));
    }

    #[test]
    fn admin_still_comes_from_cognito_groups() {
        let admin = context_for(&["Admin"], Some("free"));
        assert_eq!(admin.get("isAdmin").map(String::as_str), Some("true"));

        let grower = context_for(&["pro-tier"], Some("pro"));
        assert_eq!(grower.get("isAdmin").map(String::as_str), Some("false"));
    }

    /// A database outage must neither lock callers out nor leave them on a paid
    /// tier: the lookup answers, and it answers free.
    #[tokio::test]
    async fn unreachable_database_resolves_to_the_free_tier() {
        assert_eq!(
            load_db_user("not-a-database-url", &Uuid::nil()).await,
            DbUser {
                user_type: None,
                tier: "free".to_string(),
            }
        );
    }

    /// Each lookup has to see the tier as it is stored at that moment, which is
    /// what lets a webhook's write reach the caller's next request.
    ///
    /// CI points `DATABASE_URL` at a migrated Postgres. Without one there is
    /// nothing to check. The row lives in a transaction that is rolled back.
    #[tokio::test]
    async fn tier_changes_reach_the_very_next_lookup() -> Result<(), Error> {
        let Ok(database_url) = std::env::var("DATABASE_URL") else {
            return Ok(());
        };
        install_rustls_crypto_provider();
        let client = connect_db(&database_url)
            .await
            .ok_or("DATABASE_URL is set but the database is unavailable")?;
        let user_id = Uuid::new_v4();

        client.batch_execute("begin").await?;
        assert_eq!(query_db_user(&client, &user_id).await.tier, "free");

        client
            .execute("insert into users (id) values ($1)", &[&user_id])
            .await?;
        for tier in ["pro", "free", "supporter", "pro"] {
            client
                .execute(
                    "update users set tier = $2 where id = $1",
                    &[&user_id, &tier],
                )
                .await?;
            assert_eq!(query_db_user(&client, &user_id).await.tier, tier);
        }

        client
            .execute(
                "update users set deleted_at = now() where id = $1",
                &[&user_id],
            )
            .await?;
        assert_eq!(query_db_user(&client, &user_id).await.tier, "free");

        client.batch_execute("rollback").await?;
        Ok(())
    }

    #[test]
    fn normalize_user_type_accepts_supported_values_case_insensitive() {
        assert_eq!(normalize_user_type("grower"), Some("grower".to_string()));
        assert_eq!(normalize_user_type("Grower"), Some("grower".to_string()));
        assert_eq!(normalize_user_type("GROWER"), Some("grower".to_string()));
    }

    #[test]
    fn normalize_user_type_rejects_unsupported_values() {
        assert_eq!(normalize_user_type(""), None);
        assert_eq!(normalize_user_type("free"), None);
        assert_eq!(normalize_user_type("gatherer"), None);
    }

    /// Regression guard: requests through the shared custom domain
    /// (api.<domain>/grn/...) keep the `grn` base path in the authorizer
    /// event path, so public routes used to fall through to a Deny.
    #[test]
    fn public_get_paths_match_through_stage_and_base_path_prefixes() {
        for path in [
            "/catalog/crops",
            "/api/catalog/crops",
            "/grn/catalog/crops",
            "/api/grn/catalog/crops",
        ] {
            assert!(is_public_get_path(path), "{path} should be public");
        }

        assert!(is_public_get_path("/api/grn/catalog/crops/123/varieties"));
        assert!(is_public_get_path("/catalog/crops/123/varieties"));
        assert!(is_public_get_path("/grn/gardens/some-token"));
        assert!(is_public_get_path("/api/gardens/some-token"));
    }

    /// The unit tests below cover `is_public_get_path` on strings, but the
    /// gate that actually runs reads `path` and `httpMethod` off the event. If
    /// either does not land where it is expected, every public route silently
    /// falls through to the authenticated branch and is denied.
    #[test]
    fn is_public_route_matches_a_real_request_authorizer_event() {
        let payload = serde_json::json!({
            "type": "REQUEST",
            "methodArn": "arn:aws:execute-api:us-east-1:111122223333:abc123/api/GET/catalog/crops",
            "resource": "/{proxy+}",
            "path": "/catalog/crops",
            "httpMethod": "GET",
            "headers": { "Authorization": "Bearer anything" },
            "multiValueHeaders": {},
            "queryStringParameters": {},
            "multiValueQueryStringParameters": {},
            "pathParameters": { "proxy": "catalog/crops" },
            "stageVariables": {},
            "requestContext": {
                "path": "/api/catalog/crops",
                "accountId": "111122223333",
                "resourceId": "abc123",
                "stage": "api",
                "requestId": "test-request",
                "resourcePath": "/{proxy+}",
                "httpMethod": "GET",
                "apiId": "abc123"
            }
        });

        let event: ApiGatewayCustomAuthorizerRequestTypeRequest =
            serde_json::from_value(payload).unwrap_or_default();

        assert_eq!(event.path.as_deref(), Some("/catalog/crops"));
        assert_eq!(
            event.http_method.as_ref().map(reqwest::Method::as_str),
            Some("GET")
        );
        assert!(
            is_public_route(&event),
            "the public catalog must not require a token"
        );
    }

    /// If the event ever arrives without `path` or `httpMethod`, the method ARN
    /// still carries both — and a public GET must not become a denial just
    /// because a field went missing.
    #[test]
    fn public_route_resolves_from_the_method_arn_when_fields_are_absent() {
        let event = ApiGatewayCustomAuthorizerRequestTypeRequest {
            method_arn: Some(
                "arn:aws:execute-api:us-east-1:111122223333:abc123/api/GET/catalog/crops"
                    .to_string(),
            ),
            ..Default::default()
        };

        assert_eq!(request_method(&event).as_deref(), Some("GET"));
        assert_eq!(request_path(&event), "/catalog/crops");
        assert!(is_public_route(&event));
    }

    #[test]
    fn method_arn_parts_keeps_slashes_in_the_resource_path() {
        assert_eq!(
            method_arn_parts(
                "arn:aws:execute-api:us-east-1:1:abc/api/GET/catalog/crops/9/varieties"
            ),
            Some(("GET".to_string(), "/catalog/crops/9/varieties".to_string()))
        );
        assert_eq!(method_arn_parts("not-an-arn"), None);
    }

    /// The event's own field still wins when it is present.
    #[test]
    fn event_path_takes_precedence_over_the_method_arn() {
        let event = ApiGatewayCustomAuthorizerRequestTypeRequest {
            path: Some("/me".to_string()),
            method_arn: Some(
                "arn:aws:execute-api:us-east-1:1:abc/api/GET/catalog/crops".to_string(),
            ),
            ..Default::default()
        };

        assert_eq!(request_path(&event), "/me");
        assert!(!is_public_route(&event));
    }

    #[test]
    fn non_public_paths_stay_guarded() {
        assert!(!is_public_get_path("/me"));
        assert!(!is_public_get_path("/api/grn/me"));
        assert!(!is_public_get_path("/grn/beds"));
        assert!(!is_public_get_path("/grnxyz/catalog/crops"));
        assert!(!is_public_get_path("/catalog/crops/123"));
        assert!(!is_public_get_path("/gardens"));
    }

    /// `/garden` is the owner's private canvas and `/gardens/{token}` is the
    /// public share view — one character apart. Loosening the public prefix to
    /// `/garden` would expose every grower's unshared garden, so pin both.
    #[test]
    fn private_garden_canvas_is_not_confused_with_the_public_share_view() {
        assert!(!is_public_get_path("/garden"));
        assert!(!is_public_get_path("/garden/share"));
        assert!(!is_public_get_path("/api/grn/garden"));
        assert!(is_public_get_path(
            "/gardens/0123456789abcdef0123456789abcdef"
        ));
    }

    /// A key issued through the approval flow meters against its own API
    /// Gateway key, whose value is this hash.
    #[test]
    fn provisioned_keys_meter_against_themselves() {
        assert_eq!(
            api_key_usage_identifier(
                Some("agw-key-1"),
                "hash-1".to_string(),
                Some("first-party".to_string())
            ),
            Some("hash-1".to_string())
        );
    }

    /// Self-serve keys predating migration 0041 have no API Gateway key. Their
    /// hash resolves to nothing, so with enforcement on they would 403; the
    /// first-party key keeps them working until they are reissued.
    #[test]
    fn legacy_keys_fall_back_to_the_first_party_plan() {
        for legacy in [None, Some(""), Some("   ")] {
            assert_eq!(
                api_key_usage_identifier(
                    legacy,
                    "hash-1".to_string(),
                    Some("first-party".to_string())
                ),
                Some("first-party".to_string()),
                "{legacy:?}"
            );
        }
    }

    #[test]
    fn legacy_keys_carry_no_identifier_when_first_party_is_unset() {
        assert_eq!(
            api_key_usage_identifier(None, "hash-1".to_string(), None),
            None
        );
    }

    /// A denied caller must never be handed a usage identifier: it would let a
    /// rejected request draw down someone else's plan.
    #[test]
    fn deny_carries_no_usage_identifier() {
        let policy = generate_policy_with_usage_key(
            "user",
            "Deny",
            "arn:aws:execute-api:us-east-1:1:abc/api/*/*",
            None,
            Some("first-party-key".to_string()),
        );

        assert!(policy.usage_identifier_key.is_none());
    }

    #[test]
    fn allow_carries_the_usage_identifier_it_was_given() {
        let policy = generate_policy_with_usage_key(
            "user",
            "Allow",
            "arn:aws:execute-api:us-east-1:1:abc/api/*/*",
            None,
            Some("first-party-key".to_string()),
        );

        assert_eq!(
            policy.usage_identifier_key.as_deref(),
            Some("first-party-key")
        );
    }

    /// The field is skipped entirely when absent. API Gateway rejects a null
    /// `usageIdentifierKey` on a key-required method, so an unconfigured
    /// environment has to look like it said nothing at all.
    #[test]
    fn missing_usage_identifier_is_omitted_from_the_payload() {
        let policy = generate_policy_with_usage_key(
            "user",
            "Allow",
            "arn:aws:execute-api:us-east-1:1:abc/api/*/*",
            None,
            None,
        );
        let json = serde_json::to_string(&policy).unwrap_or_default();

        assert!(!json.contains("usageIdentifierKey"), "{json}");
    }
}
