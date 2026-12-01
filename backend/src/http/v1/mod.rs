use axum::Router;

use crate::{http::v1_error::ApiError, state::AppState};

/// Builds the `/api/v1` router.
///
/// Feature routers (UC10 pricing, UC15 promotions, UC05 tickets, UC12/UC19 admission,
/// UC13 reports, UC16/UC20 notifications) will be merged into this router.
pub fn router() -> Router<AppState> {
    Router::new().fallback(api_not_found)
}

async fn api_not_found() -> ApiError {
    ApiError::not_found("API endpoint not found")
}
