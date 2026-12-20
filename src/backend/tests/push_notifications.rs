mod common;

use std::sync::{Arc, Mutex};

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use chrono::{DateTime, Duration, TimeZone, Utc};
use medi_cine_backend::{
    bootstrap,
    clock::FixedClock,
    domain::{
        notifications::{
            CreateNotificationCommand, NotificationDto, NotificationType, RelatedResourceType,
        },
        push::{
            DEFAULT_PUSH_ALLOWED_HOSTS, MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER, PushConfig,
            PushPayload, PushSubscriptionDto,
        },
        tickets::TicketStatus,
    },
    http::{
        self,
        auth::{AuthenticatedActor, BoxFuture, Role, StaticAuthVerifier},
        error::ErrorBody,
        v1::{
            notifications::{
                InMemoryNotificationRecord, InMemoryNotificationStore, NotificationStore,
                PgNotificationStore,
            },
            push::{InMemoryPushSubscriptionStore, PgPushSubscriptionStore},
        },
    },
    infrastructure::messaging::push::{PushDeliveryOutcome, PushTransport},
    jobs::{cancellation, push_dispatch},
    state::AppState,
};
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use tower::ServiceExt;
use uuid::Uuid;

const USER_B_TOKEN: &str = "test-customer-b-token";

fn default_hosts() -> Vec<String> {
    DEFAULT_PUSH_ALLOWED_HOSTS
        .iter()
        .map(|s| (*s).to_owned())
        .collect()
}

fn valid_push_body(device_id: &str, endpoint: &str) -> Value {
    json!({
        "deviceId": device_id,
        "endpoint": endpoint,
        "p256dh": "A".repeat(87),
        "auth": "B".repeat(22),
    })
}

fn build_in_memory_app(
    push_store: Arc<InMemoryPushSubscriptionStore>,
    notif_store: Arc<InMemoryNotificationStore>,
    clock: Arc<FixedClock>,
) -> axum::Router {
    let verifier = StaticAuthVerifier::new()
        .with_token(
            common::CUSTOMER_TOKEN,
            AuthenticatedActor {
                user_id: 1,
                public_id: Uuid::from_u128(1),
                role: Role::Customer,
                session_id: 101,
            },
        )
        .with_token(
            USER_B_TOKEN,
            AuthenticatedActor {
                user_id: 99,
                public_id: Uuid::from_u128(99),
                role: Role::Customer,
                session_id: 199,
            },
        )
        .with_token(
            common::STAFF_TOKEN,
            AuthenticatedActor {
                user_id: 2,
                public_id: Uuid::from_u128(2),
                role: Role::Staff,
                session_id: 102,
            },
        )
        .with_token(
            common::ADMIN_TOKEN,
            AuthenticatedActor {
                user_id: 3,
                public_id: Uuid::from_u128(3),
                role: Role::Admin,
                session_id: 103,
            },
        );

    let state = AppState::with_auth(common::dummy_pool(), Arc::new(verifier))
        .with_clock(clock)
        .with_push(push_store)
        .with_notifications(notif_store);

    http::router(state)
}

#[derive(Clone, Default)]
struct RecordingTransport {
    sent: Arc<Mutex<Vec<(String, PushPayload)>>>,
    outcomes: Arc<Mutex<std::collections::HashMap<String, Vec<PushDeliveryOutcome>>>>,
    default_outcome: Option<PushDeliveryOutcome>,
}

impl RecordingTransport {
    fn always_submitted() -> Self {
        Self {
            sent: Arc::new(Mutex::new(Vec::new())),
            outcomes: Arc::new(Mutex::new(std::collections::HashMap::new())),
            default_outcome: Some(PushDeliveryOutcome::Submitted { status_code: 201 }),
        }
    }

    fn with_endpoint_outcomes(
        endpoint: impl Into<String>,
        sequence: Vec<PushDeliveryOutcome>,
    ) -> Self {
        let mut map = std::collections::HashMap::new();
        map.insert(endpoint.into(), sequence);
        Self {
            sent: Arc::new(Mutex::new(Vec::new())),
            outcomes: Arc::new(Mutex::new(map)),
            default_outcome: Some(PushDeliveryOutcome::Submitted { status_code: 201 }),
        }
    }

    fn push_endpoint_outcome(&self, endpoint: impl Into<String>, outcome: PushDeliveryOutcome) {
        self.outcomes
            .lock()
            .unwrap()
            .entry(endpoint.into())
            .or_default()
            .push(outcome);
    }

    fn calls(&self) -> Vec<(String, PushPayload)> {
        self.sent.lock().unwrap().clone()
    }
}

