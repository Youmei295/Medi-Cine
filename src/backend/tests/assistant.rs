mod common;

use std::{
    net::SocketAddr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{Method, Request, StatusCode},
};
use chrono::{DateTime, Duration, TimeZone, Utc};
use medi_cine_backend::{
    bootstrap,
    clock::FixedClock,
    domain::assistant::{
        AssistantConfig, CatalogueSnapshot, ProviderAnswer, ProviderRecommendation,
        PublicMovieSummary, PublicShowtimeSummary,
    },
    http::{
        self,
        auth::BoxFuture,
        v1::assistant::{AssistantService, InMemoryAssistantCatalogue, PgAssistantCatalogueSource},
    },
    infrastructure::ai::{AiProvider, AiProviderError, AiRecommendationRequest},
    state::AppState,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

#[derive(Clone)]
struct RecordingProvider {
    calls: Arc<AtomicUsize>,
    captured_requests: Arc<Mutex<Vec<AiRecommendationRequest>>>,
    outcome: Arc<Mutex<Result<ProviderAnswer, AiProviderError>>>,
}

impl RecordingProvider {
    fn ok(answer: ProviderAnswer) -> Self {
        Self {
            calls: Arc::new(AtomicUsize::new(0)),
            captured_requests: Arc::new(Mutex::new(Vec::new())),
            outcome: Arc::new(Mutex::new(Ok(answer))),
        }
    }

    fn err(error: AiProviderError) -> Self {
        Self {
            calls: Arc::new(AtomicUsize::new(0)),
            captured_requests: Arc::new(Mutex::new(Vec::new())),
            outcome: Arc::new(Mutex::new(Err(error))),
        }
    }

    fn call_count(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    fn last_request(&self) -> Option<AiRecommendationRequest> {
        self.captured_requests.lock().unwrap().last().cloned()
    }
}

impl AiProvider for RecordingProvider {
    fn recommend<'a>(
        &'a self,
        request: &'a AiRecommendationRequest,
    ) -> BoxFuture<'a, Result<ProviderAnswer, AiProviderError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.captured_requests.lock().unwrap().push(request.clone());
        let outcome = self.outcome.lock().unwrap().clone();
        Box::pin(async move { outcome })
    }
}

fn fixed_now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 20, 10, 0, 0).unwrap()
}

fn sample_snapshot() -> CatalogueSnapshot {
    CatalogueSnapshot {
        movies: vec![
            PublicMovieSummary {
                id: "mov_demo_01".to_owned(),
                title: "Interstellar Dawn".to_owned(),
                genres: vec!["Sci-Fi".to_owned(), "Drama".to_owned()],
                duration_minutes: Some(148),
                age_rating: "T13".to_owned(),
                status: "NOW_SHOWING".to_owned(),
                supported_formats: vec!["2D".to_owned(), "IMAX".to_owned()],
                average_rating: Some(4.7),
                review_count: 15,
            },
            PublicMovieSummary {
                id: "mov_demo_02".to_owned(),
                title: "Midnight Comedy".to_owned(),
                genres: vec!["Comedy".to_owned()],
                duration_minutes: Some(98),
                age_rating: "P".to_owned(),
                status: "COMING_SOON".to_owned(),
                supported_formats: vec!["2D".to_owned()],
                average_rating: None,
                review_count: 0,
            },
        ],
        showtimes: vec![
            PublicShowtimeSummary {
                id: "shw_demo_01".to_owned(),
                movie_id: "mov_demo_01".to_owned(),
                starts_at: fixed_now() + Duration::hours(4),
                format: "IMAX".to_owned(),
                pricing_category: "WEEKDAY".to_owned(),
            },
            PublicShowtimeSummary {
                id: "shw_demo_02".to_owned(),
                movie_id: "mov_demo_02".to_owned(),
                starts_at: fixed_now() + Duration::hours(6),
                format: "2D".to_owned(),
                pricing_category: "WEEKDAY".to_owned(),
            },
        ],
    }
}

fn enabled_config() -> AssistantConfig {
    AssistantConfig {
        enabled_override: Some(true),
        api_key: Some("gsk_test_token".to_owned()),
        ..AssistantConfig::default()
    }
}

fn build_in_memory_router(
    config: AssistantConfig,
    db_ai_enabled: bool,
    provider: Option<Arc<dyn AiProvider>>,
) -> axum::Router {
    let catalogue = Arc::new(InMemoryAssistantCatalogue {
        db_ai_enabled,
        snapshot: sample_snapshot(),
    });
    let service = Arc::new(AssistantService::new(config, catalogue, provider));
    let state = common::state_with_static_auth()
        .with_clock(Arc::new(FixedClock::new(fixed_now())))
        .with_assistant(service);
    http::router(state)
}

