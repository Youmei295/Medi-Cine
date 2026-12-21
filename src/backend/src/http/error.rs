use axum::{
    Extension, Json,
    extract::Request,
    http::{HeaderValue, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;
use uuid::Uuid;

use crate::http::v1_error::V1ErrorRendered;
pub use crate::http::v1_error::{ErrorBody, ErrorContext, ErrorDetail};

#[derive(Clone)]
pub(crate) struct RequestId(pub String);

#[derive(Clone, Copy, Debug)]
pub struct ApiError(
    pub(crate) StatusCode,
    pub(crate) &'static str,
    pub(crate) &'static [(&'static str, &'static str)],
);

impl ApiError {
    pub(crate) const AUTH: Self = Self(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED", &[]);
    pub(crate) const CREDENTIALS: Self = Self(StatusCode::UNAUTHORIZED, "INVALID_CREDENTIALS", &[]);
    pub(crate) const UNAVAILABLE: Self =
        Self(StatusCode::SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", &[]);
    pub(crate) const RATE: Self = Self(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED", &[]);
    pub(crate) const INVALID: Self =
        Self(StatusCode::UNPROCESSABLE_ENTITY, "VALIDATION_ERROR", &[]);
}

impl From<sqlx::Error> for ApiError {
    fn from(_: sqlx::Error) -> Self {
        Self::UNAVAILABLE
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Extension(self)).into_response()
    }
}

pub(super) async fn correlate(mut req: Request, next: Next) -> Response {
    let id = Uuid::new_v4().to_string();
    req.extensions_mut().insert(RequestId(id.clone()));
    let mut response = next.run(req).await;
    let status = response.status();
    let already_rendered_v1 = response.extensions().get::<V1ErrorRendered>().is_some();
    if !already_rendered_v1 && (status.is_client_error() || status.is_server_error()) {
        let code = response
            .extensions()
            .get::<ApiError>()
            .map(|e| e.1)
            .unwrap_or(match status {
                StatusCode::NOT_FOUND => "RESOURCE_NOT_FOUND",
                StatusCode::METHOD_NOT_ALLOWED => "METHOD_NOT_ALLOWED",
                StatusCode::PAYLOAD_TOO_LARGE => "PAYLOAD_TOO_LARGE",
                StatusCode::SERVICE_UNAVAILABLE => "SERVICE_UNAVAILABLE",
                _ => "INTERNAL_ERROR",
            });
        let details: Vec<_> = response
            .extensions()
            .get::<ApiError>()
            .into_iter()
            .flat_map(|e| e.2.iter())
            .map(|(field, reason)| json!({"field":field,"reason":reason}))
            .collect();
        let body = Json(json!({
            "code": code, "message": status.canonical_reason().unwrap_or("Request failed"),
            "details": details, "requestId": id,
        }))
        .into_response();
        response.headers_mut().remove(header::CONTENT_LENGTH);
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        if status == StatusCode::TOO_MANY_REQUESTS {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
        }
        *response.body_mut() = body.into_body();
    }
    if !response.headers().contains_key("x-request-id")
        && let Ok(val) = id.parse()
    {
        response.headers_mut().insert("x-request-id", val);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}
