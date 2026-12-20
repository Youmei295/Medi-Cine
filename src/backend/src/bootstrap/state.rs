use crate::bootstrap::config::DEFAULT_REFRESH_TOKEN_TTL_SECONDS;
use crate::http::middleware::{rate_limit::RateLimiters, security_headers::SecurityHeadersConfig};
use crate::modules::identity::LoginLimits;
use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use std::sync::Arc;

#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) pool: PgPool,
    pub(crate) session_ttl: Duration,
    pub(crate) refresh_token_ttl: Duration,
    pub(crate) cookie_secure: bool,
    pub(crate) security_headers: SecurityHeadersConfig,
    pub(crate) rate_limiters: Arc<RateLimiters>,
    pub(crate) now: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
    pub(crate) login_limits: Arc<LoginLimits>,
}

impl AppState {
    pub(crate) fn new_with_clock(
        pool: PgPool,
        session_ttl: Duration,
        now: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            session_ttl,
            refresh_token_ttl: Duration::seconds(i64::from(DEFAULT_REFRESH_TOKEN_TTL_SECONDS)),
            cookie_secure: false,
            security_headers: SecurityHeadersConfig::default(),
            rate_limiters: Arc::default(),
            now,
            login_limits: Arc::default(),
        }
    }
}