async fn post_query(
    app: &axum::Router,
    ip: &str,
    body: String,
) -> (StatusCode, axum::http::HeaderMap, Value) {
    let addr: SocketAddr = format!("{ip}:42000").parse().unwrap();
    let request = Request::builder()
        .method(Method::POST)
        .uri("/api/v1/assistant/queries")
        .header("content-type", "application/json")
        .extension(ConnectInfo(addr))
        .body(Body::from(body))
        .unwrap();

    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let json: Value = common::read_json(response).await;
    (status, headers, json)
}

#[tokio::test]
async fn disabled_feature_returns_503_feature_disabled_with_movies_fallback() {
    let provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "Should never run".to_owned(),
        recommendations: vec![],
    }));
    let config = AssistantConfig {
        enabled_override: None,
        api_key: Some("gsk_test".to_owned()),
        ..AssistantConfig::default()
    };
    let app = build_in_memory_router(config, false, Some(provider.clone()));

    let (status, _, body) = post_query(
        &app,
        "127.0.0.1",
        json!({ "query": "Phim hay tối nay" }).to_string(),
    )
    .await;

    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["code"], "FEATURE_DISABLED");
    assert_eq!(body["context"]["reason"], "/movies");
    assert_eq!(provider.call_count(), 0);
}

#[tokio::test]
async fn missing_provider_returns_503_ai_unavailable_with_movies_fallback() {
    let app = build_in_memory_router(enabled_config(), true, None);

    let (status, _, body) = post_query(
        &app,
        "127.0.0.1",
        json!({ "query": "Sci-fi tonight" }).to_string(),
    )
    .await;

    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["code"], "AI_UNAVAILABLE");
    assert_eq!(body["context"]["reason"], "/movies");
}

#[tokio::test]
async fn provider_timeout_quota_upstream_and_invalid_json_return_503_ai_unavailable() {
    for err in [
        AiProviderError::Timeout,
        AiProviderError::QuotaOrRateLimited,
        AiProviderError::UpstreamStatus(502),
        AiProviderError::Transport,
        AiProviderError::InvalidResponse,
    ] {
        let provider = Arc::new(RecordingProvider::err(err));
        let app = build_in_memory_router(enabled_config(), true, Some(provider));

        let (status, _, body) = post_query(
            &app,
            "127.0.0.1",
            json!({ "query": "Phim hành động" }).to_string(),
        )
        .await;

        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "error={err:?}");
        assert_eq!(body["code"], "AI_UNAVAILABLE");
        assert_eq!(body["context"]["reason"], "/movies");
    }
}

#[tokio::test]
async fn rejects_empty_overlong_malformed_and_mutating_prompts_without_calling_provider() {
    let provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "unused".to_owned(),
        recommendations: vec![],
    }));
    let app = build_in_memory_router(enabled_config(), true, Some(provider.clone()));

    // Malformed JSON -> 400 MALFORMED_REQUEST
    let (status, _, body) = post_query(&app, "127.0.0.1", "{not json".to_owned()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["code"], "MALFORMED_REQUEST");

    // Empty / whitespace query -> 422 VALIDATION_ERROR
    let (status, _, body) =
        post_query(&app, "127.0.0.1", json!({ "query": "   " }).to_string()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "VALIDATION_ERROR");

    // Overlong query (> 1000 chars) -> 422 LIMIT_EXCEEDED
    let long_query = "a".repeat(1_001);
    let (status, _, body) = post_query(
        &app,
        "127.0.0.1",
        json!({ "query": long_query }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "LIMIT_EXCEEDED");

    // Transactional / mutating prompts (EN + VI) -> 422 ASSISTANT_QUERY_UNSUPPORTED
    for unsafe_prompt in [
        "Hold seat A1 for shw_demo_01 right now",
        "Book 2 tickets for Interstellar Dawn",
        "Pay my booking via VNPAY",
        "Giữ ghế A1 và đặt vé cho tôi tối nay",
        "Thanh toán vé và hủy vé cũ giúp tôi",
        "Refund my ticket bkg_123",
    ] {
        let (status, _, body) = post_query(
            &app,
            "127.0.0.1",
            json!({ "query": unsafe_prompt }).to_string(),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "prompt={unsafe_prompt}"
        );
        assert_eq!(
            body["code"], "ASSISTANT_QUERY_UNSUPPORTED",
            "prompt={unsafe_prompt}"
        );
        assert_eq!(body["context"]["reason"], "/movies");
    }

    assert_eq!(
        provider.call_count(),
        0,
        "provider must never be invoked for invalid or mutating prompts"
    );
}

