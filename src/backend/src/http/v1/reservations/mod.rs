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
    let small = Router::new()
        .route("/seat-holds", post(hold::create))
        .route("/seat-holds/{id}", get(hold::read).delete(hold::release))
        .route("/bookings/{id}/payments", post(payment::initiate))
        .route("/payments/{id}", get(payment::read))
        .route("/admin/payments/{id}", get(payment::read_admin))
        .route(
            "/integrations/payments/gateway/webhook",
            post(payment::webhook),
        )
        .layer(axum::extract::DefaultBodyLimit::max(16 * 1024));

    let medium = Router::new()
        .route("/showtimes/{id}/seats", get(hold::seat_map))
        .route("/seat-holds/{id}/quotes", post(booking::quote))
        .route("/bookings", post(booking::create))
        .route("/me/bookings", get(booking::list))
        .route("/bookings/{id}", get(booking::read))
        .layer(axum::extract::DefaultBodyLimit::max(32 * 1024));

    Router::new().merge(small).merge(medium)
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

#[derive(sqlx::FromRow)]
struct RetryRecord {
    request_hash: String,
    response_status: Option<i32>,
    response_body: Option<Value>,
    expires_at: DateTime<Utc>,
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
        let record = sqlx::query_as(
            "SELECT request_hash, response_status, response_body, expires_at FROM idempotency_keys
             WHERE scope = $1 AND operation_id = $2 AND idempotency_key = $3",
        )
        .bind(&self.scope)
        .bind(self.operation)
        .bind(self.key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(database_error)?;
        self.replay(record, now)
    }

    fn replay(
        &self,
        record: Option<RetryRecord>,
        now: DateTime<Utc>,
    ) -> Result<Option<Mutation>, ApiError> {
        let Some(record) = record.filter(|record| now < record.expires_at) else {
            return Ok(None);
        };
        if record.request_hash != self.fingerprint {
            return Err(ApiError::conflict(
                "IDEMPOTENCY_KEY_REUSED",
                "The key belongs to a different request",
            ));
        }
        let status = record
            .response_status
            .and_then(|code| StatusCode::from_u16(code as u16).ok())
            .ok_or_else(|| {
                ApiError::conflict("IDEMPOTENCY_IN_PROGRESS", "The request is in progress")
                    .with_retry_after(1)
            })?;
        Ok(Some(Mutation::new(
            status,
            record.response_body.unwrap_or(Value::Null),
        )))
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn booking_key<'a>(headers: &'a HeaderMap, quote: &str) -> RetryKey<'a> {
        RetryKey::new(
            headers,
            1,
            "createBooking",
            &json!({"holdId": "hld_demo_01", "quoteId": quote}),
        )
        .expect("valid retry key")
    }

    fn completed(key: &RetryKey<'_>, expires_at: DateTime<Utc>) -> RetryRecord {
        RetryRecord {
            request_hash: key.fingerprint.clone(),
            response_status: Some(201),
            response_body: Some(json!({"id": "bkg_demo_01", "status": "PENDING"})),
            expires_at,
        }
    }

    fn headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("idempotency-key", "example_retry_key_0001".parse().unwrap());
        headers
    }

    #[test]
    fn sc_x_idempotency_replays_original_status_and_body() {
        let headers = headers();
        let key = booking_key(&headers, "qte_demo_01");
        let now = DateTime::UNIX_EPOCH;
        let record = completed(&key, now + Duration::hours(24));
        let expected = record.response_body.clone().unwrap();
        let replay = key.replay(Some(record), now).unwrap().unwrap();
        assert_eq!(replay.status, StatusCode::CREATED);
        assert_eq!(replay.body, expected);
    }

    #[test]
    fn sc_x_idempotency_conflicting_payload_is_rejected() {
        let headers = headers();
        let first = booking_key(&headers, "qte_demo_01");
        let changed = booking_key(&headers, "qte_demo_02");
        let now = DateTime::UNIX_EPOCH;
        let record = completed(&first, now + Duration::hours(24));
        let Err(error) = changed.replay(Some(record), now) else {
            panic!("changed payload must be rejected");
        };
        assert_eq!(error.status, StatusCode::CONFLICT);
        assert_eq!(error.code, "IDEMPOTENCY_KEY_REUSED");
    }

    #[test]
    fn sc_x_key_expiry_defers_to_domain_at_exact_deadline() {
        let headers = headers();
        let key = booking_key(&headers, "qte_demo_01");
        let expires_at = DateTime::UNIX_EPOCH + Duration::hours(24);
        let record = completed(&key, expires_at);
        assert!(key.replay(Some(record), expires_at).unwrap().is_none());
    }
}
