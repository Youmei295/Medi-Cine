use crate::{bootstrap::AppState, http};
use axum::Router;
use chrono::Duration;
use sqlx::PgPool;
use std::sync::Arc;

pub fn router(pool: PgPool, session_ttl: Duration) -> Router {
    http::build(
        AppState {
            pool,
            session_ttl,
            now: Arc::new(chrono::Utc::now),
            login_limits: Arc::default(),
        },
        Router::new(),
    )
}
