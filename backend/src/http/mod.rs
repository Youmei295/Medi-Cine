pub mod auth;
pub(crate) mod error;
pub mod extractors;
mod health;
pub mod middleware;

use axum::{
    Json, Router,
    extract::FromRef,
    middleware as axum_middleware,
    routing::{get, post},
};
use serde_json::{Value, json};
use sqlx::PgPool;

use crate::bootstrap::AppState;

impl FromRef<AppState> for PgPool {
    fn from_ref(state: &AppState) -> Self {
        state.pool.clone()
    }
}

pub(crate) fn build(state: AppState, additional: Router<AppState>) -> Router {
    routes(state, additional)
}

fn routes(state: AppState, additional: Router<AppState>) -> Router {
    let api = Router::new()
        .route("/capabilities", get(capabilities))
        .route("/auth/sessions", post(crate::modules::identity::login))
        .route(
            "/auth/session",
            get(crate::modules::identity::get_session).delete(crate::modules::identity::logout),
        );
    Router::new()
        .route("/health", get(health::liveness))
        .route("/ready", get(health::readiness))
        .nest("/api/v1", api)
        .merge(additional)
        .layer(axum_middleware::from_fn(error::correlate))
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

#[cfg(test)]
mod be04_tests;
