//! Bounded in-memory rate limiters (no Redis required for single-node backend).
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
};

use axum::{
    extract::{ConnectInfo, Request, State},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Duration, Utc};

use crate::http::v1_error::ApiError;

const MAX_KEYS_PER_LIMITER: usize = 10_000;

#[derive(Debug, Clone)]
struct WindowEntry {
    window_start: DateTime<Utc>,
    count: u32,
}

#[derive(Debug)]
pub struct WindowLimiter {
    limit: u32,
    window: Duration,
    max_keys: usize,
    entries: Mutex<HashMap<String, WindowEntry>>,
}

impl WindowLimiter {
    pub fn new(limit: u32, window_seconds: i64) -> Self {
        Self {
            limit: limit.max(1),
            window: Duration::seconds(window_seconds.max(1)),
            max_keys: MAX_KEYS_PER_LIMITER,
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// Checks and consumes one slot for `key`. Returns `Ok(())` if allowed, or
    /// `Err(retry_after_seconds)` if the limit for the current window is exceeded.
    pub fn check(&self, key: &str, now: DateTime<Utc>) -> Result<(), u32> {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if map.len() >= self.max_keys && !map.contains_key(key) {
            let cutoff = now - self.window;
            map.retain(|_, entry| entry.window_start > cutoff);
            if map.len() >= self.max_keys
                && let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, entry)| entry.window_start)
                    .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }

        if let Some(entry) = map.get_mut(key) {
            if now - entry.window_start >= self.window {
                entry.window_start = now;
                entry.count = 1;
                return Ok(());
            }
            if entry.count >= self.limit {
                let elapsed = (now - entry.window_start).num_seconds().max(0);
                let retry_after = (self.window.num_seconds() - elapsed).max(1) as u32;
                return Err(retry_after);
            }
            entry.count += 1;
            return Ok(());
        }

        map.insert(
            key.to_owned(),
            WindowEntry {
                window_start: now,
                count: 1,
            },
        );
        Ok(())
    }
}

/// Shared rate-limiter suite wired into HTTP middleware and domain handlers.
#[derive(Debug)]
pub struct RateLimiters {
    pub global_ip: WindowLimiter,
    pub auth_ip: WindowLimiter,
    pub auth_ip_account: WindowLimiter,
    pub auth_account: WindowLimiter,
    pub seat_hold: WindowLimiter,
    pub payment_initiate: WindowLimiter,
    pub payment_query: WindowLimiter,
    pub ticket_lookup: WindowLimiter,
    pub fallback_ip: Option<IpAddr>,
}

fn env_u32(name: &str, default: u32) -> u32 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(default)
}

impl Default for RateLimiters {
    fn default() -> Self {
        Self::from_env()
    }
}

impl RateLimiters {
    pub fn from_env() -> Self {
        Self {
            global_ip: WindowLimiter::new(env_u32("RATE_LIMIT_GLOBAL_PER_MINUTE", 300), 60),
            auth_ip: WindowLimiter::new(env_u32("RATE_LIMIT_AUTH_IP_PER_MINUTE", 20), 60),
            auth_ip_account: WindowLimiter::new(
                env_u32("RATE_LIMIT_AUTH_IP_ACCOUNT_PER_15M", 10),
                15 * 60,
            ),
            auth_account: WindowLimiter::new(
                env_u32("RATE_LIMIT_AUTH_ACCOUNT_PER_15M", 20),
                15 * 60,
            ),
            seat_hold: WindowLimiter::new(env_u32("RATE_LIMIT_HOLD_PER_10M", 10), 10 * 60),
            payment_initiate: WindowLimiter::new(
                env_u32("RATE_LIMIT_PAYMENT_INIT_PER_MINUTE", 10),
                60,
            ),
            payment_query: WindowLimiter::new(
                env_u32("RATE_LIMIT_PAYMENT_QUERY_PER_MINUTE", 60),
                60,
            ),
            ticket_lookup: WindowLimiter::new(
                env_u32("RATE_LIMIT_TICKET_LOOKUP_PER_MINUTE", 90),
                60,
            ),
            fallback_ip: None,
        }
    }

    pub fn with_fallback_ip(mut self, ip: IpAddr) -> Self {
        self.fallback_ip = Some(ip);
        self
    }

    pub fn check_global_ip(&self, ip: IpAddr, now: DateTime<Utc>) -> Result<(), ApiError> {
        self.global_ip
            .check(&ip.to_string(), now)
            .map_err(|retry| rate_limited(retry, "Global request rate limit exceeded"))
    }

    pub fn check_auth_ip(&self, ip: IpAddr, now: DateTime<Utc>) -> Result<(), ApiError> {
        self.auth_ip
            .check(&ip.to_string(), now)
            .map_err(|retry| rate_limited(retry, "Too many authentication requests"))
    }

