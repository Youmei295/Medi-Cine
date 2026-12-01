pub mod auth;
pub mod error;
pub mod extract;
pub mod extractors;
mod health;
pub mod middleware;
pub mod pagination;
pub mod request_id;
pub mod v1;
pub mod v1_error;

use axum::{
    Json, Router,
    extract::FromRef,
    middleware as axum_middleware,
    routing::{get, post},
};
use serde_json::{Value, json};
use sqlx::PgPool;

use crate::bootstrap::AppState;
use crate::state::AppState as V1State;

impl FromRef<AppState> for PgPool {
    fn from_ref(state: &AppState) -> Self {
        state.pool.clone()
    }
}

pub(crate) fn build(state: AppState, additional: Router<AppState>) -> Router {
    routes(state, additional)
}

fn routes(state: AppState, additional: Router<AppState>) -> Router {
    let v1_feature_router = v1::router()
        .layer(axum_middleware::from_fn(request_id::request_id_middleware))
        .with_state(V1State::new(state.pool.clone()));

    let api = Router::new()
        .route("/capabilities", get(capabilities))
        .route("/auth/sessions", post(crate::modules::identity::login))
        .route(
            "/auth/session",
            get(crate::modules::identity::get_session).delete(crate::modules::identity::logout),
        )
        .with_state(state.clone())
        .merge(v1_feature_router);

    Router::new()
        .route("/health", get(health::liveness))
        .route("/ready", get(health::readiness))
        .merge(additional)
        .with_state(state)
        .nest("/api/v1", api)
        .layer(axum_middleware::from_fn(error::correlate))
}

/// Builds the `/api/v1` router using an injectable `V1State` (used by unit & integration tests).
pub fn router(state: V1State) -> Router {
    Router::new()
        .route("/health", get(health::liveness))
        .route("/ready", get(health::readiness))
        .nest("/api/v1", v1::router())
        .layer(axum_middleware::from_fn(request_id::request_id_middleware))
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
