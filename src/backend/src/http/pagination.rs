use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::http::v1_error::ApiError;

pub const DEFAULT_PAGE_LIMIT: u32 = 20;
pub const MIN_PAGE_LIMIT: u32 = 1;
pub const MAX_PAGE_LIMIT: u32 = 100;

/// Standard OpenAPI collection page (`{ items, nextCursor }`).
/// `nextCursor` is always serialized (`null` when there is no next page).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}

impl<T> Page<T> {
    pub fn new(items: Vec<T>, next_cursor: Option<String>) -> Self {
        Self { items, next_cursor }
    }

    pub fn empty() -> Self {
        Self {
            items: Vec::new(),
            next_cursor: None,
        }
    }
}

/// Validates and normalizes `limit` per API_GUIDE (default 20, range 1..=100).
pub fn parse_page_limit(raw: Option<i64>) -> Result<u32, ApiError> {
    match raw {
        None => Ok(DEFAULT_PAGE_LIMIT),
        Some(value) if value >= i64::from(MIN_PAGE_LIMIT) && value <= i64::from(MAX_PAGE_LIMIT) => {
            Ok(value as u32)
        }
        Some(_) => Err(ApiError::invalid_query(format!(
            "limit must be an integer between {MIN_PAGE_LIMIT} and {MAX_PAGE_LIMIT}"
        ))),
    }
}

/// Opaque cursor payload bound to a scope/filter fingerprint and a `(timestamp, id)` sort tuple.
pub type CursorToken = KeysetCursor<i64>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeysetCursor<Id> {
    /// Short SHA-256 fingerprint binding the cursor to operation, filters, sort order, and actor.
    pub scope: String,
    /// Primary sort key timestamp (e.g. `created_at` DESC or `starts_at` ASC).
    pub ts: DateTime<Utc>,
    /// Secondary sort key used to break timestamp ties.
    pub id: Id,
}

impl<Id: Serialize + serde::de::DeserializeOwned> KeysetCursor<Id> {
    pub fn new(scope_parts: &[&str], ts: DateTime<Utc>, id: Id) -> Self {
        Self {
            scope: compute_scope_fingerprint(scope_parts),
            ts,
            id,
        }
    }

    pub fn encode(&self) -> Result<String, ApiError> {
        let json = serde_json::to_vec(self)
            .map_err(|_| ApiError::internal("Failed to encode pagination cursor"))?;
        Ok(URL_SAFE_NO_PAD.encode(json))
    }

    /// Decodes an opaque cursor and verifies it belongs to the expected scope/filter fingerprint.
    pub fn decode_for_scope(raw: &str, expected_scope_parts: &[&str]) -> Result<Self, ApiError> {
        if raw.is_empty() || raw.len() > 512 {
            return Err(ApiError::invalid_cursor("Malformed pagination cursor"));
        }

        let bytes = URL_SAFE_NO_PAD
            .decode(raw)
            .map_err(|_| ApiError::invalid_cursor("Malformed pagination cursor"))?;

        let token: Self = serde_json::from_slice(&bytes)
            .map_err(|_| ApiError::invalid_cursor("Malformed pagination cursor"))?;

        let expected = compute_scope_fingerprint(expected_scope_parts);
        if token.scope != expected {
            return Err(ApiError::invalid_cursor(
                "Cursor does not match the current query filters or actor",
            ));
        }

        Ok(token)
    }
}

pub fn compute_scope_fingerprint(parts: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part.as_bytes());
        hasher.update([0u8]);
    }
    let digest = hex::encode(hasher.finalize());
    digest[..16].to_owned()
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    #[test]
    fn limit_validation_bounds() {
        assert_eq!(parse_page_limit(None).unwrap(), 20);
        assert_eq!(parse_page_limit(Some(1)).unwrap(), 1);
        assert_eq!(parse_page_limit(Some(100)).unwrap(), 100);
        assert!(parse_page_limit(Some(0)).is_err());
        assert!(parse_page_limit(Some(-5)).is_err());
        assert!(parse_page_limit(Some(101)).is_err());
    }

    #[test]
    fn cursor_roundtrip_and_scope_binding() {
        let ts = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();
        let token = CursorToken::new(&["listAdminPriceRules", "seatType=VIP"], ts, 42);
        let encoded = token.encode().unwrap();

        let decoded =
            CursorToken::decode_for_scope(&encoded, &["listAdminPriceRules", "seatType=VIP"])
                .unwrap();
        assert_eq!(decoded.ts, ts);
        assert_eq!(decoded.id, 42);

        let mismatched =
            CursorToken::decode_for_scope(&encoded, &["listAdminPriceRules", "seatType=REGULAR"]);
        assert!(mismatched.is_err());
    }

    #[test]
    fn empty_page_serializes_next_cursor_as_null() {
        let page: Page<String> = Page::empty();
        let value = serde_json::to_value(page).unwrap();
        assert_eq!(
            value,
            serde_json::json!({ "items": [], "nextCursor": null })
        );
    }
}
