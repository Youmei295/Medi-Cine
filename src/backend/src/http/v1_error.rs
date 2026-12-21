use axum::{
    Extension, Json,
    http::{HeaderValue, StatusCode, header::RETRY_AFTER},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};

use crate::http::request_id::current_request_id;

/// Marker extension attached to responses rendered by `v1_error::ApiError` so
/// BE-01's `correlate` middleware preserves the structured OpenAPI JSON error body.
#[derive(Debug, Clone, Copy)]
pub(crate) struct V1ErrorRendered;

/// Standard OpenAPI `ErrorDetail` item (`{ field, reason }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorDetail {
    pub field: String,
    pub reason: String,
}

impl ErrorDetail {
    pub fn new(field: impl Into<String>, reason: impl Into<String>) -> Self {
        Self {
            field: field.into(),
            reason: reason.into(),
        }
    }
}

/// Optional structured context matching OpenAPI `ErrorContext`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflicting_seat_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_version: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_quote: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub booking_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payment_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payment_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_seconds: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflicting_showtime_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Standard OpenAPI `Error` response body.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    pub details: Vec<ErrorDetail>,
    pub request_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<ErrorContext>,
}

/// Application HTTP error that renders into the OpenAPI `Error` envelope.
#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: String,
    pub message: String,
    pub details: Vec<ErrorDetail>,
    pub context: Option<Box<ErrorContext>>,
    pub retry_after_seconds: Option<u32>,
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        if let Some(db) = error.as_database_error() {
            match db.constraint().unwrap_or_default() {
                "uq_users_email_normalized" | "uq_users_email_lower" => {
                    return Self::conflict("ACCOUNT_EXISTS", "Email already registered");
                }
                "uq_movies_identity" => {
                    return Self::conflict("MOVIE_DUPLICATE", "Movie already exists");
                }
                "uq_rooms_name" => {
                    return Self::conflict("ROOM_NAME_DUPLICATE", "Room name already exists");
                }
                "ex_showtimes_no_overlap" => {
                    return Self::conflict("SCHEDULE_OVERLAP", "Room schedule overlaps");
                }
                _ => {}
            }
        }
        Self::service_unavailable("Database operation unavailable")
    }
}

impl From<crate::http::error::ApiError> for ApiError {
    fn from(error: crate::http::error::ApiError) -> Self {
        let result = Self::new(
            error.0,
            error.1,
            error.0.canonical_reason().unwrap_or("Request failed"),
        );
        if error.0 == StatusCode::TOO_MANY_REQUESTS {
            result.with_retry_after(60)
        } else {
            result
        }
    }
}

impl ApiError {
    pub fn new(status: StatusCode, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
            details: Vec::new(),
            context: None,
            retry_after_seconds: None,
        }
    }

    pub fn with_details(mut self, details: Vec<ErrorDetail>) -> Self {
        self.details = details;
        self
    }

    pub fn with_detail(mut self, field: impl Into<String>, reason: impl Into<String>) -> Self {
        self.details.push(ErrorDetail::new(field, reason));
        self
    }

    pub fn with_context(mut self, context: ErrorContext) -> Self {
        self.context = Some(Box::new(context));
        self
    }

    pub fn with_retry_after(mut self, seconds: u32) -> Self {
        self.retry_after_seconds = Some(seconds);
        let ctx = self
            .context
            .get_or_insert_with(|| Box::new(ErrorContext::default()));
        ctx.retry_after_seconds = Some(seconds);
        self
    }

    pub fn bad_request(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, message)
    }

    pub fn invalid_query(message: impl Into<String>) -> Self {
        Self::bad_request("INVALID_QUERY", message)
    }

    pub fn invalid_cursor(message: impl Into<String>) -> Self {
        Self::bad_request("INVALID_CURSOR", message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED", message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "ROLE_FORBIDDEN", message)
    }

    /// Used for both missing resources and concealed foreign ownership (API_GUIDE §Auth).
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "RESOURCE_NOT_FOUND", message)
    }

    pub fn conflict(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, code, message)
    }

    pub fn version_conflict(current_version: i32) -> Self {
        Self::conflict(
            "VERSION_CONFLICT",
            "The resource was modified by another request. Reload and retry with the current version.",
        )
        .with_context(ErrorContext {
            current_version: Some(current_version),
            ..ErrorContext::default()
        })
    }

    pub fn unprocessable(
        code: impl Into<String>,
        message: impl Into<String>,
        details: Vec<ErrorDetail>,
    ) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, code, message).with_details(details)
    }

    pub fn validation_error(message: impl Into<String>, details: Vec<ErrorDetail>) -> Self {
        Self::unprocessable("VALIDATION_ERROR", message, details)
    }

    pub fn service_unavailable(message: impl Into<String>) -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "SERVICE_UNAVAILABLE",
            message,
        )
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            code: self.code,
            message: self.message,
            details: self.details,
            request_id: current_request_id(),
            context: self.context.map(|ctx| *ctx),
        };

        let mut response = (self.status, Extension(V1ErrorRendered), Json(body)).into_response();

        if let Some(seconds) = self.retry_after_seconds
            && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
        {
            response.headers_mut().insert(RETRY_AFTER, value);
        }

        response
    }
}
