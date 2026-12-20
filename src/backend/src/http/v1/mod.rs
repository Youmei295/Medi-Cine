pub mod admission;
pub mod assistant;
pub mod notifications;
pub mod pricing;
pub mod promotions;
pub mod push;
pub mod reports;
pub(crate) mod reservations;
pub mod tickets;

use axum::{Router, extract::DefaultBodyLimit};

use crate::{http::v1_error::ApiError, state::AppState};

const BODY_LIMIT_SMALL: usize = 16 * 1024;
const BODY_LIMIT_MEDIUM: usize = 32 * 1024;
const BODY_LIMIT_ADMIN: usize = 256 * 1024;

/// Builds the /api/v1 router.
pub fn router() -> Router<AppState> {
    let small = Router::new()
        .merge(tickets::router())
        .merge(admission::router())
        .layer(DefaultBodyLimit::max(BODY_LIMIT_SMALL));

    let medium = Router::new()
        .merge(assistant::router())
        .merge(push::router())
        .merge(notifications::router())
        .layer(DefaultBodyLimit::max(BODY_LIMIT_MEDIUM));

    let admin = Router::new()
        .merge(pricing::router())
        .merge(promotions::router())
        .merge(reports::router())
        .layer(DefaultBodyLimit::max(BODY_LIMIT_ADMIN));

    Router::new()
        .merge(small)
        .merge(medium)
        .merge(admin)
        .merge(reservations::router())
        .merge(crate::realtime::router())
        .fallback(api_not_found)
}

async fn api_not_found() -> ApiError {
    ApiError::not_found("API endpoint not found")
}