impl PushTransport for RecordingTransport {
    fn send<'a>(
        &'a self,
        endpoint: &'a str,
        _p256dh: &'a str,
        _auth: &'a str,
        payload: &'a PushPayload,
    ) -> BoxFuture<'a, PushDeliveryOutcome> {
        Box::pin(async move {
            self.sent
                .lock()
                .unwrap()
                .push((endpoint.to_owned(), payload.clone()));
            let mut map = self.outcomes.lock().unwrap();
            if let Some(queue) = map.get_mut(endpoint)
                && !queue.is_empty()
            {
                return queue.remove(0);
            }
            self.default_outcome
                .clone()
                .unwrap_or(PushDeliveryOutcome::Submitted { status_code: 201 })
        })
    }
}

#[tokio::test]
async fn push_auth_malformed_ssrf_and_feature_flag_guards() {
    let t0 = Utc.with_ymd_and_hms(2026, 12, 3, 10, 0, 0).unwrap();
    let clock = Arc::new(FixedClock::new(t0));
    let push_store = Arc::new(InMemoryPushSubscriptionStore::new(
        true,
        true,
        default_hosts(),
    ));
    let notif = InMemoryNotificationRecord {
        internal_id: 1,
        owner_user_id: 1,
        related_internal_id: 10,
        dto: NotificationDto {
            id: "ntf_demo_01".to_owned(),
            notification_type: NotificationType::BookingConfirmed,
            title: "Booking Confirmed".to_owned(),
            summary: "Booking is confirmed.".to_owned(),
            created_at: t0,
            read_at: None,
            related_type: RelatedResourceType::Booking,
            related_id: "bkg_demo_01".to_owned(),
            current_booking_status: Some("SUCCESS".to_owned()),
            current_ticket_status: None,
            current_showtime_status: None,
            details: "Details".to_owned(),
        },
    };
    let notif_store = Arc::new(InMemoryNotificationStore::new(vec![notif]));
    let app = build_in_memory_app(push_store.clone(), notif_store, clock);

    // 401 AUTH_REQUIRED
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header("Idempotency-Key", "push_sub_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body("dev_01", "https://fcm.googleapis.com/send/1").to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);
    let err: ErrorBody = common::read_json(unauth).await;
    assert_eq!(err.code, "AUTH_REQUIRED");

    // 403 ROLE_FORBIDDEN for STAFF and ADMIN
    for token in [common::STAFF_TOKEN, common::ADMIN_TOKEN] {
        let forbidden = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/push-subscriptions")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header("Idempotency-Key", "push_sub_key_0001")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        valid_push_body("dev_01", "https://fcm.googleapis.com/send/1").to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
        let err: ErrorBody = common::read_json(forbidden).await;
        assert_eq!(err.code, "ROLE_FORBIDDEN");
    }

    // 400 MALFORMED_REQUEST (missing Idempotency-Key)
    let missing_key = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body("dev_01", "https://fcm.googleapis.com/send/1").to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_key.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        common::read_json::<ErrorBody>(missing_key).await.code,
        "MALFORMED_REQUEST"
    );

    // 400 MALFORMED_REQUEST (invalid JSON syntax)
    let bad_json = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "push_sub_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{bad"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_json.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        common::read_json::<ErrorBody>(bad_json).await.code,
        "MALFORMED_REQUEST"
    );

    // 422 VALIDATION_ERROR (unknown field)
    let unknown_field = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "push_sub_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "deviceId": "dev_01",
                        "endpoint": "https://fcm.googleapis.com/send/1",
                        "p256dh": "A".repeat(87),
                        "auth": "B".repeat(22),
                        "extra": "nope"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unknown_field.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::read_json::<ErrorBody>(unknown_field).await.code,
        "VALIDATION_ERROR"
    );

    // 422 VALIDATION_ERROR (SSRF / non-allowlisted endpoints)
    for bad_endpoint in [
        "http://fcm.googleapis.com/send/1",
        "https://127.0.0.1/send/1",
        "https://169.254.169.254/latest",
        "https://localhost/send/1",
        "https://push.internal/send/1",
        "https://evil.example.com/send/1",
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/push-subscriptions")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", common::CUSTOMER_TOKEN),
                    )
                    .header("Idempotency-Key", "push_sub_key_0002")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        valid_push_body("dev_01", bad_endpoint).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let err: ErrorBody = common::read_json(resp).await;
        assert_eq!(err.code, "VALIDATION_ERROR");
        assert!(err.details.iter().any(|d| d.field == "endpoint"));
    }

    // Create one subscription while enabled, then disable push_enabled
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "push_sub_key_0003")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body("dev_01", "https://fcm.googleapis.com/send/1").to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let sub: PushSubscriptionDto = common::read_json(created).await;

    // push_enabled = false -> POST returns 503 FEATURE_DISABLED
    push_store.set_push_enabled(false);
    let disabled_post = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "push_sub_key_0004")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body("dev_02", "https://fcm.googleapis.com/send/2").to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disabled_post.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        common::read_json::<ErrorBody>(disabled_post).await.code,
        "FEATURE_DISABLED"
    );

    // Unsubscribe MUST still return 204 when push_enabled = false
    let disabled_delete = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub.id))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "push_del_key_0001")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disabled_delete.status(), StatusCode::NO_CONTENT);

    // In-app notifications remain accessible and unread when push is disabled
    let in_app = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me/notifications")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(in_app.status(), StatusCode::OK);
    let page: Value = common::read_json(in_app).await;
    assert_eq!(page["items"][0]["id"], "ntf_demo_01");
    assert!(page["items"][0]["readAt"].is_null());

    // push_enabled = true, config missing -> 503 PUSH_CONFIGURATION_UNAVAILABLE
    push_store.set_push_enabled(true);
    push_store.set_configured(false);
    let unconfigured_post = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "push_sub_key_0005")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body("dev_02", "https://fcm.googleapis.com/send/2").to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unconfigured_post.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        common::read_json::<ErrorBody>(unconfigured_post).await.code,
        "PUSH_CONFIGURATION_UNAVAILABLE"
    );
}