    pub fn check_auth_ip_and_account(
        &self,
        ip: IpAddr,
        normalized_email: &str,
        now: DateTime<Utc>,
    ) -> Result<(), ApiError> {
        self.check_auth_ip(ip, now)?;
        let combined = format!("{ip}|{normalized_email}");
        self.auth_ip_account
            .check(&combined, now)
            .map_err(|retry| rate_limited(retry, "Too many attempts for this account"))?;
        self.auth_account
            .check(normalized_email, now)
            .map_err(|retry| rate_limited(retry, "Too many attempts for this account"))?;
        Ok(())
    }

    pub fn check_seat_hold(&self, user_id: i64, now: DateTime<Utc>) -> Result<(), ApiError> {
        self.seat_hold
            .check(&user_id.to_string(), now)
            .map_err(|retry| rate_limited(retry, "Too many seat hold attempts"))
    }

    pub fn check_payment_initiate(&self, user_id: i64, now: DateTime<Utc>) -> Result<(), ApiError> {
        self.payment_initiate
            .check(&user_id.to_string(), now)
            .map_err(|retry| rate_limited(retry, "Too many payment initiation requests"))
    }

    pub fn check_payment_query(&self, user_id: i64, now: DateTime<Utc>) -> Result<(), ApiError> {
        self.payment_query
            .check(&user_id.to_string(), now)
            .map_err(|retry| rate_limited(retry, "Too many payment status requests"))
    }

    pub fn check_ticket_lookup(&self, actor_id: i64, now: DateTime<Utc>) -> Result<(), ApiError> {
        self.ticket_lookup
            .check(&actor_id.to_string(), now)
            .map_err(|retry| rate_limited(retry, "Too many ticket lookup requests"))
    }
}

fn rate_limited(retry_after: u32, message: &str) -> ApiError {
    ApiError::new(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED", message)
        .with_retry_after(retry_after)
}

#[derive(Clone)]
pub struct GlobalRateLimitState {
    pub limiters: Arc<RateLimiters>,
    pub now: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
}

/// Global per-IP middleware. Skips `/health` and `/ready`.
/// Uses `Option<ConnectInfo<SocketAddr>>` so `oneshot` tests without socket info do not fail.
pub async fn global_ip_rate_limit(
    State(state): State<GlobalRateLimitState>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path();
    if path == "/health" || path == "/ready" {
        return next.run(req).await;
    }

    let ip = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0.ip())
        .or(state.limiters.fallback_ip);

    if let Some(ip) = ip
        && let Err(err) = state.limiters.check_global_ip(ip, (state.now)())
    {
        return err.into_response();
    }

    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn window_limiter_enforces_limit_and_resets_after_window() {
        let limiter = WindowLimiter::new(2, 60);
        let t0 = Utc::now();
        assert!(limiter.check("k1", t0).is_ok());
        assert!(limiter.check("k1", t0 + Duration::seconds(1)).is_ok());
        let retry = limiter.check("k1", t0 + Duration::seconds(10)).unwrap_err();
        assert_eq!(retry, 50);
        assert!(limiter.check("k1", t0 + Duration::seconds(60)).is_ok());
    }

    #[test]
    fn auth_limiter_combines_ip_and_account() {
        let limiters = RateLimiters {
            auth_ip: WindowLimiter::new(100, 60),
            auth_ip_account: WindowLimiter::new(2, 900),
            auth_account: WindowLimiter::new(3, 900),
            ..RateLimiters::default()
        };
        let ip1 = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1));
        let ip2 = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 2));
        let now = Utc::now();
        assert!(
            limiters
                .check_auth_ip_and_account(ip1, "a@x.com", now)
                .is_ok()
        );
        assert!(
            limiters
                .check_auth_ip_and_account(ip1, "a@x.com", now)
                .is_ok()
        );
        assert_eq!(
            limiters
                .check_auth_ip_and_account(ip1, "a@x.com", now)
                .unwrap_err()
                .status,
            StatusCode::TOO_MANY_REQUESTS
        );
        // Different IP still gets 1 more before account-wide limit (3) triggers.
        assert!(
            limiters
                .check_auth_ip_and_account(ip2, "a@x.com", now)
                .is_ok()
        );
        assert_eq!(
            limiters
                .check_auth_ip_and_account(ip2, "a@x.com", now)
                .unwrap_err()
                .status,
            StatusCode::TOO_MANY_REQUESTS
        );
    }

    #[test]
    fn window_limiter_evicts_when_full() {
        let mut limiter = WindowLimiter::new(5, 60);
        limiter.max_keys = 3;
        let now = Utc::now();
        assert!(limiter.check("a", now).is_ok());
        assert!(limiter.check("b", now + Duration::seconds(1)).is_ok());
        assert!(limiter.check("c", now + Duration::seconds(2)).is_ok());
        assert!(limiter.check("d", now + Duration::seconds(3)).is_ok());
        let map = limiter.entries.lock().unwrap();
        assert!(map.len() <= 3);
        assert!(map.contains_key("d"));
    }
}
