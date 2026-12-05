pub mod admission;
pub mod assistant;
pub mod notifications;
pub mod pricing;
pub mod promotions;
pub mod push;
pub mod reports;
pub(crate) mod reservations;
pub mod tickets;

use axum::Router;

use crate::{http::v1_error::ApiError, state::AppState};

/// Builds the /api/v1 router.
pub fn router() -> Router<AppState> {
    Router::new()
        .merge(tickets::router())
        .merge(admission::router())
        .merge(assistant::router())
        .merge(pricing::router())
        .merge(promotions::router())
        .merge(push::router())
        .merge(reports::router())
        .merge(notifications::router())
        .merge(reservations::router())
        .merge(crate::realtime::router())
        .fallback(api_not_found)
}

async fn api_not_found() -> ApiError {
    ApiError::not_found("API endpoint not found")
}
