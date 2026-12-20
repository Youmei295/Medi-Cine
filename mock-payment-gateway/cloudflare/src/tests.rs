use crate::{
    payment::{Payment, now_iso},
    protocol::{Fields, sign, verify},
};
use chrono::{DateTime, TimeDelta, Utc};
use http::StatusCode;
use serde_json::json;

const SECRET: &str = "test-only-gateway-secret";

fn payment(expires_in: i64) -> Payment {
    let fields = serde_json::from_value(json!({
        "accountId": "medi-cine",
        "providerRef": "booking-test",
        "amount": "190000",
        "createdAt": now_iso(),
        "expiresAt": (Utc::now() + TimeDelta::seconds(expires_in)).to_rfc3339(),
    }))
    .unwrap();
    Payment::register(&fields, None).unwrap()
}

#[test]
fn signing_matches_the_backend_vector_and_rejects_duplicate_fields() {
    let fields: Fields = serde_json::from_value(json!({
        "accountId": "medi-cine", "providerRef": "abc", "amount": 190000,
        "responseCode": "00", "statusCode": "00", "transactionId": "42",
    }))
    .unwrap();
    let canonical = fields.canonical();
    let signature = "424160955e181b2eeb743e0203a25c7ad7549c6843d7dd93345ccce507200cee";
    assert_eq!(sign(SECRET, &canonical), signature);
    assert!(verify(SECRET, &canonical, signature));
    let encoded: Fields = serde_json::from_value(json!({"name": "Vé * ~"})).unwrap();
    assert_eq!(encoded.canonical(), "name=V%C3%A9+%2A+~");
    assert!(serde_json::from_str::<Fields>(r#"{"providerRef":"a","providerRef":"b"}"#).is_err());
}

#[test]
fn timeout_and_expired_confirmations_produce_no_callback() {
    let mut pending = payment(60);
    pending.confirm("timeout", None).unwrap();
    assert_eq!(pending.confirm("success", None).unwrap()["reused"], true);
    assert_eq!(pending.status, "01");
    assert!(pending.events.is_empty());

    let mut expired = payment(60);
    expired.expires_at = (Utc::now() - TimeDelta::seconds(1)).to_rfc3339();
    let error = expired.confirm("success", None).unwrap_err();
    assert_eq!(error.0, StatusCode::GONE);
    assert!(expired.events.is_empty());
}

#[test]
fn late_callback_keeps_its_due_time_in_the_stored_payment() {
    let mut pending = payment(60);
    let expires_at = DateTime::parse_from_rfc3339(&pending.expires_at)
        .unwrap()
        .timestamp_millis();
    pending.confirm("late", None).unwrap();
    let mut reloaded: Payment =
        serde_json::from_value(serde_json::to_value(&pending).unwrap()).unwrap();
    assert_eq!(reloaded.next_due(), Some(expires_at + 5000));
    assert_eq!(reloaded.confirm("success", None).unwrap()["reused"], true);
    assert_eq!(reloaded.events.len(), 1);
}

#[test]
fn callback_retries_reuse_evidence_and_conflicting_evidence_keeps_the_success() {
    let mut duplicate = payment(60);
    duplicate.confirm("duplicate", None).unwrap();
    let first = duplicate.prepare_callback(0, SECRET, Some("k1"));
    assert!(first["eventId"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(first["sentAt"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(first["keyId"], "k1");
    assert_eq!(duplicate.prepare_callback(0, SECRET, Some("k2")), first);
    assert_eq!(duplicate.prepare_callback(1, SECRET, Some("k2")), first);

    let mut conflict = payment(60);
    conflict.confirm("conflict", None).unwrap();
    let ok_evt = conflict.prepare_callback(0, SECRET, None);
    let fail_evt = conflict.prepare_callback(1, SECRET, None);
    assert_eq!(ok_evt["statusCode"], "00");
    assert_eq!(fail_evt["statusCode"], "02");
    assert!(ok_evt.get("keyId").is_none());
    assert_ne!(ok_evt["eventId"], fail_evt["eventId"]);
    assert_eq!(conflict.status, "00");
}
