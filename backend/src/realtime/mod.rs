//! Real-time transport.
pub(crate) mod inventory;
mod seats;

use axum::{Router, routing::get};

use crate::state::AppState;

pub(crate) fn router() -> Router<AppState> {
    Router::new().route("/realtime/seats", get(seats::upgrade))
}
