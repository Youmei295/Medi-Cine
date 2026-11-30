mod common;

use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use medi_cine_backend::{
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
};
use tower::ServiceExt;

fn test_app() -> axum::Router {
    let state = common::state_with_static_auth()
        .with_pricing(Arc::new(InMemoryPriceRuleStore::default()))
        .with_promotions(Arc::new(InMemoryPromotionStore::default()));
    http::router(state)
}

#[tokio::test]
async fn uc10_price_rule_crud_validation_duplicate_and_version_conflict() {
    // SC-U10-B02, SC-U10-A01, SC-U10-A02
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
}

#[tokio::test]
async fn uc15_promotion_crud_validation_duplicate_and_version_conflict() {
    // SC-U15-B02, SC-U15-A01, SC-U15-A02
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
    // Unchanged fields preserved
    assert_eq!(promo_v2.code, "FIXED20K");

    // Stale expectedVersion=1 -> 409 VERSION_CONFLICT with currentVersion=2
    let stale = app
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
}
