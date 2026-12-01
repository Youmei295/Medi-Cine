use axum::{
    extract::{
        FromRequest, FromRequestParts, Query, Request,
        rejection::{JsonRejection, QueryRejection},
    },
    http::request::Parts,
};
use serde::de::DeserializeOwned;

use crate::http::v1_error::{ApiError, ErrorDetail};

/// Strict JSON body extractor aligned with API_GUIDE transport rules:
/// - Malformed JSON syntax or missing/wrong `Content-Type` -> `400 MALFORMED_JSON`
/// - Unknown fields (`#[serde(deny_unknown_fields)]`), missing required fields,
///   or wrong field types -> `422 VALIDATION_ERROR`
#[derive(Debug, Clone)]
pub struct StrictJson<T>(pub T);

impl<S, T> FromRequest<S> for StrictJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match axum::Json::<T>::from_request(req, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(JsonRejection::MissingJsonContentType(_)) => Err(ApiError::bad_request(
                "MALFORMED_JSON",
                "Expected Content-Type: application/json",
            )),
            Err(JsonRejection::JsonSyntaxError(_)) => Err(ApiError::bad_request(
                "MALFORMED_JSON",
                "Request body contains malformed JSON",
            )),
            Err(JsonRejection::BytesRejection(_)) => Err(ApiError::bad_request(
                "MALFORMED_JSON",
                "Failed to read request body",
            )),
            Err(JsonRejection::JsonDataError(err)) => {
                let reason = sanitize_serde_reason(&err.body_text());
                Err(ApiError::validation_error(
                    "Request body failed schema validation",
                    vec![ErrorDetail::new("body", reason)],
                ))
            }
            Err(_) => Err(ApiError::bad_request(
                "MALFORMED_JSON",
                "Invalid JSON request body",
            )),
        }
    }
}

/// Query string extractor that maps deserialization failures to `400 INVALID_QUERY`.
#[derive(Debug, Clone)]
pub struct ValidatedQuery<T>(pub T);

impl<S, T> FromRequestParts<S> for ValidatedQuery<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        match Query::<T>::from_request_parts(parts, state).await {
            Ok(Query(value)) => Ok(Self(value)),
            Err(QueryRejection::FailedToDeserializeQueryString(_)) => Err(ApiError::invalid_query(
                "One or more query parameters are invalid or unsupported",
            )),
            Err(_) => Err(ApiError::invalid_query("Invalid query parameters")),
        }
    }
}

fn sanitize_serde_reason(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .strip_prefix("Failed to deserialize the JSON body into the target type: ")
        .unwrap_or(raw.trim());
    // Keep within OpenAPI ErrorDetail.reason maxLength (300).
    let mut out: String = trimmed.chars().take(280).collect();
    if out.is_empty() {
        out = "Invalid field value or unknown field".to_owned();
    }
    out
}
