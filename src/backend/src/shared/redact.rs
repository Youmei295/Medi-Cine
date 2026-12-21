//! Utilities to prevent leaking tokens, passwords, secrets, or payment data into logs.
use std::fmt;

use serde_json::Value;

/// Wrapper that always renders as `[REDACTED]` in `Debug` and `Display`.
#[derive(Clone, PartialEq, Eq)]
pub struct Redacted<T>(pub T);

impl<T> Redacted<T> {
    pub fn new(value: T) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &T {
        &self.0
    }
}

impl<T> fmt::Debug for Redacted<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl<T> fmt::Display for Redacted<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

const SENSITIVE_HEADERS: &[&str] = &[
    "authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "proxy-authorization",
];

const SENSITIVE_KEYS: &[&str] = &[
    "authorization",
    "cookie",
    "set-cookie",
    "password",
    "passwordhash",
    "currentpassword",
    "newpassword",
    "token",
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "secret",
    "webhooksecret",
    "signature",
    "apikey",
    "privatekey",
    "p256dh",
    "auth",
    "cardnumber",
    "cvv",
    "pan",
    "qrpayload",
];

/// Returns `"[REDACTED]"` for sensitive HTTP header names; otherwise returns the original value.
pub fn redact_header(name: &str, value: &str) -> String {
    let normalized = name.trim().to_ascii_lowercase();
    if SENSITIVE_HEADERS.contains(&normalized.as_str()) {
        "[REDACTED]".to_owned()
    } else {
        value.to_owned()
    }
}

/// Recursively masks sensitive keys in a JSON payload before logging.
pub fn redact_json(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let redacted = map
                .iter()
                .map(|(k, v)| {
                    let key_norm = k.trim().to_ascii_lowercase().replace(['_', '-'], "");
                    let is_sensitive = SENSITIVE_KEYS.iter().any(|s| {
                        let s_norm = s.replace(['_', '-'], "");
                        key_norm == s_norm
                    });
                    if is_sensitive {
                        (k.clone(), Value::String("[REDACTED]".to_owned()))
                    } else {
                        (k.clone(), redact_json(v))
                    }
                })
                .collect();
            Value::Object(redacted)
        }
        Value::Array(items) => Value::Array(items.iter().map(redact_json).collect()),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redacted_wrapper_masks_debug_and_display() {
        let secret = Redacted::new("super_secret_key_12345".to_owned());
        assert_eq!(format!("{secret:?}"), "[REDACTED]");
        assert_eq!(format!("{secret}"), "[REDACTED]");
        assert_eq!(secret.expose(), "super_secret_key_12345");
    }

    #[test]
    fn redact_header_masks_credentials_only() {
        assert_eq!(redact_header("Authorization", "Bearer abc"), "[REDACTED]");
        assert_eq!(redact_header("cookie", "mc_refresh=xyz"), "[REDACTED]");
        assert_eq!(redact_header("Set-Cookie", "mc_refresh=xyz"), "[REDACTED]");
        assert_eq!(redact_header("X-Request-Id", "req-1"), "req-1");
    }

    #[test]
    fn redact_json_masks_nested_sensitive_fields() {
        let input = json!({
            "email": "user@example.com",
            "password": "secret-password",
            "nested": {
                "accessToken": "tok_123",
                "refresh_token": "ref_456",
                "webhookSignature": "ok_not_exact",
                "signature": "deadbeef",
                "api_key": "gsk_123",
                "displayName": "Alice"
            },
            "items": [{ "p256dh": "key", "auth": "authval", "safe": 1 }]
        });
        let output = redact_json(&input);
        assert_eq!(output["email"], "user@example.com");
        assert_eq!(output["password"], "[REDACTED]");
        assert_eq!(output["nested"]["accessToken"], "[REDACTED]");
        assert_eq!(output["nested"]["refresh_token"], "[REDACTED]");
        assert_eq!(output["nested"]["signature"], "[REDACTED]");
        assert_eq!(output["nested"]["api_key"], "[REDACTED]");
        assert_eq!(output["nested"]["displayName"], "Alice");
        assert_eq!(output["items"][0]["p256dh"], "[REDACTED]");
        assert_eq!(output["items"][0]["auth"], "[REDACTED]");
        assert_eq!(output["items"][0]["safe"], 1);
    }
}
