use axum::{
    extract::Request,
    http::{HeaderName, HeaderValue},
    middleware::Next,
    response::Response,
};
use uuid::Uuid;

pub const REQUEST_ID_HEADER: HeaderName = HeaderName::from_static("x-request-id");

tokio::task_local! {
    static CURRENT_REQUEST_ID: String;
}

/// Request ID attached to request extensions and echoed in `X-Request-Id`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestId(pub String);

impl RequestId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Validates the OpenAPI `Id` pattern: `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`.
pub fn is_valid_opaque_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 3 || bytes.len() > 64 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

/// Generates a server-side request trace ID that satisfies the OpenAPI `Id` schema.
pub fn generate_request_id() -> String {
    format!("req_{}", Uuid::new_v4().simple())
}

/// Returns the active request ID for the current HTTP request, or generates a fallback.
pub fn current_request_id() -> String {
    CURRENT_REQUEST_ID
        .try_with(Clone::clone)
        .unwrap_or_else(|_| generate_request_id())
}

/// Middleware that ensures every request/response has a valid `X-Request-Id`
/// and makes it available to handlers and `ApiError` via task-local storage.
pub async fn request_id_middleware(mut request: Request, next: Next) -> Response {
    let inherited = request
        .extensions()
        .get::<crate::http::error::RequestId>()
        .map(|r| r.0.clone());
    let id = inherited.unwrap_or_else(|| {
        request
            .headers()
            .get(&REQUEST_ID_HEADER)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|v| is_valid_opaque_id(v))
            .map(ToOwned::to_owned)
            .unwrap_or_else(generate_request_id)
    });

    request.extensions_mut().insert(RequestId(id.clone()));

    let mut response = CURRENT_REQUEST_ID
        .scope(id.clone(), next.run(request))
        .await;

    if let Ok(header_value) = HeaderValue::from_str(&id) {
        response
            .headers_mut()
            .insert(REQUEST_ID_HEADER, header_value);
    }

    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opaque_id_validation_matches_openapi_regex() {
        assert!(is_valid_opaque_id("abc"));
        assert!(is_valid_opaque_id("req_0123456789abcdef0123456789abcdef"));
        assert!(is_valid_opaque_id("A-1_b"));
        assert!(is_valid_opaque_id(&"a".repeat(64)));

        assert!(!is_valid_opaque_id("ab"));
        assert!(!is_valid_opaque_id("-abc"));
        assert!(!is_valid_opaque_id("_abc"));
        assert!(!is_valid_opaque_id("abc def"));
        assert!(!is_valid_opaque_id("abc/def"));
        assert!(!is_valid_opaque_id(&"a".repeat(65)));
    }

    #[test]
    fn generated_request_id_is_valid_opaque_id() {
        let id = generate_request_id();
        assert!(id.starts_with("req_"));
        assert!(is_valid_opaque_id(&id));
    }
}