#[tokio::test]
async fn push_subscription_lifecycle_ownership_idempotency_and_limit() {
    let t0 = Utc.with_ymd_and_hms(2026, 12, 3, 10, 0, 0).unwrap();
    let clock = Arc::new(FixedClock::new(t0));
    let push_store = Arc::new(InMemoryPushSubscriptionStore::new(
        true,
        true,
        default_hosts(),
    ));
    let notif = InMemoryNotificationRecord {
        internal_id: 1,
        owner_user_id: 1,
        related_internal_id: 10,
        dto: NotificationDto {
            id: "ntf_demo_01".to_owned(),
            notification_type: NotificationType::ETicket,
            title: "Ticket".to_owned(),
            summary: "Ready".to_owned(),
            created_at: t0,
            read_at: None,
            related_type: RelatedResourceType::Ticket,
            related_id: "tkt_demo_01".to_owned(),
            current_booking_status: Some("SUCCESS".to_owned()),
            current_ticket_status: Some(TicketStatus::Unused),
            current_showtime_status: Some("ACTIVE".to_owned()),
            details: "Details".to_owned(),
        },
    };
    let notif_store = Arc::new(InMemoryNotificationStore::new(vec![notif]));
    let app = build_in_memory_app(push_store, notif_store.clone(), clock.clone());

    let ep_a = "https://fcm.googleapis.com/fcm/send/device-a";

    // 1. Create -> 201 Created, strictly 4 fields, no secrets leaked
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_create_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_a_01", ep_a).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let raw_created: Value = common::read_json(created).await;
    let obj = raw_created.as_object().unwrap();
    assert_eq!(obj.len(), 4);
    assert!(obj.get("endpoint").is_none());
    assert!(obj.get("p256dh").is_none());
    assert!(obj.get("auth").is_none());
    let sub_a: PushSubscriptionDto = serde_json::from_value(raw_created).unwrap();
    assert_eq!(sub_a.device_id, "dev_a_01");
    assert!(sub_a.active);

    // 2. Idempotency replay -> 200 OK + idempotency-replayed: true
    let replayed = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_create_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_a_01", ep_a).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replayed.status(), StatusCode::OK);
    assert_eq!(
        replayed
            .headers()
            .get("idempotency-replayed")
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );
    assert_eq!(
        common::read_json::<PushSubscriptionDto>(replayed).await,
        sub_a
    );

    // 3. Idempotency key reuse with different payload -> 409 IDEMPOTENCY_KEY_REUSED
    let mismatch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_create_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body("dev_a_02", "https://fcm.googleapis.com/fcm/send/other")
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mismatch.status(), StatusCode::CONFLICT);
    assert_eq!(
        common::read_json::<ErrorBody>(mismatch).await.code,
        "IDEMPOTENCY_KEY_REUSED"
    );

    // 4. Same owner, same deviceId, same endpoint (rotated keys) -> 200 OK reusing id & createdAt
    clock.set(t0 + Duration::minutes(5));
    let mut rotated = valid_push_body("dev_a_01", ep_a);
    rotated["p256dh"] = json!("C".repeat(87));
    let upserted = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_upsert_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(rotated.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(upserted.status(), StatusCode::OK);
    assert!(upserted.headers().get("idempotency-replayed").is_none());
    assert_eq!(
        common::read_json::<PushSubscriptionDto>(upserted).await,
        sub_a
    );

    // 5. Same owner, same deviceId, different endpoint -> 409 DEVICE_SUBSCRIPTION_CONFLICT
    let diff_ep = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_conflict_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body(
                        "dev_a_01",
                        "https://fcm.googleapis.com/fcm/send/device-a-v2",
                    )
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(diff_ep.status(), StatusCode::CONFLICT);
    assert_eq!(
        common::read_json::<ErrorBody>(diff_ep).await.code,
        "DEVICE_SUBSCRIPTION_CONFLICT"
    );

    // 6. Cross-owner endpoint conflict -> 409 PUSH_ENDPOINT_OWNED_BY_OTHER
    let cross_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {USER_B_TOKEN}"))
                .header("Idempotency-Key", "life_cross_key_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_b_01", ep_a).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_create.status(), StatusCode::CONFLICT);
    assert_eq!(
        common::read_json::<ErrorBody>(cross_create).await.code,
        "PUSH_ENDPOINT_OWNED_BY_OTHER"
    );

    // 7. Cross-owner DELETE concealed as 404 RESOURCE_NOT_FOUND
    let cross_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub_a.id))
                .header(header::AUTHORIZATION, format!("Bearer {USER_B_TOKEN}"))
                .header("Idempotency-Key", "life_cross_del_0001")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_del.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        common::read_json::<ErrorBody>(cross_del).await.code,
        "RESOURCE_NOT_FOUND"
    );

    // 8. Owner DELETE -> 204, repeat DELETE (new key) -> 204, replay -> 204 + header
    let del1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub_a.id))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_del_key_0001")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del1.status(), StatusCode::NO_CONTENT);

    let del_replay = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub_a.id))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_del_key_0001")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_replay.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        del_replay
            .headers()
            .get("idempotency-replayed")
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );

    let del2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub_a.id))
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "life_del_key_0002")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del2.status(), StatusCode::NO_CONTENT);

    // 9. User B can now claim the released endpoint -> 201 Created
    let user_b_sub = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {USER_B_TOKEN}"))
                .header("Idempotency-Key", "life_userb_claim_01")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_b_01", ep_a).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(user_b_sub.status(), StatusCode::CREATED);

    // 10. Per-user active subscription limit (10 allowed, 11th -> 422 LIMIT_EXCEEDED)
    for i in 0..MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/push-subscriptions")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", common::CUSTOMER_TOKEN),
                    )
                    .header("Idempotency-Key", format!("quota_sub_key_{i:04}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        valid_push_body(
                            &format!("dev_quota_{i:02}"),
                            &format!("https://fcm.googleapis.com/fcm/send/quota-{i}"),
                        )
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
    }

    let overflow = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .header("Idempotency-Key", "quota_sub_key_0099")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    valid_push_body(
                        "dev_quota_99",
                        "https://fcm.googleapis.com/fcm/send/quota-99",
                    )
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(overflow.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::read_json::<ErrorBody>(overflow).await.code,
        "LIMIT_EXCEEDED"
    );

    // Notifications remain unread throughout push subscription operations
    let check_notif = notif_store
        .get_notification(1, "ntf_demo_01")
        .await
        .unwrap()
        .unwrap();
    assert!(check_notif.read_at.is_none());
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn pg_capabilities_reflects_push_enabled_flag(pool: PgPool) {
    let app = bootstrap::router::router(pool.clone(), Duration::hours(8));

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/capabilities")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = common::read_json(resp).await;
    assert_eq!(body["pushEnabled"], false);

    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let resp2 = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/capabilities")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let body2: Value = common::read_json(resp2).await;
    assert_eq!(body2["pushEnabled"], true);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_push_subscription_ownership_idempotency_and_disabled_unsubscribe(pool: PgPool) {
    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let u2_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_02'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let u1_token = common::insert_test_session(&pool, u1_id).await;
    let u2_token = common::insert_test_session(&pool, u2_id).await;

    // 1. Default push_enabled = false -> 503 FEATURE_DISABLED
    let unconfigured_state = AppState::new(pool.clone()).with_push(Arc::new(
        PgPushSubscriptionStore::new(pool.clone(), PushConfig::for_testing(default_hosts())),
    ));
    let app = http::router(unconfigured_state);

    let ep = "https://fcm.googleapis.com/fcm/send/pg-sub-1";
    let disabled_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {u1_token}"))
                .header("Idempotency-Key", "pg_sub_disabled_01")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_pg_01", ep).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disabled_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        common::read_json::<ErrorBody>(disabled_resp).await.code,
        "FEATURE_DISABLED"
    );

    // 2. push_enabled = true but config missing -> 503 PUSH_CONFIGURATION_UNAVAILABLE
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();
    let no_vapid_app = http::router(AppState::new(pool.clone()).with_push(Arc::new(
        PgPushSubscriptionStore::new(
            pool.clone(),
            PushConfig {
                vapid_public_key: None,
                vapid_private_key: None,
                vapid_subject: None,
                allowed_hosts: default_hosts(),
            },
        ),
    )));
    let no_vapid_resp = no_vapid_app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {u1_token}"))
                .header("Idempotency-Key", "pg_sub_novapid_01")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_pg_01", ep).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_vapid_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        common::read_json::<ErrorBody>(no_vapid_resp).await.code,
        "PUSH_CONFIGURATION_UNAVAILABLE"
    );

    // 3. Enabled & configured -> 201 Created, replay 200, cross-owner 409, foreign DELETE 404
    let create1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {u1_token}"))
                .header("Idempotency-Key", "pg_sub_create_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_pg_01", ep).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create1.status(), StatusCode::CREATED);
    let sub1: PushSubscriptionDto = common::read_json(create1).await;

    let replay1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {u1_token}"))
                .header("Idempotency-Key", "pg_sub_create_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_pg_01", ep).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay1.status(), StatusCode::OK);
    assert_eq!(
        replay1
            .headers()
            .get("idempotency-replayed")
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );

    let cross_own = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {u2_token}"))
                .header("Idempotency-Key", "pg_sub_cross_0001")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_pg_u2", ep).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_own.status(), StatusCode::CONFLICT);
    assert_eq!(
        common::read_json::<ErrorBody>(cross_own).await.code,
        "PUSH_ENDPOINT_OWNED_BY_OTHER"
    );

    let foreign_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub1.id))
                .header(header::AUTHORIZATION, format!("Bearer {u2_token}"))
                .header("Idempotency-Key", "pg_del_foreign_01")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(foreign_del.status(), StatusCode::NOT_FOUND);

    // 4. Disable push_enabled, then owner unsubscribes -> 204 No Content
    sqlx::query("UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let owner_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/push-subscriptions/{}", sub1.id))
                .header(header::AUTHORIZATION, format!("Bearer {u1_token}"))
                .header("Idempotency-Key", "pg_del_owner_0001")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(owner_del.status(), StatusCode::NO_CONTENT);

    // 5. Re-enable push_enabled, User 2 can now subscribe to the released endpoint
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let transfer = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {u2_token}"))
                .header("Idempotency-Key", "pg_sub_transfer_01")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(valid_push_body("dev_pg_u2", ep).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(transfer.status(), StatusCode::CREATED);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_push_dispatch_disabled_does_not_send_and_keeps_in_app_unread(pool: PgPool) {
    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let booking_id: i64 = seed_paid_booking_and_ticket(&pool, u1_id).await.0;

    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
         VALUES ($1, 'dev_disabled_1', 'https://fcm.googleapis.com/fcm/send/dis-1', $2, $3, TRUE)",
    )
    .bind(u1_id)
    .bind("A".repeat(87))
    .bind("B".repeat(22))
    .execute(&pool)
    .await
    .unwrap();

    let now = Utc::now();
    let store = PgNotificationStore::new(pool.clone());
    let res = store
        .create_notification_dedup(
            &CreateNotificationCommand {
                user_id: u1_id,
                notification_type: NotificationType::BookingConfirmed,
                title: "Booking Confirmed".to_owned(),
                summary: "Your seats are reserved.".to_owned(),
                details: "Full details here.".to_owned(),
                related_type: RelatedResourceType::Booking,
                related_internal_id: booking_id,
                related_public_id: Uuid::new_v4().to_string(),
            },
            now,
        )
        .await;
    assert!(res.delivered);
    let notif_id = res.notification_id.unwrap();

    let transport = RecordingTransport::always_submitted();
    assert!(
        push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
            .await
            .unwrap()
    );
    assert!(
        !push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
            .await
            .unwrap()
    );
    assert!(transport.calls().is_empty());

    let dispatch_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM push_dispatches")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(dispatch_count, 0);

    let in_app = store
        .get_notification(u1_id, &notif_id)
        .await
        .unwrap()
        .unwrap();
    assert!(in_app.read_at.is_none());
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_push_dispatch_submits_minimal_payload_and_preserves_unread(pool: PgPool) {
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let (_, ticket_id, ticket_public_id) = seed_paid_booking_and_ticket(&pool, u1_id).await;

    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
         VALUES ($1, 'dev_min_1', 'https://fcm.googleapis.com/fcm/send/min-1', $2, $3, TRUE)",
    )
    .bind(u1_id)
    .bind("A".repeat(87))
    .bind("B".repeat(22))
    .execute(&pool)
    .await
    .unwrap();

    let now = Utc::now();
    let store = PgNotificationStore::new(pool.clone());
    let title = format!("Vé điện tử đã sẵn sàng: {}", "ấ".repeat(160));
    let summary = format!("Ghế A1, {}", "ễ".repeat(500));
    let res = store
        .create_notification_dedup(
            &CreateNotificationCommand {
                user_id: u1_id,
                notification_type: NotificationType::ETicket,
                title: title.clone(),
                summary: summary.clone(),
                details: "QR_SECRET_NEVER_IN_PUSH".to_owned(),
                related_type: RelatedResourceType::Ticket,
                related_internal_id: ticket_id,
                related_public_id: ticket_public_id.to_string(),
            },
            now,
        )
        .await;
    assert!(res.delivered);
    let notif_id = res.notification_id.unwrap();

    let transport = RecordingTransport::always_submitted();
    assert!(
        push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
            .await
            .unwrap()
    );
    assert!(
        push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
            .await
            .unwrap()
    );
    assert!(
        !push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
            .await
            .unwrap()
    );

    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    let payload_bytes = serde_json::to_vec(&calls[0].1).unwrap();
    let payload_text = std::str::from_utf8(&payload_bytes).unwrap();
    let payload_json: serde_json::Value = serde_json::from_str(payload_text).unwrap();
    assert_eq!(payload_json["notificationId"], notif_id);
    assert_eq!(payload_json["type"], "E_TICKET");
    assert_eq!(
        payload_json["title"],
        title.chars().take(160).collect::<String>()
    );
    assert_eq!(
        payload_json["summary"],
        summary.chars().take(500).collect::<String>()
    );
    assert_eq!(payload_json["title"].as_str().unwrap().chars().count(), 160);
    assert_eq!(
        payload_json["summary"].as_str().unwrap().chars().count(),
        500
    );
    assert_eq!(payload_json["relatedType"], "TICKET");
    assert_eq!(payload_json["relatedId"], ticket_public_id.to_string());
    assert!(!payload_json.to_string().contains("QR_SECRET_NEVER_IN_PUSH"));

    let status: String = sqlx::query_scalar("SELECT status FROM push_dispatches")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "SUBMITTED");

    let in_app = store
        .get_notification(u1_id, &notif_id)
        .await
        .unwrap()
        .unwrap();
    assert!(in_app.read_at.is_none());
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_push_dispatch_multi_device_stale_410_isolation(pool: PgPool) {
    // SC-X-PUSH-STALE
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let (booking_id, ticket_id, ticket_public_id) =
        seed_paid_booking_and_ticket(&pool, u1_id).await;

    let ep1 = "https://fcm.googleapis.com/fcm/send/stale-dev-1";
    let ep2 = "https://fcm.googleapis.com/fcm/send/healthy-dev-2";
    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
         VALUES
           ($1, 'dev_stale_1', $2, $4, $5, TRUE),
           ($1, 'dev_healthy_2', $3, $4, $5, TRUE)",
    )
    .bind(u1_id)
    .bind(ep1)
    .bind(ep2)
    .bind("A".repeat(87))
    .bind("B".repeat(22))
    .execute(&pool)
    .await
    .unwrap();

    let now = Utc::now();
    let store = PgNotificationStore::new(pool.clone());
    let notif = store
        .create_notification_dedup(
            &CreateNotificationCommand {
                user_id: u1_id,
                notification_type: NotificationType::ETicket,
                title: "E-Ticket".to_owned(),
                summary: "Ticket ready".to_owned(),
                details: "Details".to_owned(),
                related_type: RelatedResourceType::Ticket,
                related_internal_id: ticket_id,
                related_public_id: ticket_public_id.to_string(),
            },
            now,
        )
        .await;
    let notif_id = notif.notification_id.unwrap();

    let transport = RecordingTransport::with_endpoint_outcomes(
        ep1,
        vec![PushDeliveryOutcome::StaleEndpoint { status_code: 410 }],
    );
    transport.push_endpoint_outcome(ep2, PushDeliveryOutcome::Submitted { status_code: 201 });

    // 1 fanout + 2 dispatches
    while push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
        .await
        .unwrap()
    {}

    let dev1: (bool, String) = sqlx::query_as(
        "SELECT ps.active, pd.status
         FROM push_subscriptions ps
         JOIN push_dispatches pd ON pd.subscription_id = ps.id
         WHERE ps.device_id = 'dev_stale_1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(dev1, (false, "STALE_DEACTIVATED".to_owned()));

    let dev2: (bool, String) = sqlx::query_as(
        "SELECT ps.active, pd.status
         FROM push_subscriptions ps
         JOIN push_dispatches pd ON pd.subscription_id = ps.id
         WHERE ps.device_id = 'dev_healthy_2'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(dev2, (true, "SUBMITTED".to_owned()));

    // Core booking/ticket & in-app notification remain intact and unread
    let booking_status: String = sqlx::query_scalar("SELECT status FROM bookings WHERE id = $1")
        .bind(booking_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(booking_status, "SUCCESS");
    let ticket_status: String = sqlx::query_scalar("SELECT status FROM tickets WHERE id = $1")
        .bind(ticket_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(ticket_status, "UNUSED");
    assert!(
        store
            .get_notification(u1_id, &notif_id)
            .await
            .unwrap()
            .unwrap()
            .read_at
            .is_none()
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_push_dispatch_transient_failures_retry_and_cap_without_affecting_in_app(pool: PgPool) {
    // SC-U20-A02
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let (booking_id, _, _) = seed_paid_booking_and_ticket(&pool, u1_id).await;

    let ep = "https://fcm.googleapis.com/fcm/send/flaky-dev";
    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
         VALUES ($1, 'dev_flaky_1', $2, $3, $4, TRUE)",
    )
    .bind(u1_id)
    .bind(ep)
    .bind("A".repeat(87))
    .bind("B".repeat(22))
    .execute(&pool)
    .await
    .unwrap();

    let t0 = Utc.with_ymd_and_hms(2026, 12, 3, 10, 0, 0).unwrap();
    let store = PgNotificationStore::new(pool.clone());
    let notif = store
        .create_notification_dedup(
            &CreateNotificationCommand {
                user_id: u1_id,
                notification_type: NotificationType::BookingConfirmed,
                title: "Booking Confirmed".to_owned(),
                summary: "Summary".to_owned(),
                details: "Details".to_owned(),
                related_type: RelatedResourceType::Booking,
                related_internal_id: booking_id,
                related_public_id: Uuid::new_v4().to_string(),
            },
            t0,
        )
        .await;
    let notif_id = notif.notification_id.unwrap();

    let transport = RecordingTransport::with_endpoint_outcomes(
        ep,
        vec![
            PushDeliveryOutcome::TransientFailure {
                status_code: Some(503),
                reason: "Service unavailable".to_owned(),
            },
            PushDeliveryOutcome::TransientFailure {
                status_code: None,
                reason: "Request timed out".to_owned(),
            },
            PushDeliveryOutcome::TransientFailure {
                status_code: Some(502),
                reason: "Bad gateway".to_owned(),
            },
            PushDeliveryOutcome::TransientFailure {
                status_code: Some(500),
                reason: "Internal error".to_owned(),
            },
            PushDeliveryOutcome::TransientFailure {
                status_code: Some(504),
                reason: "Gateway timeout".to_owned(),
            },
        ],
    );

    // Fan-out
    assert!(
        push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), t0)
            .await
            .unwrap()
    );

    // Attempt 1 at t0 -> RETRYING (+30s)
    assert!(
        push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), t0)
            .await
            .unwrap()
    );
    assert!(
        !push_dispatch::run_once(
            &pool,
            Some(&transport),
            &default_hosts(),
            t0 + Duration::seconds(10)
        )
        .await
        .unwrap()
    );

    let (status1, attempts1): (String, i32) =
        sqlx::query_as("SELECT status, attempts FROM push_dispatches")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(status1, "RETRYING");
    assert_eq!(attempts1, 1);

    // Advance time across attempts 2..=5 (30s, 60s, 120s, 240s)
    let mut current = t0 + Duration::seconds(30);
    for expected_attempts in 2..=5 {
        assert!(
            push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), current)
                .await
                .unwrap()
        );
        current += Duration::seconds(300);
        let attempts_now: i32 = sqlx::query_scalar("SELECT attempts FROM push_dispatches")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(attempts_now, expected_attempts);
    }

    let final_row: (String, i32, Option<DateTime<Utc>>) =
        sqlx::query_as("SELECT status, attempts, submitted_at FROM push_dispatches")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(final_row.0, "FAILED");
    assert_eq!(final_row.1, 5);
    assert!(final_row.2.is_none());

    // No further attempts after FAILED
    assert!(
        !push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), current)
            .await
            .unwrap()
    );

    // In-app notification stays readable and unread
    assert!(
        store
            .get_notification(u1_id, &notif_id)
            .await
            .unwrap()
            .unwrap()
            .read_at
            .is_none()
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_notification_auth_and_live_status_after_push(pool: PgPool) {
    // SC-U20-A04 & SC-U20-A05
    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let u1_token = common::insert_test_session(&pool, u1_id).await;
    let (_, ticket_id, ticket_public_id) = seed_paid_booking_and_ticket(&pool, u1_id).await;

    let now = Utc::now();
    let store = PgNotificationStore::new(pool.clone());
    let notif = store
        .create_notification_dedup(
            &CreateNotificationCommand {
                user_id: u1_id,
                notification_type: NotificationType::ETicket,
                title: "E-Ticket Issued".to_owned(),
                summary: "Ticket ready".to_owned(),
                details: "Details".to_owned(),
                related_type: RelatedResourceType::Ticket,
                related_internal_id: ticket_id,
                related_public_id: ticket_public_id.to_string(),
            },
            now,
        )
        .await;
    let notif_id = notif.notification_id.unwrap();

    // Simulate ticket cancellation after push was sent
    sqlx::query("UPDATE tickets SET status = 'CANCELLED' WHERE id = $1")
        .bind(ticket_id)
        .execute(&pool)
        .await
        .unwrap();

    let app = http::router(AppState::new(pool));

    // SC-U20-A04: unauthenticated GET /me/notifications/{id} -> 401 AUTH_REQUIRED
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/me/notifications/{notif_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        common::read_json::<ErrorBody>(unauth).await.code,
        "AUTH_REQUIRED"
    );

    // SC-U20-A05: owner sees live CANCELLED ticket status without mutating readAt
    let owner_resp = app
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/me/notifications/{notif_id}"))
                .header(header::AUTHORIZATION, format!("Bearer {u1_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(owner_resp.status(), StatusCode::OK);
    let dto: NotificationDto = common::read_json(owner_resp).await;
    assert_eq!(dto.current_ticket_status, Some(TicketStatus::Cancelled));
    assert_eq!(dto.current_booking_status.as_deref(), Some("SUCCESS"));
    assert_eq!(dto.current_showtime_status.as_deref(), Some("ACTIVE"));
    assert!(dto.read_at.is_none());
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn pg_cancellation_emits_notification_outbox_and_dispatches_push(pool: PgPool) {
    sqlx::query("UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let u1_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'usr_demo_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let admin_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name = 'adm_user_01'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let (_, _, _) = seed_paid_booking_and_ticket(&pool, u1_id).await;

    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
         VALUES ($1, 'dev_cancel_1', 'https://fcm.googleapis.com/fcm/send/cancel-1', $2, $3, TRUE)",
    )
    .bind(u1_id)
    .bind("A".repeat(87))
    .bind("B".repeat(22))
    .execute(&pool)
    .await
    .unwrap();

    let showtime_id: i64 = sqlx::query_scalar("SELECT id FROM showtimes LIMIT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE showtimes
         SET status = 'CANCELLED',
             cancellation_status = 'PROCESSING',
             cancelled_by = $2,
             cancellation_reason = 'Máy chiếu cần sửa'
         WHERE id = $1",
    )
    .bind(showtime_id)
    .bind(admin_id)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type)
         VALUES ('SHOWTIME', $1, 'SHOWTIME_CANCEL')",
    )
    .bind(showtime_id)
    .execute(&pool)
    .await
    .unwrap();

    let now = Utc::now();
    assert!(cancellation::run_once(&pool, now).await.unwrap());

    let outbox_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM outbox_events WHERE event_type = 'EVT-NOTIFICATION-CREATED' AND status = 'PENDING'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(outbox_count, 1);
    let details: String = sqlx::query_scalar("SELECT details FROM notifications")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        details,
        "Suất chiếu của bạn đã bị huỷ. Lý do: Máy chiếu cần sửa"
    );

    let transport = RecordingTransport::always_submitted();
    while push_dispatch::run_once(&pool, Some(&transport), &default_hosts(), now)
        .await
        .unwrap()
    {}

    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(
        calls[0].1.notification_type,
        NotificationType::ShowtimeCancelled
    );
    assert_eq!(calls[0].1.related_type, RelatedResourceType::Showtime);
    assert_eq!(calls[0].1.title, "Suất chiếu đã huỷ");
    assert_eq!(calls[0].1.summary, "Suất chiếu của bạn đã bị huỷ.");
}

async fn seed_paid_booking_and_ticket(pool: &PgPool, user_id: i64) -> (i64, i64, Uuid) {
    let row = sqlx::query(
        "SELECT sh.id AS showtime_id, ss.id AS showtime_seat_id
         FROM showtimes sh
         JOIN showtime_seats ss ON ss.showtime_id = sh.id
         ORDER BY ss.id ASC
         LIMIT 1",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    let showtime_id: i64 = row.get("showtime_id");
    let showtime_seat_id: i64 = row.get("showtime_seat_id");

    let hold_id: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
         VALUES ($1, $2, 'CONSUMED', now() + interval '10 minutes')
         RETURNING id",
    )
    .bind(user_id)
    .bind(showtime_id)
    .fetch_one(pool)
    .await
    .unwrap();

    let quote_id: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
         VALUES ($1, $2, 1, 100000, 0, 100000, '{}'::jsonb, now() + interval '10 minutes')
         RETURNING id",
    )
    .bind(hold_id)
    .bind(showtime_id)
    .fetch_one(pool)
    .await
    .unwrap();

    let booking_id: i64 = sqlx::query_scalar(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, ticket_issuance_status, expires_at)
         VALUES ($1, $2, $3, '{}'::jsonb, 100000, 0, 100000, 'SUCCESS', 'READY', now() + interval '10 minutes')
         RETURNING id",
    )
    .bind(user_id)
    .bind(hold_id)
    .bind(quote_id)
    .fetch_one(pool)
    .await
    .unwrap();

    let booking_item_id: i64 = sqlx::query_scalar(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, price, unit_price)
         VALUES ($1, $2, 100000, 100000)
         RETURNING id",
    )
    .bind(booking_id)
    .bind(showtime_seat_id)
    .fetch_one(pool)
    .await
    .unwrap();

    let ticket_row = sqlx::query(
        "INSERT INTO tickets (booking_item_id, qr_code, status)
         VALUES ($1, $2, 'UNUSED')
         RETURNING id, public_id",
    )
    .bind(booking_item_id)
    .bind(format!("qr_{}", Uuid::new_v4().simple()))
    .fetch_one(pool)
    .await
    .unwrap();

    (
        booking_id,
        ticket_row.get("id"),
        ticket_row.get("public_id"),
    )
}
