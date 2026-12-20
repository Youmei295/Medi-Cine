use std::{str::FromStr, time::Duration};

use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};

use crate::bootstrap::config::{
    DEFAULT_DB_ACQUIRE_TIMEOUT_MS, DEFAULT_DB_LOCK_TIMEOUT_MS, DEFAULT_DB_MAX_CONNECTIONS,
    DEFAULT_DB_STATEMENT_TIMEOUT_MS,
};

#[derive(Debug, Clone, Copy)]
pub struct PoolSettings {
    pub statement_timeout_ms: u64,
    pub lock_timeout_ms: u64,
    pub max_connections: u32,
    pub acquire_timeout_ms: u64,
}

impl Default for PoolSettings {
    fn default() -> Self {
        Self {
            statement_timeout_ms: DEFAULT_DB_STATEMENT_TIMEOUT_MS,
            lock_timeout_ms: DEFAULT_DB_LOCK_TIMEOUT_MS,
            max_connections: DEFAULT_DB_MAX_CONNECTIONS,
            acquire_timeout_ms: DEFAULT_DB_ACQUIRE_TIMEOUT_MS,
        }
    }
}

pub fn connect_lazy(database_url: &str) -> Result<PgPool, &'static str> {
    connect_lazy_with_options(database_url, PoolSettings::default())
}

pub fn connect_lazy_with_options(
    database_url: &str,
    settings: PoolSettings,
) -> Result<PgPool, &'static str> {
    let valid_scheme = database_url
        .split_once("://")
        .is_some_and(|(scheme, _)| matches!(scheme, "postgres" | "postgresql"));
    if !valid_scheme {
        return Err("DATABASE_URL must use the postgres:// or postgresql:// scheme");
    }

    let options = PgConnectOptions::from_str(database_url)
        .map_err(|_| "DATABASE_URL is not a valid PostgreSQL connection URL")?
        .options([
            (
                "statement_timeout",
                settings.statement_timeout_ms.to_string(),
            ),
            ("lock_timeout", settings.lock_timeout_ms.to_string()),
        ]);

    Ok(PgPoolOptions::new()
        .max_connections(settings.max_connections.max(1))
        .acquire_timeout(Duration::from_millis(settings.acquire_timeout_ms.max(100)))
        .connect_lazy_with(options))
}
