use std::sync::Arc;

use axum::extract::FromRef;
use sqlx::PgPool;

use crate::http::auth::{AuthVerifier, DbSessionVerifier};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub auth: Arc<dyn AuthVerifier>,
}

impl AppState {
    pub fn new(pool: PgPool) -> Self {
        let auth = Arc::new(DbSessionVerifier::new(pool.clone()));
        Self { pool, auth }
    }

    pub fn with_auth(pool: PgPool, auth: Arc<dyn AuthVerifier>) -> Self {
        Self { pool, auth }
    }
}

impl FromRef<AppState> for PgPool {
    fn from_ref(state: &AppState) -> Self {
        state.pool.clone()
    }
}

impl FromRef<AppState> for Arc<dyn AuthVerifier> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.auth)
    }
}
