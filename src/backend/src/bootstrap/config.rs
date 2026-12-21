use std::env::{self, VarError};
use std::net::SocketAddr;

pub const DEFAULT_ACCESS_TOKEN_TTL_SECONDS: u32 = 15 * 60;
pub const DEFAULT_REFRESH_TOKEN_TTL_SECONDS: u32 = 7 * 24 * 3600;
pub const DEFAULT_DB_STATEMENT_TIMEOUT_MS: u64 = 10_000;
pub const DEFAULT_DB_LOCK_TIMEOUT_MS: u64 = 3_000;
pub const DEFAULT_DB_MAX_CONNECTIONS: u32 = 20;
pub const DEFAULT_DB_ACQUIRE_TIMEOUT_MS: u64 = 5_000;

pub struct Config {
    pub session_ttl: chrono::Duration,
    pub refresh_token_ttl: chrono::Duration,
    pub cookie_secure: bool,
    pub hsts_enabled: bool,
    pub cors_allowed_origins: Vec<String>,
    pub db_statement_timeout_ms: u64,
    pub db_lock_timeout_ms: u64,
    pub db_max_connections: u32,
    pub db_acquire_timeout_ms: u64,
    pub app_env: String,
    pub bind_addr: SocketAddr,
    pub database_url: String,
}

fn parse_positive_u32(name: &str, default: u32) -> Result<u32, &'static str> {
    match env::var(name) {
        Ok(value) => value
            .parse::<u32>()
            .ok()
            .filter(|v| *v > 0)
            .ok_or("Numeric configuration must be a positive integer"),
        Err(VarError::NotPresent) => Ok(default),
        Err(VarError::NotUnicode(_)) => Err("Configuration value must be valid Unicode"),
    }
}

fn parse_positive_u64(name: &str, default: u64) -> Result<u64, &'static str> {
    match env::var(name) {
        Ok(value) => value
            .parse::<u64>()
            .ok()
            .filter(|v| *v > 0)
            .ok_or("Numeric configuration must be a positive integer"),
        Err(VarError::NotPresent) => Ok(default),
        Err(VarError::NotUnicode(_)) => Err("Configuration value must be valid Unicode"),
    }
}

fn parse_bool(name: &str, default: bool) -> Result<bool, &'static str> {
    match env::var(name) {
        Ok(value) => match value.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" => Ok(true),
            "0" | "false" | "no" => Ok(false),
            _ => Err("Boolean configuration must be true or false"),
        },
        Err(VarError::NotPresent) => Ok(default),
        Err(VarError::NotUnicode(_)) => Err("Configuration value must be valid Unicode"),
    }
}

pub fn parse_cors_origins(raw: &str) -> Result<Vec<String>, &'static str> {
    let mut origins = Vec::new();
    for part in raw.split(',') {
        let trimmed = part.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        let parsed =
            url::Url::parse(trimmed).map_err(|_| "Invalid origin in CORS_ALLOWED_ORIGINS")?;
        if !matches!(parsed.scheme(), "http" | "https")
            || parsed.host().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.path() != "/"
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err("CORS_ALLOWED_ORIGINS entries must be bare http(s) origins");
        }
        origins.push(trimmed.to_owned());
    }
    Ok(origins)
}

fn is_weak_or_placeholder_secret(value: &str) -> bool {
    let normalized = value.trim().to_ascii_lowercase();
    normalized.is_empty()
        || normalized.len() < 16
        || matches!(
            normalized.as_str(),
            "changeme"
                | "change-me"
                | "test-secret"
                | "dev-secret"
                | "medi_cine_dev_password"
                | "placeholder"
        )
}

impl Config {
    pub fn from_env() -> Result<Self, &'static str> {
        let database_url = env::var("DATABASE_URL")
            .map_err(|_| "Set DATABASE_URL to a PostgreSQL connection URL")?;

        let bind_addr = match env::var("BIND_ADDR") {
            Ok(value) => value
                .parse()
                .map_err(|_| "BIND_ADDR must be an IP address and port")?,
            Err(VarError::NotPresent) => SocketAddr::from(([127, 0, 0, 1], 3000)),
            Err(VarError::NotUnicode(_)) => return Err("BIND_ADDR must be valid Unicode"),
        };

