use axum::{
    extract::{Request, State},
    http::{HeaderName, HeaderValue, Method, header},
    middleware::Next,
    response::Response,
};
use tower_http::cors::CorsLayer;

#[derive(Debug, Clone, Default)]
pub struct SecurityHeadersConfig {
    pub hsts_enabled: bool,
    pub cors_allowed_origins: Vec<String>,
}

impl SecurityHeadersConfig {
    pub fn from_env() -> Self {
        let app_env = std::env::var("APP_ENV")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let hsts_enabled = match std::env::var("HSTS_ENABLED") {
            Ok(v) => matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"),
            Err(_) => app_env == "production",
        };
        let cors_allowed_origins = std::env::var("CORS_ALLOWED_ORIGINS")
            .ok()
            .and_then(|raw| crate::bootstrap::config::parse_cors_origins(&raw).ok())
            .unwrap_or_default();
        Self {
            hsts_enabled,
            cors_allowed_origins,
        }
    }
}

pub async fn security_headers_middleware(
    State(cfg): State<SecurityHeadersConfig>,
    req: Request,
    next: Next,
) -> Response {
    let mut response = next.run(req).await;
    apply_security_headers(response.headers_mut(), cfg.hsts_enabled);
    response
}

pub fn apply_security_headers(headers: &mut axum::http::HeaderMap, hsts_enabled: bool) {
    headers
        .entry(header::X_CONTENT_TYPE_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("nosniff"));
    headers
        .entry(header::REFERRER_POLICY)
        .or_insert_with(|| HeaderValue::from_static("no-referrer"));
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert_with(|| HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"));
    headers
        .entry(HeaderName::from_static("permissions-policy"))
        .or_insert_with(|| HeaderValue::from_static("camera=(), microphone=(), geolocation=()"));
    if hsts_enabled {
        headers
            .entry(header::STRICT_TRANSPORT_SECURITY)
            .or_insert_with(|| HeaderValue::from_static("max-age=31536000; includeSubDomains"));
    }
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert_with(|| HeaderValue::from_static("no-store"));
}

/// Builds a strict CORS layer when `origins` is non-empty.
/// When empty (same-origin default), returns `None` so CORS remains disabled.
pub fn build_cors_layer(origins: &[String]) -> Option<CorsLayer> {
    if origins.is_empty() {
        return None;
    }
    let parsed: Vec<HeaderValue> = origins
        .iter()
        .filter_map(|origin| HeaderValue::from_str(origin).ok())
        .collect();
    if parsed.is_empty() {
        return None;
    }
    Some(
        CorsLayer::new()
            .allow_origin(parsed)
            .allow_credentials(true)
            .allow_methods([
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
                Method::OPTIONS,
            ])
            .allow_headers([
                header::AUTHORIZATION,
                header::CONTENT_TYPE,
                HeaderName::from_static("idempotency-key"),
                HeaderName::from_static("x-requested-with"),
            ])
            .expose_headers([HeaderName::from_static("x-request-id"), header::RETRY_AFTER]),
    )
}