#[tokio::test]
async fn scrubs_pii_before_sending_query_to_provider() {
    let provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "Gợi ý phim khoa học viễn tưởng.".to_owned(),
        recommendations: vec![ProviderRecommendation {
            movie_id: "mov_demo_01".to_owned(),
            showtime_id: Some("shw_demo_01".to_owned()),
            reason: "Phim Sci-Fi IMAX đang chiếu.".to_owned(),
        }],
    }));
    let app = build_in_memory_router(enabled_config(), true, Some(provider.clone()));

    let query = "Tôi là an.nguyen@example.com, sđt +84 912-345-678, thẻ 4111-2222-3333-4444, Bearer sess_secret_xyz, token gsk_secret1234567890. Gợi ý phim Sci-Fi tối nay!";
    let (status, _, body) =
        post_query(&app, "127.0.0.1", json!({ "query": query }).to_string()).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["recommendations"].as_array().unwrap().len(), 1);

    let captured = provider.last_request().expect("provider should be called");
    assert!(!captured.sanitized_query.contains("an.nguyen@example.com"));
    assert!(!captured.sanitized_query.contains("912-345-678"));
    assert!(!captured.sanitized_query.contains("4111-2222-3333-4444"));
    assert!(!captured.sanitized_query.contains("sess_secret_xyz"));
    assert!(!captured.sanitized_query.contains("gsk_secret1234567890"));
    assert!(captured.sanitized_query.contains("[REDACTED_EMAIL]"));
    assert!(captured.sanitized_query.contains("[REDACTED_NUMBER]"));
    assert!(captured.sanitized_query.contains("[REDACTED_TOKEN]"));
    assert!(captured.sanitized_query.contains("Sci-Fi"));
}

#[tokio::test]
async fn grounds_recommendations_and_drops_hallucinated_or_mismatched_ids() {
    // Case 1: Mixed valid + hallucinated + mismatched showtime + duplicate
    let provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "Gợi ý tối nay cho bạn.".to_owned(),
        recommendations: vec![
            ProviderRecommendation {
                movie_id: "mov_hallucinated".to_owned(),
                showtime_id: Some("shw_hallucinated".to_owned()),
                reason: "Fake movie -> dropped".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_demo_01".to_owned(),
                showtime_id: Some("shw_demo_02".to_owned()), // belongs to mov_demo_02 -> dropped
                reason: "Mismatched showtime -> dropped".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_demo_01".to_owned(),
                showtime_id: Some("shw_demo_01".to_owned()),
                reason: "Valid Sci-Fi IMAX".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_demo_01".to_owned(),
                showtime_id: Some("shw_demo_01".to_owned()),
                reason: "Duplicate pair -> dropped".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_demo_02".to_owned(),
                showtime_id: None,
                reason: "Valid coming soon movie without showtime".to_owned(),
            },
        ],
    }));
    let app = build_in_memory_router(enabled_config(), true, Some(provider));

    let (status, _, body) = post_query(
        &app,
        "127.0.0.1",
        json!({ "query": "Phim gì hay?" }).to_string(),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["fallbackPath"], "/movies");
    let recs = body["recommendations"].as_array().unwrap();
    assert_eq!(recs.len(), 2);
    assert_eq!(recs[0]["movieId"], "mov_demo_01");
    assert_eq!(recs[0]["showtimeId"], "shw_demo_01");
    assert_eq!(recs[1]["movieId"], "mov_demo_02");
    assert!(recs[1]["showtimeId"].is_null());

    // Case 2: 100% hallucinated recommendations -> empty recommendations + safe fallback
    let all_fake_provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "Fake answer".to_owned(),
        recommendations: vec![ProviderRecommendation {
            movie_id: "mov_fake_999".to_owned(),
            showtime_id: Some("shw_fake_999".to_owned()),
            reason: "Totally invented".to_owned(),
        }],
    }));
    let app_fake = build_in_memory_router(enabled_config(), true, Some(all_fake_provider));
    let (status, _, body) = post_query(
        &app_fake,
        "127.0.0.1",
        json!({ "query": "Phim hoạt hình Nhật" }).to_string(),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["recommendations"].as_array().unwrap().len(), 0);
    assert_eq!(body["fallbackPath"], "/movies");
    assert_ne!(body["message"], "Fake answer");
}

