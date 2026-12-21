mod common;

use std::sync::Arc;

use axum::{
    Router,
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use chrono::{Duration, TimeDelta};
use http_body_util::BodyExt;
use medi_cine_backend::{
    bootstrap,
    clock::{Clock, FixedClock},
    domain::{
        pricing::{PriceRuleDto, PricingCategory, SeatType},
        promotions::{DiscountType, PromotionDto},
    },
    http::{
        self,
        error::ErrorBody,
        pagination::Page,
        v1::{pricing::InMemoryPriceRuleStore, promotions::InMemoryPromotionStore},
    },
    state::AppState,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

const OWNER_A: &str = "usr_demo_01";
const OWNER_B: &str = "usr_demo_02";
const STAFF: &str = "stf_demo_01";
const ADMIN: &str = "adm_user_01";

fn test_app() -> Router {
    let state = common::state_with_static_auth()
        .with_pricing(Arc::new(InMemoryPriceRuleStore::default()))
        .with_promotions(Arc::new(InMemoryPromotionStore::default()));
    http::router(state)
}

async fn send_raw(
    app: &Router,
    method: Method,
    uri: &str,
    bearer: Option<&str>,
    idempotency_keys: &[&str],
    raw_body: Option<&str>,
) -> (StatusCode, Option<String>, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(token) = bearer {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    for key in idempotency_keys {
        builder = builder.header("Idempotency-Key", *key);
    }
    let body = match raw_body {
        Some(text) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(text.to_owned())
        }
        None => Body::empty(),
    };
    let response = app
        .clone()
        .oneshot(builder.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let replayed = response
        .headers()
        .get("idempotency-replayed")
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).expect("Response body should be valid JSON")
    };
    (status, replayed, json)
}

#[tokio::test]
async fn uc10_price_rule_crud_validation_duplicate_and_version_conflict() {
    // SC-U10-B01, SC-U10-B02, SC-U10-B03, SC-U10-A01, SC-U10-A02
    let app = test_app();

    // Non-admin (STAFF) rejected with 403
    let forbidden = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/admin/price-rules")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);

    // Invalid amount (0 VND) -> 422 VALIDATION_ERROR
    let invalid = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/price-rules")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pr_invalid_amt_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{"seatType":"REGULAR","category":"WEEKDAY","amount":0,"currency":"VND"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Create valid price rule -> 201 Created (version 1)
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/price-rules")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pr_create_valid_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{"seatType":"REGULAR","category":"WEEKDAY","amount":75000,"currency":"VND"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let rule: PriceRuleDto = common::read_json(created).await;
    assert_eq!(rule.version, 1);
    assert_eq!(rule.seat_type, SeatType::Regular);
    assert_eq!(rule.category, PricingCategory::Weekday);
    assert_eq!(rule.amount, 75_000);

    // Idempotent replay with same key & payload -> Idempotency-Replayed: true
    let replayed = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/price-rules")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pr_create_valid_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{"seatType":"REGULAR","category":"WEEKDAY","amount":75000,"currency":"VND"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        replayed.headers().get("idempotency-replayed").unwrap(),
        "true"
    );
    let rule_replay: PriceRuleDto = common::read_json(replayed).await;
    assert_eq!(rule_replay.id, rule.id);

    // Same idempotency key with different payload -> 409 IDEMPOTENCY_KEY_REUSED
    let (status, _, reused) = send_raw(
        &app,
        Method::POST,
        "/api/v1/admin/price-rules",
        Some(common::ADMIN_TOKEN),
        &["pr_create_valid_0001"],
        Some(r#"{"seatType":"VIP","category":"WEEKDAY","amount":120000,"currency":"VND"}"#),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reused["code"], "IDEMPOTENCY_KEY_REUSED");

    // Duplicate (seatType, category) under new key -> 409 PRICE_RULE_DUPLICATE
    let duplicate = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/price-rules")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pr_create_dup_0002")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{"seatType":"REGULAR","category":"WEEKDAY","amount":80000,"currency":"VND"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);
    let dup_err: ErrorBody = common::read_json(duplicate).await;
    assert_eq!(dup_err.code, "PRICE_RULE_DUPLICATE");

    // Update with valid expectedVersion=1 -> 200 OK (version 2)
    let updated = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/admin/price-rules/{}", rule.id))
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pr_update_v1_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(r#"{"expectedVersion":1,"amount":85000}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(updated.status(), StatusCode::OK);
    let rule_v2: PriceRuleDto = common::read_json(updated).await;
    assert_eq!(rule_v2.version, 2);
    assert_eq!(rule_v2.amount, 85_000);

    // Stale expectedVersion=1 -> 409 VERSION_CONFLICT with currentVersion=2
    let stale = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/admin/price-rules/{}", rule.id))
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pr_update_stale_0002")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(r#"{"expectedVersion":1,"amount":90000}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let stale_err: ErrorBody = common::read_json(stale).await;
    assert_eq!(stale_err.code, "VERSION_CONFLICT");
    assert_eq!(stale_err.context.unwrap().current_version, Some(2));

    // List & Get reflect updated version
    let listed = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/admin/price-rules?limit=10")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(listed.status(), StatusCode::OK);
    let page: Page<PriceRuleDto> = common::read_json(listed).await;
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].amount, 85_000);

    let (status, _, fetched) = send_raw(
        &app,
        Method::GET,
        &format!("/api/v1/admin/price-rules/{}", rule.id),
        Some(common::ADMIN_TOKEN),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["version"], 2);
    assert_eq!(fetched["amount"], 85_000);
}