        let app_env = match env::var("APP_ENV") {
            Ok(value) => value.trim().to_ascii_lowercase(),
            Err(VarError::NotPresent) => "development".to_owned(),
            Err(VarError::NotUnicode(_)) => return Err("APP_ENV must be valid Unicode"),
        };

        let access_seconds = match env::var("ACCESS_TOKEN_TTL_SECONDS") {
            Ok(value) => value
                .parse::<u32>()
                .ok()
                .filter(|s| *s > 0)
                .ok_or("ACCESS_TOKEN_TTL_SECONDS must be a positive integer")?,
            Err(VarError::NotPresent) => match env::var("SESSION_TTL_SECONDS") {
                Ok(value) => value
                    .parse::<u32>()
                    .ok()
                    .filter(|s| *s > 0)
                    .ok_or("SESSION_TTL_SECONDS must be a positive integer")?,
                Err(VarError::NotPresent) => DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
                Err(VarError::NotUnicode(_)) => {
                    return Err("SESSION_TTL_SECONDS must be valid Unicode");
                }
            },
            Err(VarError::NotUnicode(_)) => {
                return Err("ACCESS_TOKEN_TTL_SECONDS must be valid Unicode");
            }
        };

        let refresh_seconds = parse_positive_u32(
            "REFRESH_TOKEN_TTL_SECONDS",
            DEFAULT_REFRESH_TOKEN_TTL_SECONDS,
        )?;

        let cookie_secure = parse_bool("COOKIE_SECURE", true)?;
        let hsts_enabled = parse_bool("HSTS_ENABLED", app_env == "production")?;

        let cors_allowed_origins = match env::var("CORS_ALLOWED_ORIGINS") {
            Ok(raw) => parse_cors_origins(&raw)?,
            Err(VarError::NotPresent) => Vec::new(),
            Err(VarError::NotUnicode(_)) => {
                return Err("CORS_ALLOWED_ORIGINS must be valid Unicode");
            }
        };

        let db_statement_timeout_ms =
            parse_positive_u64("DB_STATEMENT_TIMEOUT_MS", DEFAULT_DB_STATEMENT_TIMEOUT_MS)?;
        let db_lock_timeout_ms =
            parse_positive_u64("DB_LOCK_TIMEOUT_MS", DEFAULT_DB_LOCK_TIMEOUT_MS)?;
        let db_max_connections =
            parse_positive_u32("DB_MAX_CONNECTIONS", DEFAULT_DB_MAX_CONNECTIONS)?;
        let db_acquire_timeout_ms =
            parse_positive_u64("DB_ACQUIRE_TIMEOUT_MS", DEFAULT_DB_ACQUIRE_TIMEOUT_MS)?;

        if app_env == "production" {
            if !cookie_secure {
                return Err("COOKIE_SECURE must be true in production");
            }
            let secrets_var = env::var("MOCK_GATEWAY_WEBHOOK_SECRETS").ok();
            let single_var = env::var("MOCK_GATEWAY_WEBHOOK_SECRET").ok();
            let has_strong_secret = secrets_var.as_deref().is_some_and(|raw| {
                raw.split(',').any(|entry| {
                    entry
                        .split_once(':')
                        .is_some_and(|(_, s)| !is_weak_or_placeholder_secret(s))
                })
            }) || single_var
                .as_deref()
                .is_some_and(|s| !is_weak_or_placeholder_secret(s));
            if !has_strong_secret {
                return Err("Production requires a strong payment webhook secret (>= 16 chars)");
            }
        }

        Ok(Self {
            session_ttl: chrono::Duration::seconds(i64::from(access_seconds)),
            refresh_token_ttl: chrono::Duration::seconds(i64::from(refresh_seconds)),
            cookie_secure,
            hsts_enabled,
            cors_allowed_origins,
            db_statement_timeout_ms,
            db_lock_timeout_ms,
            db_max_connections,
            db_acquire_timeout_ms,
            app_env,
            bind_addr,
            database_url,
        })
    }
}