#[tokio::test]
async fn enforces_per_ip_rate_limit_and_daily_cost_cap() {
    let provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "OK".to_owned(),
        recommendations: vec![],
    }));

    // 1. Per-IP rate limit: 2 req/min
    let rate_config = AssistantConfig {
        rate_limit_per_minute: 2,
        daily_max_requests: 50,
        ..enabled_config()
    };
    let app = build_in_memory_router(rate_config, true, Some(provider.clone()));

    for _ in 0..2 {
        let (status, _, _) =
            post_query(&app, "10.0.0.1", json!({ "query": "Phim hài" }).to_string()).await;
        assert_eq!(status, StatusCode::OK);
    }

    let (status, headers, body) =
        post_query(&app, "10.0.0.1", json!({ "query": "Phim hài" }).to_string()).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["code"], "RATE_LIMITED");
    assert_eq!(body["context"]["reason"], "/movies");
    assert!(body["context"]["retryAfterSeconds"].as_u64().unwrap() >= 1);
    assert!(headers.get("retry-after").is_some());

    // Different IP still allowed
    let (status, _, _) =
        post_query(&app, "10.0.0.2", json!({ "query": "Phim hài" }).to_string()).await;
    assert_eq!(status, StatusCode::OK);

    // 2. Daily global cost cap: 2 requests total across all IPs
    let budget_config = AssistantConfig {
        rate_limit_per_minute: 10,
        daily_max_requests: 2,
        ..enabled_config()
    };
    let budget_app = build_in_memory_router(budget_config, true, Some(provider));
    for ip in ["10.0.1.1", "10.0.1.2"] {
        let (status, _, _) = post_query(
            &budget_app,
            ip,
            json!({ "query": "Phim tối nay" }).to_string(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _, body) = post_query(
        &budget_app,
        "10.0.1.3",
        json!({ "query": "Phim tối nay" }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["code"], "AI_UNAVAILABLE");
    assert_eq!(body["context"]["reason"], "/movies");
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn capabilities_defaults_ai_disabled_and_catalogue_stays_unaffected(pool: PgPool) {
    let app = bootstrap::router::router(pool, Duration::hours(8));

    // Capabilities reports aiEnabled = false by default
    let cap_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/capabilities")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cap_res.status(), StatusCode::OK);
    let cap_json: Value = common::read_json(cap_res).await;
    assert_eq!(cap_json["aiEnabled"], false);

    // Assistant query returns 503 FEATURE_DISABLED with /movies fallback
    let (status, _, err_json) = post_query(
        &app,
        "127.0.0.1",
        json!({ "query": "Phim gì hay?" }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(err_json["code"], "FEATURE_DISABLED");
    assert_eq!(err_json["context"]["reason"], "/movies");

    // Standard catalogue endpoints remain completely unaffected (200 OK)
    let movies_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/movies")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(movies_res.status(), StatusCode::OK);

    let showtimes_res = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/showtimes")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(showtimes_res.status(), StatusCode::OK);
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn pg_catalogue_excludes_inactive_and_past_entries_and_recommendations_open_catalogue_pages(
    pool: PgPool,
) {
    // Enable ai_enabled in DB and insert non-public/past rows to prove read-only public filtering.
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'ai_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query(
        "INSERT INTO movies (public_id, title, duration_min, age_rating, status, supported_formats)
         VALUES ('mov_hidden_01', 'Hidden Inactive Film', 110, 'T13', 'INACTIVE', ARRAY['2D'])",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Cancelled future showtime, draft future showtime, and past active showtime for mov_demo_01
    sqlx::query(
        "INSERT INTO showtimes (public_id, movie_id, room_id, start_time, end_time, status,
                                pricing_category, cleaning_minutes, occupied_until,
                                layout_version, capacity_snapshot, inventory_version, stream_epoch,
                                cancellation_status, cancelled_at, cancellation_reason)
         SELECT 'shw_cancelled_01', m.id, r.id, '2026-11-22T12:00:00Z', '2026-11-22T14:00:00Z',
                'CANCELLED', 'WEEKDAY', 15, '2026-11-22T14:15:00Z', 1, 2, 1, gen_random_uuid(),
                'COMPLETED', '2026-11-20T09:00:00Z', 'Operational cancellation'
         FROM movies m CROSS JOIN rooms r
         WHERE m.public_id = 'mov_demo_01' AND r.public_id = 'rom_demo_01'",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO showtimes (public_id, movie_id, room_id, start_time, end_time, status,
                                pricing_category, cleaning_minutes, occupied_until,
                                layout_version, capacity_snapshot, inventory_version, stream_epoch)
         SELECT 'shw_draft_01', m.id, r.id, '2026-11-23T12:00:00Z', '2026-11-23T14:00:00Z',
                'DRAFT', 'WEEKDAY', 15, '2026-11-23T14:15:00Z', 1, 2, 1, gen_random_uuid()
         FROM movies m CROSS JOIN rooms r
         WHERE m.public_id = 'mov_demo_01' AND r.public_id = 'rom_demo_01'",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO showtimes (public_id, movie_id, room_id, start_time, end_time, status,
                                pricing_category, cleaning_minutes, occupied_until,
                                layout_version, capacity_snapshot, inventory_version, stream_epoch)
         SELECT 'shw_past_01', m.id, r.id, '2026-11-19T12:00:00Z', '2026-11-19T14:00:00Z',
                'ACTIVE', 'WEEKDAY', 15, '2026-11-19T14:15:00Z', 1, 2, 1, gen_random_uuid()
         FROM movies m CROSS JOIN rooms r
         WHERE m.public_id = 'mov_demo_01' AND r.public_id = 'rom_demo_01'",
    )
    .execute(&pool)
    .await
    .unwrap();

    let provider = Arc::new(RecordingProvider::ok(ProviderAnswer {
        message: "Gợi ý Example Film cho bạn.".to_owned(),
        recommendations: vec![
            ProviderRecommendation {
                movie_id: "mov_demo_01".to_owned(),
                showtime_id: Some("shw_demo_01".to_owned()),
                reason: "Phim đang chiếu có suất vào ngày mai.".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_hidden_01".to_owned(),
                showtime_id: None,
                reason: "Inactive movie must be dropped".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_demo_01".to_owned(),
                showtime_id: Some("shw_cancelled_01".to_owned()),
                reason: "Cancelled showtime must not pass".to_owned(),
            },
            ProviderRecommendation {
                movie_id: "mov_demo_01".to_owned(),
                showtime_id: Some("shw_draft_01".to_owned()),
                reason: "Draft showtime must not pass".to_owned(),
            },
        ],
    }));

    let config = AssistantConfig {
        enabled_override: None, // read from DB system_settings.ai_enabled
        api_key: Some("gsk_test".to_owned()),
        ..AssistantConfig::default()
    };
    let assistant_service = Arc::new(AssistantService::new(
        config,
        Arc::new(PgAssistantCatalogueSource::new(pool.clone())),
        Some(provider.clone()),
    ));
    let state = AppState::new(pool.clone())
        .with_clock(Arc::new(FixedClock::new(fixed_now())))
        .with_assistant(assistant_service);
    let assistant_app = http::router(state);

    let (status, _, body) = post_query(
        &assistant_app,
        "127.0.0.1",
        json!({ "query": "Gợi ý phim đang chiếu" }).to_string(),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let recs = body["recommendations"].as_array().unwrap();
    assert_eq!(recs.len(), 1);
    assert_eq!(recs[0]["movieId"], "mov_demo_01");
    assert_eq!(recs[0]["showtimeId"], "shw_demo_01");
    assert_eq!(body["fallbackPath"], "/movies");

    // Verify hidden/cancelled/draft/past entities were NEVER sent to the AI provider
    let captured = provider.last_request().expect("provider called once");
    assert!(
        captured
            .catalogue
            .movies
            .iter()
            .all(|m| m.id != "mov_hidden_01")
    );
    assert!(captured.catalogue.showtimes.iter().all(|s| {
        s.id != "shw_cancelled_01" && s.id != "shw_draft_01" && s.id != "shw_past_01"
    }));
    assert!(
        captured
            .catalogue
            .movies
            .iter()
            .any(|m| m.id == "mov_demo_01")
    );
    assert!(
        captured
            .catalogue
            .showtimes
            .iter()
            .any(|s| s.id == "shw_demo_01")
    );

    // SC-U17-B03: Recommended movieId and showtimeId open standard catalogue/seat-map endpoints
    let full_app = bootstrap::router::router(pool.clone(), Duration::hours(8));
    let movie_res = full_app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/movies/mov_demo_01")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(movie_res.status(), StatusCode::OK);

    let seats_res = full_app
        .oneshot(
            Request::builder()
                .uri("/api/v1/showtimes/shw_demo_01/seats")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(seats_res.status(), StatusCode::OK);

    // Read-only guarantee: zero holds or bookings created
    let holds_count: i64 = sqlx::query_scalar("SELECT count(*) FROM seat_holds")
        .fetch_one(&pool)
        .await
        .unwrap();
    let bookings_count: i64 = sqlx::query_scalar("SELECT count(*) FROM bookings")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(holds_count, 0);
    assert_eq!(bookings_count, 0);
}
