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
use serde_json::Value;
#[cfg(test)]
use serde_json::json;
use sqlx::PgPool;

use crate::bootstrap::AppState;
use crate::domain::assistant::AssistantConfig;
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
    let clock: std::sync::Arc<dyn crate::clock::Clock> =
        std::sync::Arc::new(crate::clock::FunctionClock(state.now.clone()));
    let mut feature_state = V1State::new(state.pool.clone()).with_clock(clock.clone());
    feature_state.admission = std::sync::Arc::new(
        v1::admission::PgAdmissionStore::new(state.pool.clone()).with_clock(clock.clone()),
    );
    feature_state.auth = std::sync::Arc::new(auth::DbSessionVerifier::with_clock(
        state.pool.clone(),
        clock,
    ));
    let v1_feature_router = v1::router()
        .layer(axum_middleware::from_fn(request_id::request_id_middleware))
        .with_state(feature_state);

    let api = Router::new()
        .merge(crate::modules::identity::router())
        .merge(crate::modules::catalogue::api::router())
        .merge(crate::modules::cinema::api::router())
        .merge(crate::modules::scheduling::api::router())
        .merge(crate::modules::review::api::router())
        .route("/capabilities", get(capabilities))
        .route("/auth/sessions", post(crate::modules::identity::login))
        .route(
            "/auth/session",
            get(crate::modules::identity::get_session).delete(crate::modules::identity::logout),
        )
        .layer(axum_middleware::from_fn(request_id::request_id_middleware))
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

async fn capabilities(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> Result<Json<Value>, v1_error::ApiError> {
    let mut value: Value = sqlx::query_scalar("SELECT jsonb_build_object('aiEnabled',(SELECT value FROM system_settings WHERE key='ai_enabled'),'pushEnabled',(SELECT value FROM system_settings WHERE key='push_enabled'),'holdTtlSeconds',(SELECT value FROM system_settings WHERE key='hold_ttl_seconds'),'maxSeatsPerHold',(SELECT value FROM system_settings WHERE key='max_seats_per_hold'),'ageRatings',(SELECT value FROM system_settings WHERE key='age_ratings'),'admissionPolicyConfigured',EXISTS(SELECT 1 FROM system_settings WHERE key='admission_window_minutes' AND value=' {\"before\":30,\"after\":15}'::jsonb))")
        .fetch_one(&state.pool).await?;
    let Some(db_ai_enabled) = value["aiEnabled"].as_bool() else {
        return Err(v1_error::ApiError::service_unavailable(
            "Booking configuration unavailable",
        ));
    };
    if value["ageRatings"].as_array().is_none_or(|a| a.is_empty())
        || value["holdTtlSeconds"].as_u64().is_none_or(|n| n == 0)
        || value["maxSeatsPerHold"].as_u64().is_none_or(|n| n == 0)
        || !value["pushEnabled"].is_boolean()
    {
        return Err(v1_error::ApiError::service_unavailable(
            "Booking configuration unavailable",
        ));
    }
    let effective_ai = AssistantConfig::from_env().effective_ai_enabled(db_ai_enabled);
    value["aiEnabled"] = Value::Bool(effective_ai);
    Ok(Json(value))
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod be04_tests;
#[cfg(test)]
mod uc01_tests;
#[cfg(test)]
mod uc0609_tests;
