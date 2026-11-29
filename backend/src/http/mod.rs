pub mod auth;
mod error;
mod health;
mod sessions;

use axum::{
    Json, Router,
    extract::FromRef,
    middleware,
    routing::{get, post},
};
use chrono::{DateTime, Duration, Utc};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pool: PgPool,
    session_ttl: Duration,
    now: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
    login_limits: Arc<sessions::LoginLimits>,
}

impl FromRef<AppState> for PgPool {
    fn from_ref(state: &AppState) -> Self {
        state.pool.clone()
    }
}

pub fn router(pool: PgPool, session_ttl: Duration) -> Router {
    application(
        AppState {
            pool,
            session_ttl,
            now: Arc::new(Utc::now),
            login_limits: Arc::default(),
        },
        Router::new(),
    )
}

fn application(state: AppState, additional: Router<AppState>) -> Router {
    let api = Router::new()
        .route("/capabilities", get(capabilities))
        .route("/auth/sessions", post(sessions::login))
        .route(
            "/auth/session",
            get(sessions::get_session).delete(sessions::logout),
        );
    Router::new()
        .route("/health", get(health::liveness))
        .route("/ready", get(health::readiness))
        .nest("/api/v1", api)
        .merge(additional)
        .layer(middleware::from_fn(error::correlate))
        .with_state(state)
}

async fn capabilities() -> Json<Value> {
    Json(json!({
        "aiEnabled": false, "pushEnabled": false, "holdTtlSeconds": 600,
        "maxSeatsPerHold": 20, "admissionPolicyConfigured": true,
        "ageRatings": ["P", "K", "T13", "T16", "T18"]
    }))
}

#[cfg(test)]
mod tests;
