use super::{Actor, Policy, SessionInfo, User, digest};
use crate::bootstrap::AppState;
use crate::http::error::ApiError;
use argon2::{Argon2, PasswordHash, PasswordVerifier};
use axum::{
    Extension, Json,
    extract::{ConnectInfo, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;
use uuid::Uuid;

pub(crate) const REFRESH_COOKIE_NAME: &str = "mc_refresh";
const REFRESH_COOKIE_PATH: &str = "/api/v1/auth";

// Unknown accounts still pay the password-verification cost.
const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$MDEyMzQ1Njc4OWFiY2RlZg$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

pub(crate) struct LoginLimits {
    attempts: Mutex<(Instant, HashMap<IpAddr, u16>)>,
    workers: Arc<Semaphore>,
}

impl Default for LoginLimits {
    fn default() -> Self {
        Self {
            attempts: Mutex::new((Instant::now(), HashMap::new())),
            workers: Arc::new(Semaphore::new(4)),
        }
    }
}

impl LoginLimits {
    pub(super) fn check(&self, peer: IpAddr) -> Result<(), ApiError> {
        let mut window = self.attempts.lock().map_err(|_| ApiError::UNAVAILABLE)?;
        if window.0.elapsed() >= Duration::from_secs(60) {
            window.0 = Instant::now();
            window.1.clear();
        }
        let count = window.1.entry(peer).or_default();
        if *count >= 20 {
            return Err(ApiError::RATE);
        }
        *count += 1;
        Ok(())
    }
    pub(super) fn worker(&self) -> Result<tokio::sync::OwnedSemaphorePermit, ApiError> {
        self.workers
            .clone()
            .try_acquire_owned()
            .map_err(|_| ApiError::RATE)
    }
}

fn generate_random_token() -> Result<String, ApiError> {
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(|_| ApiError::UNAVAILABLE)?;
    Ok(hex::encode(secret))
}

fn build_refresh_cookie(token: &str, max_age_seconds: i64, secure: bool) -> HeaderValue {
    let secure_attr = if secure { "; Secure" } else { "" };
    let value = format!(
        "{REFRESH_COOKIE_NAME}={token}; HttpOnly; SameSite=Strict; Path={REFRESH_COOKIE_PATH}; Max-Age={}{secure_attr}",
        max_age_seconds.max(0)
    );
    HeaderValue::from_str(&value).expect("hex refresh cookie is valid ASCII")
}

pub(crate) fn clear_refresh_cookie(secure: bool) -> HeaderValue {
    build_refresh_cookie("", 0, secure)
}

fn extract_refresh_cookie(headers: &HeaderMap) -> Option<String> {
    for raw_header in headers.get_all(header::COOKIE) {
        let Ok(cookie_str) = raw_header.to_str() else {
            continue;
        };
        for pair in cookie_str.split(';') {
            let trimmed = pair.trim();
            if let Some((name, value)) = trimmed.split_once('=')
                && name.trim() == REFRESH_COOKIE_NAME
            {
                let token = value.trim();
                if token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Some(token.to_ascii_lowercase());
                }
                return None;
            }
        }
    }
    None
}

fn verify_csrf_for_refresh(
    headers: &HeaderMap,
    allowed_origins: &[String],
) -> Result<(), ApiError> {
    let x_requested_with = headers
        .get("x-requested-with")
        .and_then(|v| v.to_str().ok())
        .map(str::trim);
    if !x_requested_with.is_some_and(|v| v.eq_ignore_ascii_case("fetch")) {
        return Err(ApiError(StatusCode::FORBIDDEN, "CSRF_REJECTED", &[]));
    }

    let origin_header = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    let origin_allowlisted = origin_header.is_some_and(|origin| {
        let normalized = origin.trim().trim_end_matches('/');
        allowed_origins
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(normalized))
    });

    if let Some(sec_fetch_site) = headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
    {
        let allowed_fetch_site = sec_fetch_site.eq_ignore_ascii_case("same-origin")
            || sec_fetch_site.eq_ignore_ascii_case("none")
            || (sec_fetch_site.eq_ignore_ascii_case("cross-site") && origin_allowlisted)
            || (sec_fetch_site.eq_ignore_ascii_case("same-site") && origin_allowlisted);
        if !allowed_fetch_site {
            return Err(ApiError(StatusCode::FORBIDDEN, "CSRF_REJECTED", &[]));
        }
    }

    if let Some(origin) = origin_header {
        let same_host = origin.parse::<Uri>().ok().is_some_and(|uri| {
            matches!(uri.scheme_str(), Some("http" | "https"))
                && uri.path() == "/"
                && uri.query().is_none()
                && headers
                    .get(header::HOST)
                    .and_then(|h| h.to_str().ok())
                    .zip(uri.authority())
                    .is_some_and(|(host, authority)| host.eq_ignore_ascii_case(authority.as_str()))
        });
        if !same_host && !origin_allowlisted {
            return Err(ApiError(StatusCode::FORBIDDEN, "CSRF_REJECTED", &[]));
        }
    }

    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LoginInput {
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
}

#[derive(FromRow)]
struct Credentials {
    id: i64,
    password_hash: String,
}

#[derive(FromRow)]
struct RefreshRow {
    id: i64,
    family_id: Uuid,
    user_id: i64,
    replaced_by_id: Option<i64>,
    expires_at: chrono::DateTime<chrono::Utc>,
    revoked_at: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    access_token: String,
    token_type: &'static str,
    #[serde(flatten)]
    info: SessionInfo,
}

fn response_with_cookie(
    status: StatusCode,
    body: impl IntoResponse,
    cookie: HeaderValue,
) -> Response {
    let mut response = (status, body).into_response();
    response.headers_mut().append(header::SET_COOKIE, cookie);
    response
}

fn auth_error_clearing_cookie(secure: bool) -> Response {
    let mut response = ApiError::AUTH.into_response();
    response
        .headers_mut()
        .append(header::SET_COOKIE, clear_refresh_cookie(secure));
    response
}

pub(crate) async fn login(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    input: Result<Json<serde_json::Value>, JsonRejection>,
) -> Result<(HeaderMap, Json<Session>), ApiError> {
    let peer_ip = connect_info
        .map(|Extension(ci)| ci.0.ip())
        .or(state.rate_limiters.fallback_ip);
    if let Some(ip) = peer_ip {
        state.login_limits.check(ip)?;
    }
    let Json(input) = input.map_err(|e| match e.status() {
        StatusCode::UNPROCESSABLE_ENTITY => ApiError::INVALID,
        StatusCode::PAYLOAD_TOO_LARGE => {
            ApiError(StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", &[])
        }
        _ => ApiError(StatusCode::BAD_REQUEST, "MALFORMED_REQUEST", &[]),
    })?;
    if !input.is_object() {
        return Err(ApiError::INVALID);
    }
    let input: LoginInput = serde_json::from_value(input).map_err(|_| ApiError::INVALID)?;
    if input.email.len() > 254
        || !email_address::EmailAddress::is_valid(&input.email)
        || input.email.contains(['<', '>'])
    {
        return Err(ApiError(
            ApiError::INVALID.0,
            ApiError::INVALID.1,
            &[("email", "Enter a valid email address.")],
        ));
    }
    if !(1..=128).contains(&input.password.chars().count()) {
        return Err(ApiError(
            ApiError::INVALID.0,
            ApiError::INVALID.1,
            &[("password", "Enter between 1 and 128 characters.")],
        ));
    }
    let normalized_email = input.email.trim().to_ascii_lowercase();
    if let Some(ip) = peer_ip {
        let combined_ok =
            state
                .rate_limiters
                .check_auth_ip_and_account(ip, &normalized_email, (state.now)());
        if combined_ok.is_err() {
            return Err(ApiError::RATE);
        }
    }

    let row = sqlx::query_as::<_, Credentials>(
        "SELECT id, password_hash FROM users WHERE lower(btrim(email)) = lower(btrim($1)) AND status = 'ACTIVE'",
    )
    .bind(input.email)
    .fetch_optional(&state.pool)
    .await?;
    let hash = row.as_ref().map(|r| r.password_hash.clone());
    let worker = state
        .login_limits
        .workers
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::RATE)?;
    let verified = tokio::task::spawn_blocking(move || {
        let _worker = worker;
        let stored = hash.as_deref().and_then(|s| PasswordHash::new(s).ok());
        let known = stored.is_some();
        let phc =
            stored.unwrap_or_else(|| PasswordHash::new(DUMMY_HASH).expect("valid dummy hash"));
        Argon2::default()
            .verify_password(input.password.as_bytes(), &phc)
            .is_ok()
            && known
    })
    .await
    .map_err(|_| ApiError::UNAVAILABLE)?;
    let row = row.filter(|_| verified).ok_or(ApiError::CREDENTIALS)?;

    let token = generate_random_token()?;
    let refresh_token = generate_random_token()?;
    let family_id = Uuid::new_v4();
    let now = (state.now)();
    let expires_at = now + state.session_ttl;
    let refresh_expires_at = now + state.refresh_token_ttl;

    // Hold the account lock through validation and issuance, including provisioning races.
    let mut transaction = state.pool.begin().await?;
    let user = sqlx::query_as::<_, User>(
        "SELECT public_id::text AS id, full_name AS display_name, email, role, true AS active
         FROM users WHERE id = $1 AND password_hash = $2 AND status = 'ACTIVE' FOR SHARE",
    )
    .bind(row.id)
    .bind(row.password_hash)
    .fetch_optional(&mut *transaction)
    .await?
    .ok_or(ApiError::CREDENTIALS)?;
    user.validate()?;
    let expires_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "INSERT INTO sessions (user_id, token_hash, expires_at, created_at, family_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING expires_at",
    )
    .bind(row.id)
    .bind(digest(&token))
    .bind(expires_at)
    .bind(now)
    .bind(family_id)
    .fetch_one(&mut *transaction)
    .await?;
    sqlx::query(
        "INSERT INTO refresh_tokens (family_id, user_id, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(family_id)
    .bind(row.id)
    .bind(digest(&refresh_token))
    .bind(now)
    .bind(refresh_expires_at)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;

    let mut headers = HeaderMap::new();
    headers.insert(
        header::SET_COOKIE,
        build_refresh_cookie(
            &refresh_token,
            state.refresh_token_ttl.num_seconds(),
            state.cookie_secure,
        ),
    );
    let info = SessionInfo { expires_at, user };
    Ok((
        headers,
        Json(Session {
            access_token: token,
            token_type: "Bearer",
            info,
        }),
    ))
}

pub(crate) async fn refresh(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
) -> Response {
    let peer_ip = connect_info
        .map(|Extension(ci)| ci.0.ip())
        .or(state.rate_limiters.fallback_ip);
    if let Some(ip) = peer_ip
        && state
            .rate_limiters
            .check_auth_ip(ip, (state.now)())
            .is_err()
    {
        return ApiError::RATE.into_response();
    }

    if let Err(err) =
        verify_csrf_for_refresh(&headers, &state.security_headers.cors_allowed_origins)
    {
        return err.into_response();
    }

    let Some(raw_refresh) = extract_refresh_cookie(&headers) else {
        return auth_error_clearing_cookie(state.cookie_secure);
    };
    let refresh_hash = digest(&raw_refresh);
    let now = (state.now)();

    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(_) => return ApiError::UNAVAILABLE.into_response(),
    };

    let row = match sqlx::query_as::<_, RefreshRow>(
        "SELECT id, family_id, user_id, replaced_by_id, expires_at, revoked_at
         FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE",
    )
    .bind(&refresh_hash)
    .fetch_optional(&mut *tx)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return auth_error_clearing_cookie(state.cookie_secure),
        Err(_) => return ApiError::UNAVAILABLE.into_response(),
    };

    // Reuse detection: presenting an already rotated or revoked token revokes the whole family.
    if row.revoked_at.is_some() || row.replaced_by_id.is_some() {
        let _ = revoke_family(&mut tx, row.family_id, now).await;
        let _ = sqlx::query(
            "INSERT INTO audit_logs (actor_id, entity_type, entity_id, action, new_value)
             VALUES ($1, 'SESSION_FAMILY', $1, 'refreshTokenReuseDetected',
                     jsonb_build_object('familyId', $2::text, 'reason', 'REUSE_DETECTED'))",
        )
        .bind(row.user_id)
        .bind(row.family_id.to_string())
        .execute(&mut *tx)
        .await;
        let _ = tx.commit().await;
        return auth_error_clearing_cookie(state.cookie_secure);
    }

    if now >= row.expires_at {
        let _ = revoke_family(&mut tx, row.family_id, now).await;
        let _ = tx.commit().await;
        return auth_error_clearing_cookie(state.cookie_secure);
    }

    let user = match sqlx::query_as::<_, User>(
        "SELECT public_id::text AS id, full_name AS display_name, email, role, true AS active
         FROM users WHERE id = $1 AND status = 'ACTIVE' FOR SHARE",
    )
    .bind(row.user_id)
    .fetch_optional(&mut *tx)
    .await
    {
        Ok(Some(user)) => user,
        Ok(None) => {
            let _ = revoke_family(&mut tx, row.family_id, now).await;
            let _ = tx.commit().await;
            return auth_error_clearing_cookie(state.cookie_secure);
        }
        Err(_) => return ApiError::UNAVAILABLE.into_response(),
    };
    if user.validate().is_err() {
        return ApiError::UNAVAILABLE.into_response();
    }

    let (Ok(new_access), Ok(new_refresh)) = (generate_random_token(), generate_random_token())
    else {
        return ApiError::UNAVAILABLE.into_response();
    };
    let access_expires_at = now + state.session_ttl;
    let refresh_expires_at = now + state.refresh_token_ttl;

    let new_refresh_id: i64 = match sqlx::query_scalar(
        "INSERT INTO refresh_tokens (family_id, user_id, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(row.family_id)
    .bind(row.user_id)
    .bind(digest(&new_refresh))
    .bind(now)
    .bind(refresh_expires_at)
    .fetch_one(&mut *tx)
    .await
    {
        Ok(id) => id,
        Err(_) => return ApiError::UNAVAILABLE.into_response(),
    };

    if sqlx::query("UPDATE refresh_tokens SET replaced_by_id = $2, revoked_at = $3 WHERE id = $1")
        .bind(row.id)
        .bind(new_refresh_id)
        .bind(now)
        .execute(&mut *tx)
        .await
        .is_err()
    {
        return ApiError::UNAVAILABLE.into_response();
    }

    let expires_at: chrono::DateTime<chrono::Utc> = match sqlx::query_scalar(
        "INSERT INTO sessions (user_id, token_hash, expires_at, created_at, family_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING expires_at",
    )
    .bind(row.user_id)
    .bind(digest(&new_access))
    .bind(access_expires_at)
    .bind(now)
    .bind(row.family_id)
    .fetch_one(&mut *tx)
    .await
    {
        Ok(ts) => ts,
        Err(_) => return ApiError::UNAVAILABLE.into_response(),
    };

    if tx.commit().await.is_err() {
        return ApiError::UNAVAILABLE.into_response();
    }

    let cookie = build_refresh_cookie(
        &new_refresh,
        state.refresh_token_ttl.num_seconds(),
        state.cookie_secure,
    );
    let session = Session {
        access_token: new_access,
        token_type: "Bearer",
        info: SessionInfo { expires_at, user },
    };
    response_with_cookie(StatusCode::OK, Json(session), cookie)
}

