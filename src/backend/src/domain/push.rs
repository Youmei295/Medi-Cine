use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::{
    domain::notifications::{NotificationType, RelatedResourceType},
    http::{request_id::is_valid_opaque_id, v1_error::ErrorDetail},
};

pub const MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER: usize = 10;
pub const MAX_PUSH_DISPATCH_ATTEMPTS: i32 = 5;
pub const DEFAULT_PUSH_ALLOWED_HOSTS: &[&str] = &[
    "fcm.googleapis.com",
    ".push.services.mozilla.com",
    ".notify.windows.com",
    "web.push.apple.com",
];

/// OpenAPI `PushInput` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PushInput {
    pub device_id: String,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

/// OpenAPI `PushSubscription` schema (never exposes `endpoint`, `p256dh`, or `auth`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushSubscriptionDto {
    pub id: String,
    pub device_id: String,
    pub active: bool,
    pub created_at: DateTime<Utc>,
}

/// Minimal sanitized Web Push payload (no QR text, no tokens, no secrets).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushPayload {
    pub notification_id: String,
    #[serde(rename = "type")]
    pub notification_type: NotificationType,
    pub title: String,
    pub summary: String,
    pub related_type: RelatedResourceType,
    pub related_id: String,
}

/// Durable dispatch status stored in `push_dispatches`.
/// Intentionally omits `DELIVERED` or `DISPLAYED` because server submission
/// cannot prove client device display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PushDispatchStatus {
    Queued,
    Submitted,
    Retrying,
    Failed,
    StaleDeactivated,
    Skipped,
}

impl PushDispatchStatus {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "QUEUED" => Some(Self::Queued),
            "SUBMITTED" => Some(Self::Submitted),
            "RETRYING" => Some(Self::Retrying),
            "FAILED" => Some(Self::Failed),
            "STALE_DEACTIVATED" => Some(Self::StaleDeactivated),
            "SKIPPED" => Some(Self::Skipped),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "QUEUED",
            Self::Submitted => "SUBMITTED",
            Self::Retrying => "RETRYING",
            Self::Failed => "FAILED",
            Self::StaleDeactivated => "STALE_DEACTIVATED",
            Self::Skipped => "SKIPPED",
        }
    }
}

/// Runtime VAPID and egress allowlist configuration for UC20.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushConfig {
    pub vapid_public_key: Option<String>,
    pub vapid_private_key: Option<String>,
    pub vapid_subject: Option<String>,
    pub allowed_hosts: Vec<String>,
}

impl PushConfig {
    pub fn from_env() -> Self {
        let vapid_public_key = read_non_empty_env("PUSH_VAPID_PUBLIC_KEY")
            .or_else(|| read_non_empty_env("VAPID_PUBLIC_KEY"));
        let vapid_private_key = read_non_empty_env("PUSH_VAPID_PRIVATE_KEY")
            .or_else(|| read_non_empty_env("VAPID_PRIVATE_KEY"));
        let vapid_subject = read_non_empty_env("PUSH_VAPID_SUBJECT")
            .or_else(|| read_non_empty_env("VAPID_SUBJECT"));

        let allowed_hosts = match read_non_empty_env("PUSH_ALLOWED_HOSTS") {
            Some(raw) => {
                let parsed: Vec<String> = raw
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .collect();
                if parsed.is_empty() {
                    default_allowed_hosts()
                } else {
                    parsed
                }
            }
            None => default_allowed_hosts(),
        };

        Self {
            vapid_public_key,
            vapid_private_key,
            vapid_subject,
            allowed_hosts,
        }
    }

    pub fn is_configured(&self) -> bool {
        self.vapid_public_key
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
            && self
                .vapid_private_key
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            && self
                .vapid_subject
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            && !self.allowed_hosts.is_empty()
    }

