pub mod auth;
pub mod error;
pub mod extract;
mod health;
pub mod pagination;
pub mod request_id;
pub mod v1;

use axum::{Router, middleware, routing::get};

use crate::state::AppState;

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health::liveness))
        .route("/ready", get(health::readiness))
        .nest("/api/v1", v1::router())
        .layer(middleware::from_fn(request_id::request_id_middleware))
        .with_state(state)
}