#[tokio::test]
async fn uc15_promotion_crud_validation_duplicate_and_version_conflict() {
    // SC-U15-B01, SC-U15-B02, SC-U15-B03, SC-U15-B04, SC-U15-A01, SC-U15-A02
    let app = test_app();

    // Invalid date range (startsAt == endsAt) -> 422 VALIDATION_ERROR
    let bad_dates = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/promotions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "prm_bad_dates_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{
                        "code": "BADDATE",
                        "name": "Bad Dates",
                        "startsAt": "2026-12-10T00:00:00Z",
                        "endsAt": "2026-12-10T00:00:00Z",
                        "active": true,
                        "conditions": {"minimumSubtotal": 0, "movieIds": [], "showtimeIds": [], "seatTypes": []},
                        "discountType": "FIXED_AMOUNT",
                        "value": 15000,
                        "maxDiscount": null
                    }"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_dates.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Create valid FIXED_AMOUNT promotion -> 201 Created
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/promotions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "prm_create_fixed_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{
                        "code": "FIXED20K",
                        "name": "Save 20,000 VND",
                        "startsAt": "2026-12-01T00:00:00Z",
                        "endsAt": "2026-12-31T23:59:59Z",
                        "active": true,
                        "conditions": {"minimumSubtotal": 100000, "movieIds": [], "showtimeIds": [], "seatTypes": ["REGULAR"]},
                        "discountType": "FIXED_AMOUNT",
                        "value": 20000,
                        "maxDiscount": null
                    }"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let promo: PromotionDto = common::read_json(created).await;
    assert_eq!(promo.version, 1);
    assert_eq!(promo.code, "FIXED20K");
    assert_eq!(promo.discount_type, DiscountType::FixedAmount);
    assert_eq!(promo.value, 20_000);

    // Duplicate code under new key -> 409 PROMOTION_CODE_DUPLICATE
    let duplicate = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/promotions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "prm_create_dup_0002")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{
                        "code": "FIXED20K",
                        "name": "Duplicate",
                        "startsAt": "2026-12-01T00:00:00Z",
                        "endsAt": "2026-12-31T23:59:59Z",
                        "active": true,
                        "conditions": {"minimumSubtotal": 0, "movieIds": [], "showtimeIds": [], "seatTypes": []},
                        "discountType": "FIXED_AMOUNT",
                        "value": 10000,
                        "maxDiscount": null
                    }"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);
    let dup_err: ErrorBody = common::read_json(duplicate).await;
    assert_eq!(dup_err.code, "PROMOTION_CODE_DUPLICATE");

    // PATCH with only expectedVersion (no mutable field) -> 422 VALIDATION_ERROR
    let empty_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/admin/promotions/{}", promo.id))
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "prm_empty_patch_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(r#"{"expectedVersion":1}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty_patch.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Explicit null on non-nullable field (code: null) -> 422 VALIDATION_ERROR
    let (status, _, null_field_err) = send_raw(
        &app,
        Method::PATCH,
        &format!("/api/v1/admin/promotions/{}", promo.id),
        Some(common::ADMIN_TOKEN),
        &["prm_null_code_0001"],
        Some(r#"{"expectedVersion":1,"code":null,"active":false}"#),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(null_field_err["code"], "VALIDATION_ERROR");

    // PATCH switching to PERCENTAGE with maxDiscount -> 200 OK (version 2)
    let patched = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/admin/promotions/{}", promo.id))
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "prm_patch_v1_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(
                    r#"{"expectedVersion":1,"discountType":"PERCENTAGE","value":1500,"maxDiscount":50000}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(patched.status(), StatusCode::OK);
    let promo_v2: PromotionDto = common::read_json(patched).await;
    assert_eq!(promo_v2.version, 2);
    assert_eq!(promo_v2.discount_type, DiscountType::Percentage);
    assert_eq!(promo_v2.value, 1_500);
    assert_eq!(promo_v2.max_discount, Some(50_000));
    assert_eq!(promo_v2.code, "FIXED20K");

    // Stale expectedVersion=1 -> 409 VERSION_CONFLICT with currentVersion=2
    let stale = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/admin/promotions/{}", promo.id))
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "prm_patch_stale_0002")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(r#"{"expectedVersion":1,"active":false}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let stale_err: ErrorBody = common::read_json(stale).await;
    assert_eq!(stale_err.code, "VERSION_CONFLICT");
    assert_eq!(stale_err.context.unwrap().current_version, Some(2));

    // Omitting maxDiscount vs explicit maxDiscount: null produces distinct idempotency fingerprints
    let (status, _, active_patched) = send_raw(
        &app,
        Method::PATCH,
        &format!("/api/v1/admin/promotions/{}", promo.id),
        Some(common::ADMIN_TOKEN),
        &["prm_patch_fingerprint_0001"],
        Some(r#"{"expectedVersion":2,"active":true}"#),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(active_patched["version"], 3);
    assert_eq!(active_patched["maxDiscount"], 50_000);

    let (status, _, reused_fp) = send_raw(
        &app,
        Method::PATCH,
        &format!("/api/v1/admin/promotions/{}", promo.id),
        Some(common::ADMIN_TOKEN),
        &["prm_patch_fingerprint_0001"],
        Some(r#"{"expectedVersion":2,"active":true,"maxDiscount":null}"#),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reused_fp["code"], "IDEMPOTENCY_KEY_REUSED");

    // Switching back to FIXED_AMOUNT with explicit maxDiscount: null clears maxDiscount cleanly
    let (status, _, cleared) = send_raw(
        &app,
        Method::PATCH,
        &format!("/api/v1/admin/promotions/{}", promo.id),
        Some(common::ADMIN_TOKEN),
        &["prm_patch_clear_max_0001"],
        Some(
            r#"{"expectedVersion":3,"discountType":"FIXED_AMOUNT","value":15000,"maxDiscount":null}"#,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cleared["version"], 4);
    assert_eq!(cleared["discountType"], "FIXED_AMOUNT");
    assert!(cleared["maxDiscount"].is_null());
}

#[tokio::test]
async fn uc10_and_uc15_auth_headers_malformed_json_and_not_found() {
    // SC-U10-A04, SC-U15-A04, OpenAPI 400 MALFORMED_REQUEST & 404 RESOURCE_NOT_FOUND
    let app = test_app();

    // 401 AUTH_REQUIRED without token or with unknown token
    for (method, path) in [
        (Method::GET, "/api/v1/admin/price-rules"),
        (Method::POST, "/api/v1/admin/price-rules"),
        (Method::GET, "/api/v1/admin/promotions"),
        (Method::POST, "/api/v1/admin/promotions"),
    ] {
        let (status, _, body) = send_raw(&app, method.clone(), path, None, &[], None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "AUTH_REQUIRED");

        let (status, _, body) =
            send_raw(&app, method, path, Some("unknown-token"), &[], None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "AUTH_REQUIRED");
    }

    // 403 ROLE_FORBIDDEN for CUSTOMER and STAFF across UC10 and UC15 endpoints
    for token in [common::CUSTOMER_TOKEN, common::STAFF_TOKEN] {
        for (method, path) in [
            (Method::GET, "/api/v1/admin/price-rules"),
            (Method::GET, "/api/v1/admin/price-rules/pr_unknown_0001"),
            (Method::POST, "/api/v1/admin/price-rules"),
            (Method::PATCH, "/api/v1/admin/price-rules/pr_unknown_0001"),
            (Method::GET, "/api/v1/admin/promotions"),
            (Method::GET, "/api/v1/admin/promotions/prm_unknown_0001"),
            (Method::POST, "/api/v1/admin/promotions"),
            (Method::PATCH, "/api/v1/admin/promotions/prm_unknown_0001"),
        ] {
            let (status, _, body) = send_raw(&app, method, path, Some(token), &[], None).await;
            assert_eq!(status, StatusCode::FORBIDDEN);
            assert_eq!(body["code"], "ROLE_FORBIDDEN");
        }
    }

    // 400 MALFORMED_REQUEST for missing, duplicate, whitespace-padded Idempotency-Key & bad JSON
    let valid_rule_body =
        r#"{"seatType":"REGULAR","category":"WEEKDAY","amount":75000,"currency":"VND"}"#;
    let valid_promo_body = r#"{
        "code": "HELLO10",
        "name": "Hello 10",
        "startsAt": "2026-12-01T00:00:00Z",
        "endsAt": "2026-12-31T00:00:00Z",
        "active": true,
        "conditions": {"minimumSubtotal": 0, "movieIds": [], "showtimeIds": [], "seatTypes": []},
        "discountType": "FIXED_AMOUNT",
        "value": 10000,
        "maxDiscount": null
    }"#;

    for (path, payload) in [
        ("/api/v1/admin/price-rules", valid_rule_body),
        ("/api/v1/admin/promotions", valid_promo_body),
    ] {
        // Missing Idempotency-Key
        let (status, _, body) = send_raw(
            &app,
            Method::POST,
            path,
            Some(common::ADMIN_TOKEN),
            &[],
            Some(payload),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "MALFORMED_REQUEST");

        // Duplicate Idempotency-Key headers
        let (status, _, body) = send_raw(
            &app,
            Method::POST,
            path,
            Some(common::ADMIN_TOKEN),
            &["idem_duplicate_key_01", "idem_duplicate_key_01"],
            Some(payload),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "MALFORMED_REQUEST");

        // Leading/trailing whitespace in Idempotency-Key
        let (status, _, body) = send_raw(
            &app,
            Method::POST,
            path,
            Some(common::ADMIN_TOKEN),
            &[" idem_padded_key_0001 "],
            Some(payload),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "MALFORMED_REQUEST");

        // Malformed JSON syntax -> 400 MALFORMED_REQUEST
        let (status, _, body) = send_raw(
            &app,
            Method::POST,
            path,
            Some(common::ADMIN_TOKEN),
            &["idem_malformed_json_01"],
            Some("{not-valid-json"),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "MALFORMED_REQUEST");
    }

    // 404 RESOURCE_NOT_FOUND for unknown or invalid IDs
    for (method, path, body) in [
        (Method::GET, "/api/v1/admin/price-rules/nonexistent", None),
        (
            Method::PATCH,
            "/api/v1/admin/price-rules/nonexistent",
            Some(r#"{"expectedVersion":1,"amount":80000}"#),
        ),
        (Method::GET, "/api/v1/admin/promotions/nonexistent", None),
        (
            Method::PATCH,
            "/api/v1/admin/promotions/nonexistent",
            Some(r#"{"expectedVersion":1,"active":false}"#),
        ),
    ] {
        let keys: &[&str] = if body.is_some() {
            &["idem_not_found_key_01"]
        } else {
            &[]
        };
        let (status, _, resp) =
            send_raw(&app, method, path, Some(common::ADMIN_TOKEN), keys, body).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(resp["code"], "RESOURCE_NOT_FOUND");
    }
}

struct PgFixture {
    app: Router,
    clock: FixedClock,
    movie_id: String,
    showtime_id: String,
    seats: [String; 2],
}

impl PgFixture {
    async fn new(pool: &PgPool) -> Self {
        let initial = "2026-11-20T10:00:00Z".parse().unwrap();
        let clock = FixedClock::new(initial);
        let app = http::router(AppState::new(pool.clone()).with_clock(Arc::new(clock.clone())));
        let (movie_id, showtime_id, first, second) = sqlx::query_as(
            "SELECT be02_demo.id('mov_demo_01')::text,
                    be02_demo.id('shw_demo_01')::text,
                    be02_demo.id('seat_a01')::text,
                    be02_demo.id('seat_a02')::text",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        Self {
            app,
            clock,
            movie_id,
            showtime_id,
            seats: [first, second],
        }
    }

    async fn request(
        &self,
        method: Method,
        path: &str,
        actor: Option<&str>,
        key: Option<&str>,
        body: Value,
    ) -> (StatusCode, Option<String>, Value) {
        let bearer = actor.map(|alias| format!("be02-test-session:{alias}"));
        let keys: Vec<&str> = key.into_iter().collect();
        let raw = if body.is_null() {
            None
        } else {
            Some(body.to_string())
        };
        send_raw(
            &self.app,
            method,
            &format!("/api/v1{path}"),
            bearer.as_deref(),
            &keys,
            raw.as_deref(),
        )
        .await
    }
}

async fn uc18_hold(fx: &PgFixture, seats: &[String]) -> String {
    let (status, _, hold) = fx
        .request(
            Method::POST,
            "/seat-holds",
            Some(OWNER_A),
            Some("uc18_create_hold_01"),
            json!({"showtimeId": fx.showtime_id, "seatIds": seats}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{hold}");
    hold["id"].as_str().unwrap().to_owned()
}

async fn uc18_quote(
    fx: &PgFixture,
    hold: &str,
    key: &str,
    code: Option<&str>,
) -> (StatusCode, Value) {
    let (status, _, body) = fx
        .request(
            Method::POST,
            &format!("/seat-holds/{hold}/quotes"),
            Some(OWNER_A),
            Some(key),
            json!({"promotionCode": code}),
        )
        .await;
    (status, body)
}

async fn uc18_book(fx: &PgFixture, hold: &str, key: &str, quote: &Value) -> (StatusCode, Value) {
    let (status, _, body) = fx
        .request(
            Method::POST,
            "/bookings",
            Some(OWNER_A),
            Some(key),
            json!({"holdId": hold, "quoteId": quote["id"]}),
        )
        .await;
    (status, body)
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_b01_b02_b03_and_a03_fixed_discount_and_snapshot(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats).await;
    let fixture_hold: String = sqlx::query_scalar("SELECT be02_demo.id('hld_demo_01')::text")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(hold, fixture_hold);
    let hold_path = format!("/seat-holds/{hold}");
    let (status, _, original_hold) = fx
        .request(Method::GET, &hold_path, Some(OWNER_A), None, Value::Null)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(original_hold["status"], "ACTIVE");
    let (status, _, _) = fx
        .request(Method::GET, &hold_path, Some(OWNER_B), None, Value::Null)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, fixed) = uc18_quote(&fx, &hold, "uc18_fixed_quote_01", Some("DEMO10")).await;
    assert_eq!(status, StatusCode::CREATED, "{fixed}");
    assert_eq!(fixed["subtotal"], 200_000);
    assert_eq!(fixed["discount"], 10_000);
    assert_eq!(fixed["total"], 190_000);
    assert_eq!(fixed["pricingVersion"], 1);
    assert_eq!(fixed["promotionVersion"], 1);
    assert_eq!(fixed["promotionCode"], "DEMO10");
    for item in fixed["items"].as_array().unwrap() {
        assert_eq!(item["unitPrice"], 100_000);
        assert_eq!(item["discount"], 5_000);
        assert_eq!(item["payable"], 95_000);
    }
    let (_, _, after_quote) = fx
        .request(Method::GET, &hold_path, Some(OWNER_A), None, Value::Null)
        .await;
    assert_eq!(after_quote, original_hold);
    assert_eq!(uc18_write_counts(&pool).await, (1, 0, 0));

    let quote_path = format!("/seat-holds/{hold}/quotes");
    let (status, _, error) = fx
        .request(
            Method::POST,
            &quote_path,
            Some(OWNER_A),
            Some("uc18_multiple_codes"),
            json!({"promotionCode": ["DEMO10", "DEMO_PERCENT"]}),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
    assert_eq!(error["code"], "VALIDATION_ERROR");
    assert_eq!(uc18_write_counts(&pool).await, (1, 0, 0));

    let (status, base) = uc18_quote(&fx, &hold, "uc18_remove_code_01", None).await;
    assert_eq!(status, StatusCode::CREATED, "{base}");
    assert_eq!(base["promotionCode"], Value::Null);
    assert_eq!(base["discount"], 0);
    assert_eq!(base["total"], 200_000);
    let (status, stale) = uc18_book(&fx, &hold, "uc18_old_quote_0001", &fixed).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(stale["code"], "QUOTE_STALE");

    let (status, replacement) =
        uc18_quote(&fx, &hold, "uc18_new_fixed_q_01", Some("DEMO_PERCENT")).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(replacement["promotionCode"], "DEMO_PERCENT");
    assert_eq!(replacement["discount"], 20_000);
    assert_eq!(replacement["total"], 180_000);
    let (status, accepted) = uc18_quote(&fx, &hold, "uc18_fixed_reapply1", Some("DEMO10")).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, booking) = uc18_book(&fx, &hold, "uc18_confirm_book01", &accepted).await;
    assert_eq!(status, StatusCode::CREATED, "{booking}");
    let fixture_booking: String = sqlx::query_scalar("SELECT be02_demo.id('bkg_demo_01')::text")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(booking["id"], fixture_booking);
    assert_eq!(booking["status"], "PENDING");
    assert_eq!(booking["quoteSnapshot"], accepted);
    let lines: (i64, i64, i64) = sqlx::query_as(
        "SELECT sum(unit_price)::bigint, sum(discount_amount)::bigint, sum(price)::bigint
         FROM booking_items",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(lines, (200_000, 10_000, 190_000));
    assert_eq!(uc18_write_counts(&pool).await, (4, 1, 0));
    assert!(
        sqlx::query("UPDATE bookings SET quote_snapshot = '{}'::jsonb")
            .execute(&pool)
            .await
            .is_err()
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_a02_applies_movie_showtime_and_all_seat_conditions(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let different_movie: String = sqlx::query_scalar(
        "INSERT INTO movies (title, duration_min, age_rating, status, supported_formats)
         VALUES ('Another UC18 movie', 120, 'T13', 'NOW_SHOWING', ARRAY['2D'])
         RETURNING public_id::text",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let different_showtime: String = sqlx::query_scalar(
        "INSERT INTO showtimes (movie_id, room_id, start_time, end_time, occupied_until,
                                pricing_category, layout_version, capacity_snapshot)
         SELECT movie_id, room_id, start_time + interval '2 days', end_time + interval '2 days',
                occupied_until + interval '2 days', pricing_category, layout_version, capacity_snapshot
         FROM showtimes
         RETURNING public_id::text",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let (status, _, price) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("uc18_vip_weekend_01"),
            json!({"seatType": "VIP", "category": "WEEKEND", "amount": 120000, "currency": "VND"}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{price}");
    sqlx::query("UPDATE seats SET seat_type_id = (SELECT id FROM seat_types WHERE name = 'VIP') WHERE public_id::text = $1")
        .bind(&fx.seats[1]).execute(&pool).await.unwrap();
    let hold = uc18_hold(&fx, &fx.seats).await;
    for (code, movie, showtime, seat_types, eligible) in [
        (
            "WRONGMOVIE",
            different_movie.as_str(),
            fx.showtime_id.as_str(),
            &["REGULAR", "VIP"][..],
            false,
        ),
        (
            "WRONGSHOW",
            fx.movie_id.as_str(),
            different_showtime.as_str(),
            &["REGULAR", "VIP"][..],
            false,
        ),
        (
            "ONESEATONLY",
            fx.movie_id.as_str(),
            fx.showtime_id.as_str(),
            &["REGULAR"][..],
            false,
        ),
        (
            "ALLMATCH",
            fx.movie_id.as_str(),
            fx.showtime_id.as_str(),
            &["REGULAR", "VIP"][..],
            true,
        ),
    ] {
        let (status, _, promotion) = fx.request(
            Method::POST, "/admin/promotions", Some(ADMIN), Some(&format!("uc18_admin_{code}")),
            json!({
                "code": code, "name": code, "active": true,
                "startsAt": "2026-11-01T00:00:00Z", "endsAt": "2026-12-01T00:00:00Z",
                "discountType": "FIXED_AMOUNT", "value": 11000,
                "conditions": {"minimumSubtotal": 220000, "movieIds": [movie], "showtimeIds": [showtime], "seatTypes": seat_types}
            }),
        ).await;
        assert_eq!(status, StatusCode::CREATED, "{promotion}");
        let (status, result) =
            uc18_quote(&fx, &hold, &format!("uc18_client_{code}"), Some(code)).await;
        if eligible {
            assert_eq!(status, StatusCode::CREATED, "{result}");
            assert_eq!(result["subtotal"], 220_000);
            assert_eq!(result["discount"], 11_000);
            for item in result["items"].as_array().unwrap() {
                assert_eq!(item["discount"], item["unitPrice"].as_i64().unwrap() / 20);
            }
        } else {
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{result}");
            assert_eq!(result["code"], "PROMOTION_INELIGIBLE");
        }
    }
    assert_eq!(uc18_write_counts(&pool).await, (1, 0, 0));
}

async fn uc18_write_counts(pool: &PgPool) -> (i64, i64, i64) {
    sqlx::query_as(
        "SELECT (SELECT count(*) FROM quotes), (SELECT count(*) FROM bookings),
                (SELECT count(*) FROM payments)",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_a01_a02_a05_reject_without_changing_base_prices(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats).await;
    let (status, base) = uc18_quote(&fx, &hold, "uc18_base_quote_001", None).await;
    assert_eq!(status, StatusCode::CREATED);
    sqlx::query(
        "INSERT INTO promotion_seat_types (promotion_id, seat_type_id)
         SELECT p.id, st.id FROM promotions p CROSS JOIN seat_types st
         WHERE p.code = 'DEMO10' AND st.name = 'VIP'",
    )
    .execute(&pool)
    .await
    .unwrap();
    for (index, (code, expected)) in [
        ("DEMO_UNKNOWN", "PROMOTION_INVALID"),
        ("DEMO_INACTIVE", "PROMOTION_INVALID"),
        ("DEMO_FUTURE", "PROMOTION_INVALID"),
        ("DEMO_EXPIRED", "PROMOTION_INVALID"),
        ("DEMO_INELIGIBLE", "PROMOTION_INELIGIBLE"),
        ("DEMO10", "PROMOTION_INELIGIBLE"),
    ]
    .into_iter()
    .enumerate()
    {
        let (status, error) = uc18_quote(
            &fx,
            &hold,
            &format!("uc18_reject_code_{index:02}"),
            Some(code),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
        assert_eq!(error["code"], expected);
        assert_eq!(error["details"], json!([]));
    }

    let (status, discounted) =
        uc18_quote(&fx, &hold, "uc18_before_outage1", Some("DEMO_PERCENT")).await;
    assert_eq!(status, StatusCode::CREATED, "{discounted}");
    // Simulate an unavailable restriction store in this disposable database.
    sqlx::query("ALTER TABLE promotion_movies RENAME TO uc18_unavailable_movies")
        .execute(&pool)
        .await
        .unwrap();
    let (status, error) = uc18_quote(&fx, &hold, "uc18_service_down_1", Some("DEMO10")).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error["code"], "PROMOTION_SERVICE_UNAVAILABLE");
    let (status, error) = uc18_book(&fx, &hold, "uc18_outage_book001", &discounted).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error["code"], "SERVICE_UNAVAILABLE");
    assert_eq!(uc18_write_counts(&pool).await, (2, 0, 0));
    let saved: Value = sqlx::query_scalar("SELECT snapshot FROM quotes ORDER BY id LIMIT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(saved, base);
    let (status, restored) = uc18_quote(&fx, &hold, "uc18_base_restored1", None).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(restored["items"], base["items"]);
    assert_eq!(restored["total"], 200_000);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_x_rounding_and_zero_amount_enforce_payable_boundary(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats[..1]).await;
    let (status, error) = uc18_quote(
        &fx,
        &hold,
        "uc18_free_quote_001",
        Some("DEMO_BELOW_MINIMUM"),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error["code"], "ZERO_PAYABLE_UNSUPPORTED");

    for (amount, code, key) in [
        (5_001_i64, "DEMO_HALF", "uc18_round_min_0001"),
        (14_999, "DEMO10", "uc18_below_min_0001"),
        (10_001, "DEMO_HALF", "uc18_exact_min_0001"),
    ] {
        sqlx::query("UPDATE price_rules SET price = $1, version = version + 1")
            .bind(amount)
            .execute(&pool)
            .await
            .unwrap();
        let (status, quote) = uc18_quote(&fx, &hold, key, Some(code)).await;
        if amount == 10_001 {
            assert_eq!(status, StatusCode::CREATED, "{quote}");
            assert_eq!(quote["subtotal"], 10_001);
            assert_eq!(quote["discount"], 5_001);
            assert_eq!(quote["total"], 5_000);
            assert_eq!(quote["items"][0]["payable"], 5_000);
            let (status, booking) = uc18_book(&fx, &hold, "uc18_min_booking_01", &quote).await;
            assert_eq!(status, StatusCode::CREATED, "{booking}");
            assert_eq!(booking["quoteSnapshot"]["total"], 5_000);
        } else {
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{quote}");
            assert_eq!(quote["code"], "PAYMENT_BELOW_GATEWAY_MINIMUM");
            assert_eq!(uc18_write_counts(&pool).await, (0, 0, 0));
        }
    }
    assert_eq!(uc18_write_counts(&pool).await, (1, 1, 0));
    let base_price: i64 = sqlx::query_scalar("SELECT price FROM price_rules")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(base_price, 10_001);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_expiry_and_changed_version_require_new_quote(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats).await;
    let (status, expiring) =
        uc18_quote(&fx, &hold, "uc18_exp_quote_0001", Some("DEMO_ENDS_SOON")).await;
    assert_eq!(status, StatusCode::CREATED, "{expiring}");
    fx.clock.set(fx.clock.now() + TimeDelta::minutes(1));
    let (status, error) = uc18_book(&fx, &hold, "uc18_exp_book_00001", &expiring).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["code"], "QUOTE_STALE");
    assert_eq!(uc18_write_counts(&pool).await, (1, 0, 0));

    let (status, fixed) = uc18_quote(&fx, &hold, "uc18_version_q_0001", Some("DEMO10")).await;
    assert_eq!(status, StatusCode::CREATED);
    // Simulate a new UC15 version whose effective discount remains the same.
    sqlx::query("UPDATE promotions SET version = version + 1 WHERE code = 'DEMO10'")
        .execute(&pool)
        .await
        .unwrap();
    let (status, error) = uc18_book(&fx, &hold, "uc18_version_b_0001", &fixed).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["code"], "QUOTE_STALE");
    assert_eq!(uc18_write_counts(&pool).await, (2, 0, 0));
}

async fn wait_for_uc18_promotion_lock(pool: &PgPool, writer: i32) {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let waiting: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT FROM pg_stat_activity
                 WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
                   AND query LIKE '%FROM promotions WHERE code = % FOR SHARE%')",
            )
            .bind(writer)
            .fetch_one(pool)
            .await
            .unwrap();
            if waiting {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the request should be waiting on the promotion writer");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_a02_concurrent_restriction_edit_uses_committed_version(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats).await;
    let mut tx = pool.begin().await.unwrap();
    let writer: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let promotion: i64 = sqlx::query_scalar(
        "UPDATE promotions SET version = version + 1 WHERE code = 'DEMO10' RETURNING id",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    let (quoted, ()) = tokio::join!(
        uc18_quote(&fx, &hold, "uc18_promo_race_q01", Some("DEMO10")),
        async {
            wait_for_uc18_promotion_lock(&pool, writer).await;
            sqlx::query(
                "INSERT INTO promotion_showtimes (promotion_id, showtime_id)
                 SELECT $1, id FROM showtimes",
            )
            .bind(promotion)
            .execute(&mut *tx)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO promotion_seat_types (promotion_id, seat_type_id)
                 SELECT $1, id FROM seat_types WHERE name = 'VIP'",
            )
            .bind(promotion)
            .execute(&mut *tx)
            .await
            .unwrap();
            tx.commit().await.unwrap();
        }
    );
    let (status, error) = quoted;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
    assert_eq!(error["code"], "PROMOTION_INELIGIBLE");
    assert_eq!(uc18_write_counts(&pool).await, (0, 0, 0));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_a04_hold_expiry_and_promotion_expiry_while_waiting(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats).await;
    let initial = fx.clock.now();
    let (status, quote) =
        uc18_quote(&fx, &hold, "uc18_clock_wait_q01", Some("DEMO_ENDS_SOON")).await;
    assert_eq!(status, StatusCode::CREATED, "{quote}");
    for (code, elapsed) in [("DEMO_ENDS_SOON", 60), ("DEMO_INELIGIBLE", 600)] {
        let mut tx = pool.begin().await.unwrap();
        let writer: i32 = sqlx::query_scalar(
            "SELECT pg_backend_pid() FROM promotions WHERE code = $1 FOR UPDATE",
        )
        .bind(code)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        let (response, ()) = tokio::join!(
            async {
                if code == "DEMO_ENDS_SOON" {
                    uc18_book(&fx, &hold, "uc18_clock_wait_b01", &quote).await
                } else {
                    uc18_quote(&fx, &hold, "uc18_hold_expiry_q1", Some(code)).await
                }
            },
            async {
                wait_for_uc18_promotion_lock(&pool, writer).await;
                fx.clock.set(initial + TimeDelta::seconds(elapsed));
                tx.commit().await.unwrap();
            },
        );
        let (status, error) = response;
        assert_eq!(status, StatusCode::CONFLICT, "{error}");
        let expected = if elapsed == 60 {
            "QUOTE_STALE"
        } else {
            "HOLD_EXPIRED"
        };
        assert_eq!(error["code"], expected);
    }
    assert!(
        medi_cine_backend::jobs::hold_expiry::run_once(&pool, fx.clock.now())
            .await
            .unwrap()
    );
    let available: i64 =
        sqlx::query_scalar("SELECT count(*) FROM showtime_seats WHERE status = 'AVAILABLE'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(available, 2);
    let events: Vec<Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox_events WHERE event_type = 'EVT-SEAT' ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[1]["changes"][0]["state"], "AVAILABLE");
    assert_eq!(events[1]["changes"][1]["state"], "AVAILABLE");
    assert_eq!(uc18_write_counts(&pool).await, (1, 0, 0));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05", "uc18"))]
async fn sc_u18_quote_uses_current_time_after_waiting(pool: PgPool) {
    let fx = PgFixture::new(&pool).await;
    let hold = uc18_hold(&fx, &fx.seats).await;
    let starts = fx.clock.now() + TimeDelta::seconds(301);
    let mut tx = pool.begin().await.unwrap();
    let writer: i32 = sqlx::query_scalar(
        "UPDATE promotions SET start_at = $1, version = version + 1 WHERE code = 'DEMO10'
         RETURNING pg_backend_pid()",
    )
    .bind(starts)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    let ((status, quote), ()) = tokio::join!(
        uc18_quote(&fx, &hold, "uc18_current_time_1", Some("DEMO10")),
        async {
            wait_for_uc18_promotion_lock(&pool, writer).await;
            fx.clock.set(starts);
            tx.commit().await.unwrap();
        }
    );
    assert_eq!(status, StatusCode::CREATED, "{quote}");
    assert_eq!(quote["promotionVersion"], 2);
    assert_eq!(quote["serverTime"], json!(starts));
    assert_eq!(quote["remainingSeconds"], 299);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_uc10_price_rules_crud_pagination_idempotency_audit_and_production_router(pool: PgPool) {
    // SC-U10-B01, SC-U10-B02, SC-U10-B03, SC-U10-A01, SC-U10-A02, SC-U10-A04
    let fx = PgFixture::new(&pool).await;

    // Seeded REGULAR/WEEKEND rule is returned
    let (status, _, initial_list) = fx
        .request(
            Method::GET,
            "/admin/price-rules",
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(initial_list["items"].as_array().unwrap().len(), 1);
    assert_eq!(initial_list["items"][0]["seatType"], "REGULAR");
    assert_eq!(initial_list["items"][0]["category"], "WEEKEND");
    assert_eq!(initial_list["items"][0]["amount"], 100_000);

    // Create VIP/WEEKDAY -> 201 Created
    let vip_payload = json!({
        "seatType": "VIP",
        "category": "WEEKDAY",
        "amount": 135000,
        "currency": "VND"
    });
    let (status, replayed, created) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_vip_0001"),
            vip_payload.clone(),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(replayed.is_none());
    let vip_id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(created["version"], 1);
    assert_eq!(created["amount"], 135_000);

    // Replay returns identical response with Idempotency-Replayed: true
    let (status, replayed, replayed_body) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_vip_0001"),
            vip_payload,
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(replayed.as_deref(), Some("true"));
    assert_eq!(replayed_body["id"], vip_id);

    // Same key with different payload -> 409 IDEMPOTENCY_KEY_REUSED
    let (status, _, reused) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_vip_0001"),
            json!({"seatType": "VIP", "category": "WEEKDAY", "amount": 140000, "currency": "VND"}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reused["code"], "IDEMPOTENCY_KEY_REUSED");

    // Duplicate (VIP, WEEKDAY) under new key -> 409 PRICE_RULE_DUPLICATE
    let (status, _, dup) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_vip_dup2"),
            json!({"seatType": "VIP", "category": "WEEKDAY", "amount": 145000, "currency": "VND"}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(dup["code"], "PRICE_RULE_DUPLICATE");

    // Create SWEETBOX/EARLY -> 3 rules total for cursor pagination
    let (status, _, _) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_swb_0001"),
            json!({"seatType": "SWEETBOX", "category": "EARLY", "amount": 220000, "currency": "VND"}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);

    // Cursor pagination with limit=1 walks all 3 rules with no duplicates
    let mut seen_ids = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let path = match &cursor {
            Some(c) => format!("/admin/price-rules?limit=1&cursor={c}"),
            None => "/admin/price-rules?limit=1".to_owned(),
        };
        let (status, _, page) = fx
            .request(Method::GET, &path, Some(ADMIN), None, Value::Null)
            .await;
        assert_eq!(status, StatusCode::OK);
        let items = page["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        seen_ids.push(items[0]["id"].as_str().unwrap().to_owned());
        cursor = page["nextCursor"].as_str().map(ToOwned::to_owned);
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(seen_ids.len(), 3);
    seen_ids.sort();
    seen_ids.dedup();
    assert_eq!(seen_ids.len(), 3);

    // Invalid cursor -> 400 INVALID_CURSOR
    let (status, _, bad_cursor) = fx
        .request(
            Method::GET,
            "/admin/price-rules?cursor=not-a-valid-cursor",
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_cursor["code"], "INVALID_CURSOR");

    // GET single price rule & PATCH update + version conflict
    let (status, _, fetched) = fx
        .request(
            Method::GET,
            &format!("/admin/price-rules/{vip_id}"),
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["amount"], 135_000);

    let (status, _, updated) = fx
        .request(
            Method::PATCH,
            &format!("/admin/price-rules/{vip_id}"),
            Some(ADMIN),
            Some("pg_pr_update_vip_0001"),
            json!({"expectedVersion": 1, "amount": 150000}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["version"], 2);
    assert_eq!(updated["amount"], 150_000);

    let (status, _, conflict) = fx
        .request(
            Method::PATCH,
            &format!("/admin/price-rules/{vip_id}"),
            Some(ADMIN),
            Some("pg_pr_update_vip_0002"),
            json!({"expectedVersion": 1, "amount": 160000}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(conflict["code"], "VERSION_CONFLICT");
    assert_eq!(conflict["context"]["currentVersion"], 2);

    // Advance clock past 24h TTL and verify expired Idempotency-Key can be reused cleanly
    // Extend admin session expiry so auth remains valid after clock advance
    sqlx::query("UPDATE sessions SET expires_at = expires_at + interval '48 hours'")
        .execute(&pool)
        .await
        .unwrap();
    fx.clock.set(fx.clock.now() + TimeDelta::hours(25));

    let weekend_vip =
        json!({"seatType": "VIP", "category": "WEEKEND", "amount": 165000, "currency": "VND"});
    let (status, replayed, reused_after_expiry) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_vip_0001"),
            weekend_vip.clone(),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(replayed.is_none());
    assert_eq!(reused_after_expiry["category"], "WEEKEND");
    assert_eq!(reused_after_expiry["amount"], 165_000);

    let (status, replayed, _) = fx
        .request(
            Method::POST,
            "/admin/price-rules",
            Some(ADMIN),
            Some("pg_pr_create_vip_0001"),
            weekend_vip,
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(replayed.as_deref(), Some("true"));

    // Verify audit_logs and idempotency_keys.resource_id were recorded transactionally
    let audit_rows: Vec<(String, Option<Value>, Option<Value>)> = sqlx::query_as(
        "SELECT action, old_value, new_value
         FROM audit_logs
         WHERE entity_type = 'PRICE_RULE'
         ORDER BY id ASC",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(audit_rows.len(), 4);
    assert_eq!(audit_rows[0].0, "createPriceRule");
    assert!(audit_rows[0].1.is_none());
    assert_eq!(
        audit_rows[0].2.as_ref().unwrap()["value"]["amount"],
        135_000
    );
    assert_eq!(audit_rows[2].0, "updatePriceRule");
    assert_eq!(audit_rows[2].1.as_ref().unwrap()["amount"], 135_000);
    assert_eq!(
        audit_rows[2].2.as_ref().unwrap()["value"]["amount"],
        150_000
    );

    let missing_resource_ids: i64 = sqlx::query_scalar(
        "SELECT count(*)
         FROM idempotency_keys
         WHERE operation_id IN ('createPriceRule', 'updatePriceRule')
           AND resource_id IS NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(missing_resource_ids, 0);

    // Smoke-test production bootstrap::router::router wiring for UC10 and UC15
    let prod_router = bootstrap::router::router(pool.clone(), Duration::hours(8));
    let (status, _, prod_rules) = send_raw(
        &prod_router,
        Method::GET,
        "/api/v1/admin/price-rules",
        Some(&format!("be02-test-session:{ADMIN}")),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(prod_rules["items"].as_array().unwrap().len(), 4);

    let (status, _, prod_promos) = send_raw(
        &prod_router,
        Method::GET,
        "/api/v1/admin/promotions",
        Some(&format!("be02-test-session:{ADMIN}")),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!prod_promos["items"].as_array().unwrap().is_empty());

    let (status, _, staff_forbidden) = send_raw(
        &prod_router,
        Method::GET,
        "/api/v1/admin/promotions",
        Some(&format!("be02-test-session:{STAFF}")),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(staff_forbidden["code"], "ROLE_FORBIDDEN");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_uc15_promotions_conditions_batch_refs_and_audit(pool: PgPool) {
    // SC-U15-B01, SC-U15-B02, SC-U15-B03, SC-U15-B04, SC-U15-A01, SC-U15-A02
    let fx = PgFixture::new(&pool).await;

    // Unknown movie reference -> 422 INVALID_REFERENCE
    let (status, _, bad_movie) = fx
        .request(
            Method::POST,
            "/admin/promotions",
            Some(ADMIN),
            Some("pg_prm_bad_movie_0001"),
            json!({
                "code": "BADREF1",
                "name": "Bad Movie Ref",
                "startsAt": "2026-11-01T00:00:00Z",
                "endsAt": "2026-12-31T00:00:00Z",
                "active": true,
                "conditions": {
                    "minimumSubtotal": 50000,
                    "movieIds": ["00000000-0000-0000-0000-000000000099"],
                    "showtimeIds": [],
                    "seatTypes": []
                },
                "discountType": "FIXED_AMOUNT",
                "value": 10000,
                "maxDiscount": null
            }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(bad_movie["code"], "INVALID_REFERENCE");

    // Unknown showtime reference -> 422 INVALID_REFERENCE
    let (status, _, bad_showtime) = fx
        .request(
            Method::POST,
            "/admin/promotions",
            Some(ADMIN),
            Some("pg_prm_bad_shw_0001"),
            json!({
                "code": "BADREF2",
                "name": "Bad Showtime Ref",
                "startsAt": "2026-11-01T00:00:00Z",
                "endsAt": "2026-12-31T00:00:00Z",
                "active": true,
                "conditions": {
                    "minimumSubtotal": 0,
                    "movieIds": [],
                    "showtimeIds": ["00000000-0000-0000-0000-000000000099"],
                    "seatTypes": []
                },
                "discountType": "FIXED_AMOUNT",
                "value": 10000,
                "maxDiscount": null
            }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(bad_showtime["code"], "INVALID_REFERENCE");

    // Create promotion referencing real movie, showtime, and seatTypes
    let (status, _, created) = fx
        .request(
            Method::POST,
            "/admin/promotions",
            Some(ADMIN),
            Some("pg_prm_create_cond_01"),
            json!({
                "code": "TARGETED25",
                "name": "Targeted Promo",
                "startsAt": "2026-11-01T00:00:00Z",
                "endsAt": "2026-12-31T00:00:00Z",
                "active": true,
                "conditions": {
                    "minimumSubtotal": 50000,
                    "movieIds": [fx.movie_id],
                    "showtimeIds": [fx.showtime_id],
                    "seatTypes": ["REGULAR", "VIP"]
                },
                "discountType": "FIXED_AMOUNT",
                "value": 25000,
                "maxDiscount": null
            }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let promo_id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(created["version"], 1);
    assert_eq!(created["conditions"]["movieIds"], json!([fx.movie_id]));
    assert_eq!(
        created["conditions"]["showtimeIds"],
        json!([fx.showtime_id])
    );
    assert_eq!(
        created["conditions"]["seatTypes"],
        json!(["REGULAR", "VIP"])
    );

    // GET single promotion and paginated LIST both return hydrated conditions
    let (status, _, fetched) = fx
        .request(
            Method::GET,
            &format!("/admin/promotions/{promo_id}"),
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["conditions"], created["conditions"]);

    let (status, _, page1) = fx
        .request(
            Method::GET,
            "/admin/promotions?limit=2",
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page1["items"].as_array().unwrap().len(), 2);
    assert_eq!(page1["items"][0]["id"], promo_id);
    assert_eq!(page1["items"][0]["conditions"], created["conditions"]);
    assert!(page1["nextCursor"].as_str().is_some());

    // Duplicate code -> 409 PROMOTION_CODE_DUPLICATE
    let (status, _, dup) = fx
        .request(
            Method::POST,
            "/admin/promotions",
            Some(ADMIN),
            Some("pg_prm_create_dup_001"),
            json!({
                "code": "DEMO10",
                "name": "Duplicate Seeded Code",
                "startsAt": "2026-11-01T00:00:00Z",
                "endsAt": "2026-12-31T00:00:00Z",
                "active": true,
                "conditions": {"minimumSubtotal": 0, "movieIds": [], "showtimeIds": [], "seatTypes": []},
                "discountType": "FIXED_AMOUNT",
                "value": 5000,
                "maxDiscount": null
            }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(dup["code"], "PROMOTION_CODE_DUPLICATE");

    // PATCH: switch to PERCENTAGE + replace conditions + deactivate
    let (status, _, updated) = fx
        .request(
            Method::PATCH,
            &format!("/admin/promotions/{promo_id}"),
            Some(ADMIN),
            Some("pg_prm_patch_v1_0001"),
            json!({
                "expectedVersion": 1,
                "active": false,
                "discountType": "PERCENTAGE",
                "value": 2000,
                "maxDiscount": 40000,
                "conditions": {
                    "minimumSubtotal": 80000,
                    "movieIds": [],
                    "showtimeIds": [fx.showtime_id],
                    "seatTypes": ["REGULAR"]
                }
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["version"], 2);
    assert_eq!(updated["active"], false);
    assert_eq!(updated["discountType"], "PERCENTAGE");
    assert_eq!(updated["maxDiscount"], 40_000);
    assert_eq!(updated["conditions"]["movieIds"], json!([]));
    assert_eq!(
        updated["conditions"]["showtimeIds"],
        json!([fx.showtime_id])
    );
    assert_eq!(updated["conditions"]["seatTypes"], json!(["REGULAR"]));

    // PATCH renaming to existing code DEMO10 -> 409 PROMOTION_CODE_DUPLICATE
    let (status, _, patch_dup) = fx
        .request(
            Method::PATCH,
            &format!("/admin/promotions/{promo_id}"),
            Some(ADMIN),
            Some("pg_prm_patch_dup_0002"),
            json!({"expectedVersion": 2, "code": "DEMO10"}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(patch_dup["code"], "PROMOTION_CODE_DUPLICATE");

    // PATCH with stale expectedVersion=1 -> 409 VERSION_CONFLICT
    let (status, _, stale) = fx
        .request(
            Method::PATCH,
            &format!("/admin/promotions/{promo_id}"),
            Some(ADMIN),
            Some("pg_prm_patch_stl_0003"),
            json!({"expectedVersion": 1, "active": true}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(stale["code"], "VERSION_CONFLICT");
    assert_eq!(stale["context"]["currentVersion"], 2);

    // Verify audit_logs and idempotency_keys.resource_id
    let audit_rows: Vec<(String, Option<Value>, Option<Value>)> = sqlx::query_as(
        "SELECT action, old_value, new_value
         FROM audit_logs
         WHERE entity_type = 'PROMOTION'
         ORDER BY id ASC",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(audit_rows.len(), 2);
    assert_eq!(audit_rows[0].0, "createPromotion");
    assert!(audit_rows[0].1.is_none());
    assert_eq!(
        audit_rows[0].2.as_ref().unwrap()["value"]["code"],
        "TARGETED25"
    );
    assert_eq!(audit_rows[1].0, "updatePromotion");
    assert_eq!(audit_rows[1].1.as_ref().unwrap()["active"], true);
    assert_eq!(audit_rows[1].2.as_ref().unwrap()["value"]["active"], false);

    let missing_resource_ids: i64 = sqlx::query_scalar(
        "SELECT count(*)
         FROM idempotency_keys
         WHERE operation_id IN ('createPromotion', 'updatePromotion')
           AND resource_id IS NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(missing_resource_ids, 0);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_uc10_and_uc15_stale_quote_and_preserved_booking_snapshots(pool: PgPool) {
    // SC-U10-A03 & SC-U15-A03:
    // Price rule or promotion edits invalidate unconfirmed quotes (409 QUOTE_STALE),
    // force new quotes to reflect the latest pricing/promo state, and preserve snapshots
    // of already-confirmed PENDING bookings.
    let fx = PgFixture::new(&pool).await;

    // 1. OWNER_A holds seat_a01, quotes with DEMO10, and confirms PENDING booking
    let (status, _, hold_a) = fx
        .request(
            Method::POST,
            "/seat-holds",
            Some(OWNER_A),
            Some("sc_hold_owner_a_0001"),
            json!({"showtimeId": fx.showtime_id, "seatIds": [fx.seats[0]]}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let hold_a_id = hold_a["id"].as_str().unwrap().to_owned();

    let (status, _, quote_a) = fx
        .request(
            Method::POST,
            &format!("/seat-holds/{hold_a_id}/quotes"),
            Some(OWNER_A),
            Some("sc_quote_owner_a_0001"),
            json!({"promotionCode": "DEMO10"}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(quote_a["subtotal"], 100_000);
    assert_eq!(quote_a["discount"], 10_000);
    assert_eq!(quote_a["total"], 90_000);
    let quote_a_id = quote_a["id"].as_str().unwrap().to_owned();

    let (status, _, booking_a) = fx
        .request(
            Method::POST,
            "/bookings",
            Some(OWNER_A),
            Some("sc_book_owner_a_0001"),
            json!({"holdId": hold_a_id, "quoteId": quote_a_id}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let booking_a_id = booking_a["id"].as_str().unwrap().to_owned();
    assert_eq!(booking_a["status"], "PENDING");

    // 2. OWNER_B holds seat_a02 and creates an unconfirmed quote with DEMO10
    let (status, _, hold_b) = fx
        .request(
            Method::POST,
            "/seat-holds",
            Some(OWNER_B),
            Some("sc_hold_owner_b_0001"),
            json!({"showtimeId": fx.showtime_id, "seatIds": [fx.seats[1]]}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let hold_b_id = hold_b["id"].as_str().unwrap().to_owned();

    let (status, _, quote_b_v1) = fx
        .request(
            Method::POST,
            &format!("/seat-holds/{hold_b_id}/quotes"),
            Some(OWNER_B),
            Some("sc_quote_owner_b_0001"),
            json!({"promotionCode": "DEMO10"}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(quote_b_v1["subtotal"], 100_000);
    assert_eq!(quote_b_v1["discount"], 10_000);
    assert_eq!(quote_b_v1["total"], 90_000);
    let quote_b_v1_id = quote_b_v1["id"].as_str().unwrap().to_owned();

    // 3. SC-U10-A03: Admin updates REGULAR/WEEKEND price rule 100,000 -> 110,000
    let (status, _, rules) = fx
        .request(
            Method::GET,
            "/admin/price-rules",
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let regular_weekend_id = rules["items"][0]["id"].as_str().unwrap().to_owned();

    let (status, _, updated_rule) = fx
        .request(
            Method::PATCH,
            &format!("/admin/price-rules/{regular_weekend_id}"),
            Some(ADMIN),
            Some("sc_u10_a03_patch_0001"),
            json!({"expectedVersion": 1, "amount": 110000}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated_rule["version"], 2);
    assert_eq!(updated_rule["amount"], 110_000);

    // OWNER_B confirming stale quote -> 409 QUOTE_STALE
    let (status, _, stale_price) = fx
        .request(
            Method::POST,
            "/bookings",
            Some(OWNER_B),
            Some("sc_book_b_stale_p001"),
            json!({"holdId": hold_b_id, "quoteId": quote_b_v1_id}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(stale_price["code"], "QUOTE_STALE");
    assert_eq!(stale_price["context"]["reason"], "QUOTE_INPUTS_CHANGED");

    // OWNER_A's confirmed PENDING booking preserves original 100,000 / 10,000 / 90,000 snapshot
    let (status, _, booking_a_after_price) = fx
        .request(
            Method::GET,
            &format!("/bookings/{booking_a_id}"),
            Some(OWNER_A),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(booking_a_after_price["quoteSnapshot"]["subtotal"], 100_000);
    assert_eq!(booking_a_after_price["quoteSnapshot"]["discount"], 10_000);
    assert_eq!(booking_a_after_price["quoteSnapshot"]["total"], 90_000);

    // OWNER_B requests a fresh quote -> picks up new price 110,000 with DEMO10 discount 10,000
    let (status, _, quote_b_v2) = fx
        .request(
            Method::POST,
            &format!("/seat-holds/{hold_b_id}/quotes"),
            Some(OWNER_B),
            Some("sc_quote_owner_b_0002"),
            json!({"promotionCode": "DEMO10"}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(quote_b_v2["subtotal"], 110_000);
    assert_eq!(quote_b_v2["discount"], 10_000);
    assert_eq!(quote_b_v2["total"], 100_000);
    assert_eq!(quote_b_v2["pricingVersion"], 2);
    let quote_b_v2_id = quote_b_v2["id"].as_str().unwrap().to_owned();

    // 4. SC-U15-A03: Admin deactivates DEMO10
    let (status, _, promos) = fx
        .request(
            Method::GET,
            "/admin/promotions",
            Some(ADMIN),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let demo10_id = promos["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["code"] == "DEMO10")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let (status, _, deactivated) = fx
        .request(
            Method::PATCH,
            &format!("/admin/promotions/{demo10_id}"),
            Some(ADMIN),
            Some("sc_u15_a03_patch_0001"),
            json!({"expectedVersion": 1, "active": false}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(deactivated["active"], false);
    assert_eq!(deactivated["version"], 2);

    // OWNER_B confirming quote_b_v2 (using deactivated DEMO10) -> 409 QUOTE_STALE
    let (status, _, stale_promo) = fx
        .request(
            Method::POST,
            "/bookings",
            Some(OWNER_B),
            Some("sc_book_b_stale_pr02"),
            json!({"holdId": hold_b_id, "quoteId": quote_b_v2_id}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(stale_promo["code"], "QUOTE_STALE");

    // OWNER_B requesting a new quote with deactivated DEMO10 -> 422 PROMOTION_INVALID
    let (status, _, promo_invalid) = fx
        .request(
            Method::POST,
            &format!("/seat-holds/{hold_b_id}/quotes"),
            Some(OWNER_B),
            Some("sc_quote_owner_b_0003"),
            json!({"promotionCode": "DEMO10"}),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(promo_invalid["code"], "PROMOTION_INVALID");

    // OWNER_B requests a fresh quote without promotion and confirms booking successfully
    let (status, _, quote_b_v3) = fx
        .request(
            Method::POST,
            &format!("/seat-holds/{hold_b_id}/quotes"),
            Some(OWNER_B),
            Some("sc_quote_owner_b_0004"),
            json!({"promotionCode": null}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(quote_b_v3["subtotal"], 110_000);
    assert_eq!(quote_b_v3["discount"], 0);
    assert_eq!(quote_b_v3["total"], 110_000);
    let quote_b_v3_id = quote_b_v3["id"].as_str().unwrap().to_owned();

    let (status, _, booking_b) = fx
        .request(
            Method::POST,
            "/bookings",
            Some(OWNER_B),
            Some("sc_book_owner_b_0003"),
            json!({"holdId": hold_b_id, "quoteId": quote_b_v3_id}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(booking_b["quoteSnapshot"]["total"], 110_000);

    // OWNER_A's PENDING booking STILL retains its original DEMO10 discount snapshot
    let (status, _, booking_a_final) = fx
        .request(
            Method::GET,
            &format!("/bookings/{booking_a_id}"),
            Some(OWNER_A),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(booking_a_final["quoteSnapshot"]["subtotal"], 100_000);
    assert_eq!(booking_a_final["quoteSnapshot"]["discount"], 10_000);
    assert_eq!(booking_a_final["quoteSnapshot"]["total"], 90_000);
}
