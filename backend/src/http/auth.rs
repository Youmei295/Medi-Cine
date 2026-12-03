pub use crate::modules::identity::{Actor, Policy, SessionInfo, User};

use std::{collections::HashMap, future::Future, pin::Pin, sync::Arc};

use axum::{
    extract::{FromRef, FromRequestParts},
    http::{header::AUTHORIZATION, request::Parts},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::http::v1_error::ApiError;

/// OpenAPI `Role` enum (`CUSTOMER`, `STAFF`, `ADMIN`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Role {
    Customer,
    Staff,
    Admin,
}

impl Role {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "CUSTOMER" => Some(Self::Customer),
            "STAFF" => Some(Self::Staff),
            "ADMIN" => Some(Self::Admin),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Customer => "CUSTOMER",
            Self::Staff => "STAFF",
            Self::Admin => "ADMIN",
        }
    }
}

/// Authenticated actor resolved from the server-side `sessions` table (ADR-01).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticatedActor {
    pub user_id: i64,
    pub public_id: Uuid,
    pub role: Role,
    pub session_id: i64,
}

impl AuthenticatedActor {
    /// Enforces resource ownership for customer-scoped endpoints.
    /// Returns `404 RESOURCE_NOT_FOUND` on mismatch so foreign resources are indistinguishable
    /// from missing ones (API_GUIDE §Authentication and authorization).
    pub fn ensure_owner(&self, owner_user_id: i64) -> Result<(), ApiError> {
        if self.user_id == owner_user_id {
            Ok(())
        } else {
            Err(ApiError::not_found("Resource not found"))
        }
    }
}

/// Computes the SHA-256 hex digest of an opaque bearer session token (ADR-01).
pub fn hash_session_token(raw_token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw_token.as_bytes());
    hex::encode(hasher.finalize())
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Pluggable bearer-token verifier so routes work against PostgreSQL `sessions` in production
/// and against deterministic fixtures in unit/parallel tests before UC06 login is wired up.
pub trait AuthVerifier: Send + Sync {
    fn verify_bearer<'a>(
        &'a self,
        token: &'a str,
    ) -> BoxFuture<'a, Result<AuthenticatedActor, ApiError>>;
}

/// Production verifier backed by PostgreSQL `sessions` + `users` tables (`002` + `010`).
#[derive(Clone)]
pub struct DbSessionVerifier {
    pool: PgPool,
    clock: Arc<dyn crate::clock::Clock>,
}

impl DbSessionVerifier {
    pub fn new(pool: PgPool) -> Self {
        Self {
            pool,
            clock: Arc::new(crate::clock::SystemClock),
        }
    }
    pub fn with_clock(pool: PgPool, clock: Arc<dyn crate::clock::Clock>) -> Self {
        Self { pool, clock }
    }
}

impl AuthVerifier for DbSessionVerifier {
    fn verify_bearer<'a>(
        &'a self,
        token: &'a str,
    ) -> BoxFuture<'a, Result<AuthenticatedActor, ApiError>> {
        Box::pin(async move {
            let token_hash = hash_session_token(token);

            let row = sqlx::query(
                r#"
                SELECT s.id AS session_id, u.id AS user_id, u.public_id, u.role
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = $1
                  AND s.revoked_at IS NULL
                  AND s.expires_at > $2
                  AND u.status = 'ACTIVE'
                "#,
            )
            .bind(token_hash)
            .bind(self.clock.now())
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| {
                ApiError::service_unavailable("Authentication service is temporarily unavailable")
            })?;

            let Some(row) = row else {
                return Err(ApiError::unauthorized(
                    "Invalid, expired, or revoked session token",
                ));
            };

            let role_str: String = row
                .try_get("role")
                .map_err(|_| ApiError::internal("Failed to read actor role"))?;
            let role = Role::parse_db(&role_str)
                .ok_or_else(|| ApiError::internal("Stored actor role is invalid"))?;

            Ok(AuthenticatedActor {
                session_id: row
                    .try_get("session_id")
                    .map_err(|_| ApiError::internal("Failed to read session ID"))?,
                user_id: row
                    .try_get("user_id")
                    .map_err(|_| ApiError::internal("Failed to read user ID"))?,
                public_id: row
                    .try_get("public_id")
                    .map_err(|_| ApiError::internal("Failed to read user public ID"))?,
                role,
            })
        })
    }
}

