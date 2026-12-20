use crate::{
    bootstrap::{AppState, config::Config},
    http::{
        self,
        middleware::{rate_limit::RateLimiters, security_headers::SecurityHeadersConfig},
    },
};
use axum::Router;
use chrono::Duration;
use sqlx::PgPool;
use std::sync::Arc;

pub fn router(pool: PgPool, session_ttl: Duration) -> Router {
    http::build(
        AppState::new_with_clock(pool, session_ttl, Arc::new(chrono::Utc::now)),
        Router::new(),
    )
}

pub fn router_with_config(pool: PgPool, config: &Config) -> Router {
    let security_headers = SecurityHeadersConfig {
        hsts_enabled: config.hsts_enabled,
        cors_allowed_origins: config.cors_allowed_origins.clone(),
    };
    http::build(
        AppState {
            pool,
            session_ttl: config.session_ttl,
            refresh_token_ttl: config.refresh_token_ttl,
            cookie_secure: config.cookie_secure,
            security_headers,
            rate_limiters: Arc::new(RateLimiters::from_env()),
            now: Arc::new(chrono::Utc::now),
            login_limits: Arc::default(),
        },
        Router::new(),
    )
}
