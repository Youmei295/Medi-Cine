mod booking;
pub(crate) mod hold;
pub(crate) mod payment;

use axum::{
    Json, Router,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;

use crate::{
    http::{extract::StrictJson, request_id::is_valid_opaque_id, v1_error::ApiError},
    state::AppState,
};

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/showtimes/{id}/seats", get(hold::seat_map))
        .route("/seat-holds", post(hold::create))
        .route("/seat-holds/{id}", get(hold::read).delete(hold::release))
        .route("/seat-holds/{id}/quotes", post(booking::quote))
        .route("/bookings", post(booking::create))
        .route("/bookings/{id}", get(booking::read))
        .route("/bookings/{id}/payments", post(payment::initiate))
        .route("/payments/{id}", get(payment::read))
        .route("/admin/payments/{id}", get(payment::read_admin))
        .route("/integrations/payments/vnpay/ipn", get(payment::ipn))
}

fn database_error(_: sqlx::Error) -> ApiError {
    ApiError::service_unavailable("Could not complete the database operation")
}

fn resource_id(id: &str) -> Result<(), ApiError> {
    if is_valid_opaque_id(id) {
        Ok(())
    } else {
        Err(ApiError::not_found("Resource not found"))
    }
}

fn input<T>(body: Result<StrictJson<T>, ApiError>) -> Result<T, ApiError> {
    body.map(|StrictJson(input)| input).map_err(|mut error| {
        if error.code == "MALFORMED_JSON" {
            error.code = "MALFORMED_REQUEST".into();
        }
        error
    })
}

fn auth<T>(actor: Result<T, ApiError>) -> Result<T, ApiError> {
    actor.map_err(|mut error| {
        match error.status {
            StatusCode::UNAUTHORIZED => error.code = "AUTH_REQUIRED".into(),
            StatusCode::FORBIDDEN => error.code = "ROLE_FORBIDDEN".into(),
            _ => {}
        }
        error
    })
}

fn remaining(now: DateTime<Utc>, expires: DateTime<Utc>) -> i64 {
    (expires - now).num_seconds().clamp(0, 3600)
}

pub(super) struct Mutation {
    status: StatusCode,
    body: Value,
}

impl Mutation {
    fn new(status: StatusCode, body: Value) -> Self {
        Self { status, body }
    }
}

impl IntoResponse for Mutation {
    fn into_response(self) -> Response {
        if self.status == StatusCode::NO_CONTENT {
            self.status.into_response()
        } else {
            (self.status, Json(self.body)).into_response()
        }
    }
}

struct RetryKey<'a> {
    scope: String,
    operation: &'static str,
    key: &'a str,
    fingerprint: String,
}

impl<'a> RetryKey<'a> {
    fn new(
        headers: &'a HeaderMap,
        actor: i64,
        operation: &'static str,
        request: &impl serde::Serialize,
    ) -> Result<Self, ApiError> {
        let key = headers.get("idempotency-key").and_then(|v| v.to_str().ok());
        let key = key
            .filter(|key| {
                (16..=128).contains(&key.len())
                    && key
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
            })
            .ok_or_else(|| {
                ApiError::bad_request("MALFORMED_REQUEST", "A valid Idempotency-Key is required")
            })?;
        let bytes =
            serde_json::to_vec(request).map_err(|_| ApiError::internal("Cannot encode request"))?;
        Ok(Self {
            scope: format!("customer:{actor}"),
            operation,
            key,
            fingerprint: hex::encode(Sha256::digest(bytes)),
        })
    }

    async fn check(
        &self,
        tx: &mut PgConnection,
        now: DateTime<Utc>,
    ) -> Result<Option<Mutation>, ApiError> {
        let locked: bool =
            sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))")
                .bind(format!("{}:{}:{}", self.scope, self.operation, self.key))
                .fetch_one(&mut *tx)
                .await
                .map_err(database_error)?;
        if !locked {
            return Err(ApiError::conflict(
                "IDEMPOTENCY_IN_PROGRESS",
                "An identical key is in use",
            )
            .with_retry_after(1));
        }
        let record: Option<(String, Option<i32>, Option<Value>)> = sqlx::query_as(
            "SELECT request_hash, response_status, response_body FROM idempotency_keys
             WHERE scope = $1 AND operation_id = $2 AND idempotency_key = $3 AND expires_at > $4",
        )
        .bind(&self.scope)
        .bind(self.operation)
        .bind(self.key)
        .bind(now)
        .fetch_optional(&mut *tx)
        .await
        .map_err(database_error)?;
        let Some((hash, status, body)) = record else {
            return Ok(None);
        };
        if hash != self.fingerprint {
            return Err(ApiError::conflict(
                "IDEMPOTENCY_KEY_REUSED",
                "The key belongs to a different request",
            ));
        }
        let status = status
            .and_then(|code| StatusCode::from_u16(code as u16).ok())
            .ok_or_else(|| {
                ApiError::conflict("IDEMPOTENCY_IN_PROGRESS", "The request is in progress")
                    .with_retry_after(1)
            })?;
        Ok(Some(Mutation::new(status, body.unwrap_or(Value::Null))))
    }

    async fn save(
        &self,
        tx: &mut PgConnection,
        now: DateTime<Utc>,
        result: &Mutation,
    ) -> Result<(), ApiError> {
        sqlx::query(
            "INSERT INTO idempotency_keys
                (scope, operation_id, idempotency_key, request_hash, status, response_status,
                 response_body, created_at, expires_at)
             VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6, $7, $8)
             ON CONFLICT (scope, operation_id, idempotency_key) DO UPDATE SET
                request_hash = EXCLUDED.request_hash, status = EXCLUDED.status,
                response_status = EXCLUDED.response_status, response_body = EXCLUDED.response_body,
                created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at",
        )
        .bind(&self.scope)
        .bind(self.operation)
        .bind(self.key)
        .bind(&self.fingerprint)
        .bind(i32::from(result.status.as_u16()))
        .bind(&result.body)
        .bind(now)
        .bind(now + Duration::hours(24))
        .execute(tx)
        .await
        .map_err(database_error)?;
        Ok(())
    }
}
