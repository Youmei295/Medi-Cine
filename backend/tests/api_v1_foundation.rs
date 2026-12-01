mod common;

use axum::{
    Json, Router,
    body::Body,
    http::{Request, StatusCode, header},
    middleware,
    routing::{get, post},
};
use medi_cine_backend::{
    http::{
        self,
        auth::{AdminActor, AuthenticatedActor, CustomerActor, DbSessionVerifier, StaffActor},
        extract::{StrictJson, ValidatedQuery},
        pagination::{Page, parse_page_limit},
        request_id::{REQUEST_ID_HEADER, is_valid_opaque_id, request_id_middleware},
        v1_error::{ApiError, ErrorBody},
    },
    state::AppState,
};
use serde::{Deserialize, Serialize};
use tower::ServiceExt;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SamplePayload {
    amount_vnd: i64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleQuery {
    limit: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActorReply {
    user_id: i64,
    role: String,
}

fn test_app() -> Router {
    let state = common::state_with_static_auth();
    Router::new()
        .route("/test/strict-json", post(strict_json_handler))
        .route("/test/query", get(query_handler))
        .route("/test/customer", get(customer_only_handler))
        .route("/test/staff", get(staff_only_handler))
        .route("/test/admin", get(admin_only_handler))
        .route("/test/owner/{owner_id}", get(owner_check_handler))
        .route("/test/version-conflict", get(version_conflict_handler))
        .route("/test/retry-after", get(retry_after_handler))
        .layer(middleware::from_fn(request_id_middleware))
        .with_state(state)
}

async fn strict_json_handler(
    StrictJson(payload): StrictJson<SamplePayload>,
) -> Result<Json<serde_json::Value>, ApiError> {
    Ok(Json(serde_json::json!({ "amountVnd": payload.amount_vnd })))
}

async fn query_handler(
    ValidatedQuery(query): ValidatedQuery<SampleQuery>,
) -> Result<Json<Page<String>>, ApiError> {
    let _limit = parse_page_limit(query.limit)?;
    Ok(Json(Page::empty()))
}

async fn customer_only_handler(CustomerActor(actor): CustomerActor) -> Json<ActorReply> {
    Json(ActorReply {
        user_id: actor.user_id,
        role: actor.role.as_str().to_owned(),
    })
}

async fn staff_only_handler(StaffActor(actor): StaffActor) -> Json<ActorReply> {
    Json(ActorReply {
        user_id: actor.user_id,
        role: actor.role.as_str().to_owned(),
    })
}

async fn admin_only_handler(AdminActor(actor): AdminActor) -> Json<ActorReply> {
    Json(ActorReply {
        user_id: actor.user_id,
        role: actor.role.as_str().to_owned(),
    })
}

async fn owner_check_handler(
    CustomerActor(actor): CustomerActor,
    axum::extract::Path(owner_id): axum::extract::Path<i64>,
) -> Result<StatusCode, ApiError> {
    actor.ensure_owner(owner_id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn version_conflict_handler() -> ApiError {
    ApiError::version_conflict(3)
}

async fn retry_after_handler() -> ApiError {
    ApiError::conflict("IDEMPOTENCY_IN_PROGRESS", "Request is still processing").with_retry_after(5)
}

#[tokio::test]
async fn health_and_v1_fallback_include_matching_request_id() {
    let app = http::router(common::state_with_static_auth());

    let health_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health_resp.status(), StatusCode::OK);
    let health_req_id = health_resp
        .headers()
        .get(&REQUEST_ID_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap();
    assert!(is_valid_opaque_id(health_req_id));

    let missing_resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/does-not-exist")
                .header(REQUEST_ID_HEADER, "req_custom_trace_01")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);
    let header_id = missing_resp
        .headers()
        .get(&REQUEST_ID_HEADER)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    assert_eq!(header_id, "req_custom_trace_01");

    let body: ErrorBody = common::read_json(missing_resp).await;
    assert_eq!(body.code, "RESOURCE_NOT_FOUND");
    assert_eq!(body.request_id, header_id);
    assert!(body.details.is_empty());
}

#[tokio::test]
async fn invalid_client_request_id_is_replaced() {
    let app = http::router(common::state_with_static_auth());

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/unknown")
                .header(REQUEST_ID_HEADER, "bad request id!")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    let header_id = resp
        .headers()
        .get(&REQUEST_ID_HEADER)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    assert!(header_id.starts_with("req_"));
    assert!(is_valid_opaque_id(&header_id));

    let body: ErrorBody = common::read_json(resp).await;
    assert_eq!(body.request_id, header_id);
}

#[tokio::test]
async fn ready_returns_503_when_database_is_unreachable() {
    let app = http::router(common::state_with_static_auth());

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/ready")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn strict_json_distinguishes_400_malformed_and_422_unknown_field() {
    let app = test_app();

    // Malformed JSON syntax -> 400
    let malformed = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/test/strict-json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{bad json"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
    let malformed_body: ErrorBody = common::read_json(malformed).await;
    assert_eq!(malformed_body.code, "MALFORMED_JSON");

    // Unknown field -> 422
    let unknown_field = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/test/strict-json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"amountVnd": 75000, "extra": true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unknown_field.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let unknown_body: ErrorBody = common::read_json(unknown_field).await;
    assert_eq!(unknown_body.code, "VALIDATION_ERROR");
    assert!(!unknown_body.details.is_empty());

    // Valid JSON -> 200
    let ok = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/test/strict-json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"amountVnd": 75000}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok.status(), StatusCode::OK);
}

#[tokio::test]
async fn validated_query_rejects_unknown_and_out_of_range_params_with_400() {
    let app = test_app();

    let unknown = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/query?sort=price")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
    let unknown_body: ErrorBody = common::read_json(unknown).await;
    assert_eq!(unknown_body.code, "INVALID_QUERY");

    let out_of_range = app
        .oneshot(
            Request::builder()
                .uri("/test/query?limit=101")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(out_of_range.status(), StatusCode::BAD_REQUEST);
    let range_body: ErrorBody = common::read_json(out_of_range).await;
    assert_eq!(range_body.code, "INVALID_QUERY");
}

#[tokio::test]
async fn rbac_and_ownership_guards_enforce_api_guide_rules() {
    let app = test_app();

    // Missing auth -> 401
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/customer")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // ADMIN does NOT inherit Customer personal endpoints -> 403
    let admin_as_customer = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/customer")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admin_as_customer.status(), StatusCode::FORBIDDEN);

    // ADMIN CAN call Staff admission endpoints -> 200
    let admin_as_staff = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/staff")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admin_as_staff.status(), StatusCode::OK);

    // STAFF cannot call Admin endpoints -> 403
    let staff_as_admin = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/admin")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(staff_as_admin.status(), StatusCode::FORBIDDEN);

    // Foreign ownership returns 404 RESOURCE_NOT_FOUND
    let foreign_owner = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/owner/999")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(foreign_owner.status(), StatusCode::NOT_FOUND);

    // Own resource succeeds -> 204
    let same_owner = app
        .oneshot(
            Request::builder()
                .uri("/test/owner/1")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(same_owner.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn error_context_and_retry_after_headers_match_contract() {
    let app = test_app();

    let conflict = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/test/version-conflict")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    let conflict_body: ErrorBody = common::read_json(conflict).await;
    assert_eq!(conflict_body.code, "VERSION_CONFLICT");
    assert_eq!(conflict_body.context.unwrap().current_version, Some(3));

    let retry = app
        .oneshot(
            Request::builder()
                .uri("/test/retry-after")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(retry.status(), StatusCode::CONFLICT);
    assert_eq!(retry.headers().get(header::RETRY_AFTER).unwrap(), "5");
    let retry_body: ErrorBody = common::read_json(retry).await;
    assert_eq!(retry_body.context.unwrap().retry_after_seconds, Some(5));
}

#[tokio::test]
#[ignore = "Requires running PostgreSQL with migrations 001-015 and seed 001 applied"]
async fn db_ready_and_session_verifier_work_against_postgres() {
    let pool = common::connect_test_db().await;
    let app = http::router(AppState::new(pool.clone()));

    let ready = app
        .oneshot(
            Request::builder()
                .uri("/ready")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ready.status(), StatusCode::OK);

    let token = common::insert_test_session(&pool, 1).await;
    let verifier = DbSessionVerifier::new(pool.clone());
    let actor: AuthenticatedActor =
        medi_cine_backend::http::auth::AuthVerifier::verify_bearer(&verifier, &token)
            .await
            .expect("Active DB session should authenticate");
    assert_eq!(actor.user_id, 1);

    // Clean up inserted session
    sqlx::query("DELETE FROM sessions WHERE id = $1")
        .bind(actor.session_id)
        .execute(&pool)
        .await
        .expect("Failed to clean up test session");
}
