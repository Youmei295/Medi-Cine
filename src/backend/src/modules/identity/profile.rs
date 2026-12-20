use super::{Actor, Policy};
use crate::{bootstrap::AppState, shared::admin::*};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post, put},
};
use serde_json::{Value, json};
use sqlx::Row;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/registrations", post(register))
        .route("/me/profile", get(profile).patch(update_profile))
        .route("/me/credentials", put(credentials))
}
async fn hash_password(password: String, state: &AppState) -> Result<String> {
    let worker = state.login_limits.worker()?;
    tokio::task::spawn_blocking(move || {
        let _worker = worker;
        let mut salt = [0; 16];
        getrandom::fill(&mut salt)
            .map_err(|_| crate::http::v1_error::ApiError::internal("Random source unavailable"))?;
        Argon2::default()
            .hash_password(password.as_bytes(), &SaltString::encode_b64(&salt).unwrap())
            .map(|h| h.to_string())
            .map_err(|_| crate::http::v1_error::ApiError::internal("Password hashing failed"))
    })
    .await
    .map_err(|_| crate::http::v1_error::ApiError::internal("Password worker failed"))?
}
async fn verify(password: String, hash: String, state: &AppState) -> Result<bool> {
    let worker = state.login_limits.worker()?;
    tokio::task::spawn_blocking(move || {
        let _worker = worker;
        PasswordHash::new(&hash).is_ok_and(|h| {
            Argon2::default()
                .verify_password(password.as_bytes(), &h)
                .is_ok()
        })
    })
    .await
    .map_err(|_| crate::http::v1_error::ApiError::internal("Password worker failed"))
}
async fn user(db: &mut sqlx::PgConnection, uid: i64) -> Result<Value> {
    Ok(sqlx::query_scalar("SELECT jsonb_build_object('id',public_id,'displayName',full_name,'email',email,'role',role,'active',status='ACTIVE') FROM users WHERE id=$1").bind(uid).fetch_one(db).await?)
}
async fn register(
    State(state): State<AppState>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Input(body): Input,
) -> Result<Reply> {
    state.login_limits.check(peer.ip())?;
    let mut normalized = body.clone();
    if let Some(email) = body["email"].as_str() {
        normalized["email"] = json!(email.trim().to_lowercase());
    }
    validate("RegisterInput", &normalized)?;
    let email = normalized["email"].as_str().unwrap().to_owned();
    let mut cmd = Command::begin(
        &state.pool,
        &headers,
        &email,
        "registerCustomer",
        "/auth/registrations",
        &body,
        (state.now)(),
    )
    .await?;
    if let Some(r) = cmd.take_replay()? {
        return Ok(r);
    }
    let result=async {
        let hash=hash_password(body["password"].as_str().unwrap().into(),&state).await?;
        let uid:i64=sqlx::query_scalar("INSERT INTO users(email,password_hash,full_name,role,status) VALUES($1,$2,$3,'CUSTOMER','ACTIVE') RETURNING id")
            .bind(email).bind(hash).bind(body["displayName"].as_str().unwrap()).fetch_one(&mut *cmd.tx).await?;
        audit(&mut cmd.tx,uid,"USER",uid,"registerCustomer",&json!({"role":"CUSTOMER"})).await?;
        Ok(Reply::new(201,user(&mut cmd.tx,uid).await?))
    }.await;
    cmd.finish(result).await
}
async fn profile(State(state): State<AppState>, actor: Actor) -> Result<Json<Value>> {
    actor
        .authorize(Policy::Customer, "getProfile", "self")
        .await?;
    Ok(Json(
        user(&mut *state.pool.acquire().await?, actor.user_id()).await?,
    ))
}
async fn update_profile(
    State(state): State<AppState>,
    actor: Actor,
    headers: HeaderMap,
    Input(body): Input,
) -> Result<Reply> {
    actor
        .authorize(Policy::Customer, "updateProfile", "self")
        .await?;
    validate("ProfileInput", &body)?;
    let mut cmd = Command::begin(
        &state.pool,
        &headers,
        &actor.user().id,
        "updateProfile",
        "/me/profile",
        &body,
        (state.now)(),
    )
    .await?;
    if let Some(r) = cmd.take_replay()? {
        return Ok(r);
    }
    let result = async {
        sqlx::query("UPDATE users SET full_name=$1 WHERE id=$2")
            .bind(body["displayName"].as_str().unwrap())
            .bind(actor.user_id())
            .execute(&mut *cmd.tx)
            .await?;
        audit(
            &mut cmd.tx,
            actor.user_id(),
            "USER",
            actor.user_id(),
            "updateProfile",
            &body,
        )
        .await?;
        Ok(Reply::new(200, user(&mut cmd.tx, actor.user_id()).await?))
    }
    .await;
    cmd.finish(result).await
}
async fn credentials(
    State(state): State<AppState>,
    actor: Actor,
    headers: HeaderMap,
    Input(body): Input,
) -> Result<(HeaderMap, Reply)> {
    actor
        .authorize(Policy::Customer, "updateCredentials", "self")
        .await?;
    validate("CredentialInput", &body)?;
    let mut cmd = Command::begin(
        &state.pool,
        &headers,
        &actor.user().id,
        "updateCredentials",
        "/me/credentials",
        &body,
        (state.now)(),
    )
    .await?;
    if let Some(r) = cmd.take_replay()? {
        let mut resp_headers = HeaderMap::new();
        resp_headers.insert(
            axum::http::header::SET_COOKIE,
            super::clear_refresh_cookie(state.cookie_secure),
        );
        return Ok((resp_headers, r));
    }
    let result=async {
        let now = (state.now)();
        let row=sqlx::query("SELECT password_hash FROM users WHERE id=$1 AND status='ACTIVE' FOR UPDATE").bind(actor.user_id()).fetch_one(&mut *cmd.tx).await?;
        // Recheck after obtaining the account lock: a prior password change may have revoked this actor.
        let live:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>$2)").bind(&actor.digest).bind(now).fetch_one(&mut *cmd.tx).await?;
        if !live {return Err(crate::http::error::ApiError::AUTH.into());}
        if !verify(body["currentPassword"].as_str().unwrap().into(),row.get("password_hash"),&state).await? {return Err(crate::http::error::ApiError::CREDENTIALS.into());}
        let hash=hash_password(body["newPassword"].as_str().unwrap().into(),&state).await?;
        sqlx::query("UPDATE users SET password_hash=$1 WHERE id=$2").bind(hash).bind(actor.user_id()).execute(&mut *cmd.tx).await?;
        sqlx::query("UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL").bind(now).bind(actor.user_id()).execute(&mut *cmd.tx).await?;
        sqlx::query("UPDATE refresh_tokens SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL").bind(now).bind(actor.user_id()).execute(&mut *cmd.tx).await?;
        audit(&mut cmd.tx,actor.user_id(),"USER",actor.user_id(),"updateCredentials",&json!({"sessionsRevoked":true,"refreshTokensRevoked":true})).await?;
        Ok(Reply::new(204,Value::Null))
    }.await;
    let reply = cmd.finish(result).await?;
    let mut resp_headers = HeaderMap::new();
    resp_headers.insert(
        axum::http::header::SET_COOKIE,
        super::clear_refresh_cookie(state.cookie_secure),
    );
    Ok((resp_headers, reply))
}