/// Deterministic in-memory verifier for unit and router tests.
#[derive(Debug, Default, Clone)]
pub struct StaticAuthVerifier {
    tokens: HashMap<String, AuthenticatedActor>,
}

impl StaticAuthVerifier {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_token(mut self, token: impl Into<String>, actor: AuthenticatedActor) -> Self {
        self.tokens.insert(token.into(), actor);
        self
    }
}

impl AuthVerifier for StaticAuthVerifier {
    fn verify_bearer<'a>(
        &'a self,
        token: &'a str,
    ) -> BoxFuture<'a, Result<AuthenticatedActor, ApiError>> {
        Box::pin(async move {
            self.tokens
                .get(token)
                .cloned()
                .ok_or_else(|| ApiError::unauthorized("Invalid, expired, or revoked session token"))
        })
    }
}

fn extract_bearer_token(parts: &Parts) -> Result<&str, ApiError> {
    let header = parts
        .headers
        .get(AUTHORIZATION)
        .ok_or_else(|| ApiError::unauthorized("Missing Authorization header"))?;

    let raw = header
        .to_str()
        .map_err(|_| ApiError::unauthorized("Malformed Authorization header"))?;

    let (scheme, token) = raw
        .split_once(' ')
        .ok_or_else(|| ApiError::unauthorized("Authorization header must use Bearer scheme"))?;

    let token = token.trim();
    if !scheme.eq_ignore_ascii_case("Bearer") || token.is_empty() {
        return Err(ApiError::unauthorized(
            "Authorization header must use Bearer <token>",
        ));
    }

    Ok(token)
}

impl<S> FromRequestParts<S> for AuthenticatedActor
where
    S: Send + Sync,
    Arc<dyn AuthVerifier>: FromRef<S>,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let token = extract_bearer_token(parts)?;
        let verifier = Arc::<dyn AuthVerifier>::from_ref(state);
        verifier.verify_bearer(token).await
    }
}

/// Extractor requiring `CUSTOMER` role only (`ADMIN` does NOT inherit customer personal routes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomerActor(pub AuthenticatedActor);

impl<S> FromRequestParts<S> for CustomerActor
where
    S: Send + Sync,
    Arc<dyn AuthVerifier>: FromRef<S>,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let actor = AuthenticatedActor::from_request_parts(parts, state).await?;
        if actor.role != Role::Customer {
            return Err(ApiError::forbidden(
                "This operation is restricted to CUSTOMER accounts",
            ));
        }
        Ok(Self(actor))
    }
}

/// Extractor requiring `STAFF` or `ADMIN` role (per UCS §12.4.1 and §19.3.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StaffActor(pub AuthenticatedActor);

impl<S> FromRequestParts<S> for StaffActor
where
    S: Send + Sync,
    Arc<dyn AuthVerifier>: FromRef<S>,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let actor = AuthenticatedActor::from_request_parts(parts, state).await?;
        if !matches!(actor.role, Role::Staff | Role::Admin) {
            return Err(ApiError::forbidden(
                "This operation is restricted to STAFF or ADMIN accounts",
            ));
        }
        Ok(Self(actor))
    }
}

/// Extractor requiring `ADMIN` role only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdminActor(pub AuthenticatedActor);

impl<S> FromRequestParts<S> for AdminActor
where
    S: Send + Sync,
    Arc<dyn AuthVerifier>: FromRef<S>,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let actor = AuthenticatedActor::from_request_parts(parts, state).await?;
        if actor.role != Role::Admin {
            return Err(ApiError::forbidden(
                "This operation is restricted to ADMIN accounts",
            ));
        }
        Ok(Self(actor))
    }
}