async fn revoke_family(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    family_id: Uuid,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE refresh_tokens SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL",
    )
    .bind(family_id)
    .bind(now)
    .execute(&mut **tx)
    .await?;
    sqlx::query("UPDATE sessions SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL")
        .bind(family_id)
        .bind(now)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) async fn get_session(actor: Actor) -> Result<Json<SessionInfo>, ApiError> {
    actor
        .authorize(Policy::Session, "getSession", "self")
        .await?;
    actor.user().validate()?;
    Ok(Json(actor.into_session()))
}

pub(crate) async fn logout(
    State(state): State<AppState>,
    actor: Actor,
    headers: HeaderMap,
) -> Result<(HeaderMap, StatusCode), ApiError> {
    actor.authorize(Policy::Session, "logout", "self").await?;
    let now = (state.now)();
    let mut tx = state.pool.begin().await?;
    let changed = sqlx::query(
        "UPDATE sessions SET revoked_at = $2
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2",
    )
    .bind(&actor.digest)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(ApiError::AUTH);
    }
    if let Some(family_id) = actor.family_id() {
        revoke_family(&mut tx, family_id, now).await?;
    }
    if let Some(raw_refresh) = extract_refresh_cookie(&headers) {
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = $2
             WHERE token_hash = $1 AND user_id = $3 AND revoked_at IS NULL",
        )
        .bind(digest(&raw_refresh))
        .bind(now)
        .bind(actor.user_id())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let mut response_headers = HeaderMap::new();
    response_headers.insert(
        header::SET_COOKIE,
        clear_refresh_cookie(state.cookie_secure),
    );
    Ok((response_headers, StatusCode::NO_CONTENT))
}