    pub fn for_testing(allowed_hosts: Vec<String>) -> Self {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        use p256::{SecretKey, elliptic_curve::sec1::ToEncodedPoint};

        let raw_private = [7u8; 32];
        let secret = SecretKey::from_slice(&raw_private).expect("valid test VAPID P-256 key");
        let public = secret.public_key().to_encoded_point(false);

        Self {
            vapid_public_key: Some(URL_SAFE_NO_PAD.encode(public.as_bytes())),
            vapid_private_key: Some(URL_SAFE_NO_PAD.encode(raw_private)),
            vapid_subject: Some("mailto:push@medi-cine.local".to_owned()),
            allowed_hosts,
        }
    }
}

fn default_allowed_hosts() -> Vec<String> {
    DEFAULT_PUSH_ALLOWED_HOSTS
        .iter()
        .map(|s| (*s).to_owned())
        .collect()
}

fn read_non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

/// Validates a Web Push endpoint against HTTPS, SSRF, and allowlist rules.
pub fn validate_push_endpoint(endpoint: &str, allowed_hosts: &[String]) -> Result<(), String> {
    if endpoint.is_empty() || endpoint.len() > 2048 || endpoint.chars().count() > 2048 {
        return Err("Endpoint must be between 1 and 2048 characters".to_owned());
    }
    if !endpoint.starts_with("https://") {
        return Err("Endpoint must start with https://".to_owned());
    }

    let url = Url::parse(endpoint).map_err(|_| "Endpoint must be a valid HTTPS URL".to_owned())?;
    if url.scheme() != "https" {
        return Err("Endpoint scheme must be https".to_owned());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Endpoint must not include userinfo credentials".to_owned());
    }
    if url.port().is_some_and(|port| port != 443) {
        return Err("Endpoint must use the default HTTPS port 443".to_owned());
    }

    let domain = match url.host() {
        Some(Host::Domain(domain)) => domain,
        Some(Host::Ipv4(_) | Host::Ipv6(_)) => {
            return Err("Endpoint host must be a domain name, not an IP literal".to_owned());
        }
        None => return Err("Endpoint must include a valid host".to_owned()),
    };

    let host = domain.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return Err("Endpoint host must not be empty".to_owned());
    }
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err("Endpoint host cannot target local or internal domains".to_owned());
    }

    let allowed = allowed_hosts.iter().any(|raw_rule| {
        let rule = raw_rule.trim().trim_end_matches('.').to_ascii_lowercase();
        if rule.is_empty() {
            return false;
        }
        if rule.starts_with('.') {
            host.ends_with(&rule) && host.len() > rule.len()
        } else {
            host == rule
        }
    });

    if !allowed {
        return Err("Endpoint host is not in the configured push-service allowlist".to_owned());
    }

    Ok(())
}

/// Validates `PushInput` fields and returns all OpenAPI `ErrorDetail` violations.
pub fn validate_push_input(input: &PushInput, allowed_hosts: &[String]) -> Vec<ErrorDetail> {
    let mut details = Vec::new();

    if !is_valid_opaque_id(&input.device_id) {
        details.push(ErrorDetail::new(
            "deviceId",
            "deviceId must be 3 to 64 characters matching ^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$",
        ));
    }

    if let Err(reason) = validate_push_endpoint(&input.endpoint, allowed_hosts) {
        details.push(ErrorDetail::new("endpoint", reason));
    }

    if !(40..=256).contains(&input.p256dh.len()) || !input.p256dh.bytes().all(is_base64url_byte) {
        details.push(ErrorDetail::new(
            "p256dh",
            "p256dh must be 40 to 256 base64url characters",
        ));
    }

    if !(16..=128).contains(&input.auth.len()) || !input.auth.bytes().all(is_base64url_byte) {
        details.push(ErrorDetail::new(
            "auth",
            "auth must be 16 to 128 base64url characters",
        ));
    }

    details
}

fn is_base64url_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

