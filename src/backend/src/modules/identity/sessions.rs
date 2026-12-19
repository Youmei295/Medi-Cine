use super::{Actor, Policy, SessionInfo, User, digest};
use crate::bootstrap::AppState;
use crate::http::error::ApiError;
use argon2::{Argon2, PasswordHash, PasswordVerifier};
use axum::{
    Json,
    extract::{ConnectInfo, State, rejection::JsonRejection},
    http::StatusCode,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    access_token: String,
    token_type: &'static str,
    #[serde(flatten)]
    info: SessionInfo,
}

pub(crate) async fn login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    input: Result<Json<serde_json::Value>, JsonRejection>,
) -> Result<Json<Session>, ApiError> {
    state.login_limits.check(peer.ip())?;
    let Json(input) = input.map_err(|e| match e.status() {
        StatusCode::UNPROCESSABLE_ENTITY => ApiError::INVALID,
        StatusCode::PAYLOAD_TOO_LARGE => {
            ApiError(StatusCode::UNPROCESSABLE_ENTITY, "LIMIT_EXCEEDED", &[])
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
    let mut secret = [0; 32];
    getrandom::fill(&mut secret).map_err(|_| ApiError::UNAVAILABLE)?;
    let token = hex::encode(secret);
    let expires_at = (state.now)() + state.session_ttl;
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
        "INSERT INTO sessions (user_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4) RETURNING expires_at",
    )
    .bind(row.id)
    .bind(digest(&token))
    .bind(expires_at)
    .bind((state.now)())
    .fetch_one(&mut *transaction)
    .await?;
    transaction.commit().await?;
    let info = SessionInfo { expires_at, user };
    Ok(Json(Session {
        access_token: token,
        token_type: "Bearer",
        info,
    }))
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
) -> Result<StatusCode, ApiError> {
    actor.authorize(Policy::Session, "logout", "self").await?;
    let changed = sqlx::query(
        "UPDATE sessions SET revoked_at = $2
        WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2",
    )
    .bind(actor.digest)
    .bind((state.now)())
    .execute(&state.pool)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(ApiError::AUTH);
    }
    Ok(StatusCode::NO_CONTENT)
}