/// Computes bounded exponential backoff in seconds for transient push failures.
pub fn compute_retry_backoff_seconds(attempts: i32) -> i64 {
    (30 * (1i64 << attempts.saturating_sub(1).clamp(0, 4))).min(300)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_hosts() -> Vec<String> {
        DEFAULT_PUSH_ALLOWED_HOSTS
            .iter()
            .map(|s| (*s).to_owned())
            .collect()
    }

    #[test]
    fn endpoint_validation_allows_configured_push_services() {
        let hosts = default_hosts();
        assert!(
            validate_push_endpoint("https://fcm.googleapis.com/fcm/send/abc123", &hosts).is_ok()
        );
        assert!(
            validate_push_endpoint(
                "https://updates.push.services.mozilla.com/wpush/v2/x",
                &hosts
            )
            .is_ok()
        );
        assert!(
            validate_push_endpoint("https://wns2-sg2p.notify.windows.com/w/?token=1", &hosts)
                .is_ok()
        );
        assert!(validate_push_endpoint("https://web.push.apple.com/QBSomething", &hosts).is_ok());
    }

    #[test]
    fn endpoint_validation_rejects_ssrf_and_unlisted_hosts() {
        let hosts = default_hosts();
        assert!(validate_push_endpoint("http://fcm.googleapis.com/send/1", &hosts).is_err());
        assert!(validate_push_endpoint("https://127.0.0.1/push", &hosts).is_err());
        assert!(validate_push_endpoint("https://[::1]/push", &hosts).is_err());
        assert!(validate_push_endpoint("https://169.254.169.254/latest", &hosts).is_err());
        assert!(validate_push_endpoint("https://localhost/push", &hosts).is_err());
        assert!(validate_push_endpoint("https://sub.localhost/push", &hosts).is_err());
        assert!(validate_push_endpoint("https://service.local/push", &hosts).is_err());
        assert!(validate_push_endpoint("https://meta.internal/push", &hosts).is_err());
        assert!(
            validate_push_endpoint("https://user:pass@fcm.googleapis.com/push", &hosts).is_err()
        );
        assert!(validate_push_endpoint("https://fcm.googleapis.com:8443/push", &hosts).is_err());
        assert!(validate_push_endpoint("https://evil.example.com/push", &hosts).is_err());
        assert!(
            validate_push_endpoint("https://evilpush.services.mozilla.com/push", &hosts).is_err()
        );
        // Strict subdomain suffix requires a prefix before `.push.services.mozilla.com`
        assert!(validate_push_endpoint("https://push.services.mozilla.com/push", &hosts).is_err());

        // Even if explicitly allowlisted, localhost/local/internal are still rejected
        let permissive = vec![
            "localhost".to_owned(),
            "push.local".to_owned(),
            "push.internal".to_owned(),
        ];
        assert!(validate_push_endpoint("https://localhost/push", &permissive).is_err());
        assert!(validate_push_endpoint("https://push.local/push", &permissive).is_err());
        assert!(validate_push_endpoint("https://push.internal/push", &permissive).is_err());
    }

    #[test]
    fn push_input_validation_checks_all_fields() {
        let hosts = default_hosts();
        let valid = PushInput {
            device_id: "dev_demo_01".to_owned(),
            endpoint: "https://fcm.googleapis.com/fcm/send/demo".to_owned(),
            p256dh: "A".repeat(65),
            auth: "B".repeat(22),
        };
        assert!(validate_push_input(&valid, &hosts).is_empty());

        let invalid = PushInput {
            device_id: "-bad".to_owned(),
            endpoint: "http://localhost/bad".to_owned(),
            p256dh: "short".to_owned(),
            auth: "bad+slash/=".to_owned(),
        };
        let details = validate_push_input(&invalid, &hosts);
        assert_eq!(details.len(), 4);
        assert_eq!(details[0].field, "deviceId");
        assert_eq!(details[1].field, "endpoint");
        assert_eq!(details[2].field, "p256dh");
        assert_eq!(details[3].field, "auth");
    }

    #[test]
    fn retry_backoff_is_bounded() {
        assert_eq!(compute_retry_backoff_seconds(0), 30);
        assert_eq!(compute_retry_backoff_seconds(1), 30);
        assert_eq!(compute_retry_backoff_seconds(2), 60);
        assert_eq!(compute_retry_backoff_seconds(3), 120);
        assert_eq!(compute_retry_backoff_seconds(4), 240);
        assert_eq!(compute_retry_backoff_seconds(5), 300);
        assert_eq!(compute_retry_backoff_seconds(10), 300);
    }
}
