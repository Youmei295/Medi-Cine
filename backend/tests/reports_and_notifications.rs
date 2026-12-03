mod common;

use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use chrono::{Duration, TimeZone, Utc};
use medi_cine_backend::{
    clock::FixedClock,
    domain::{
        notifications::{
            CreateNotificationCommand, NotificationDto, NotificationType, RelatedResourceType,
        },
        reports::{ReportDto, ReportGroupBy, ShowtimeCohortMetrics},
        tickets::TicketStatus,
    },
    http::{
        self,
        auth::{AuthenticatedActor, Role, StaticAuthVerifier},
        error::ErrorBody,
        pagination::Page,
        v1::{
            notifications::{
                InMemoryNotificationRecord, InMemoryNotificationStore, NotificationStore,
            },
            reports::InMemoryReportStore,
        },
    },
    state::AppState,
};
use tower::ServiceExt;
use uuid::Uuid;

const FOREIGN_CUSTOMER_TOKEN: &str = "test-customer-2-token";

fn state_with_uc13_uc16(
    reports: Arc<InMemoryReportStore>,
    notifications: Arc<InMemoryNotificationStore>,
    clock: Arc<FixedClock>,
) -> AppState {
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
            FOREIGN_CUSTOMER_TOKEN,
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

    AppState::with_auth(common::dummy_pool(), Arc::new(verifier))
        .with_clock(clock)
        .with_reports(reports)
        .with_notifications(notifications)
}

#[tokio::test]
async fn uc13_dashboard_and_reports_finance_ledger_empty_and_validation() {
    // SC-U13-B01, SC-U13-A01, SC-U13-A02, SC-X-FINANCE-LEDGER
    let now = Utc.with_ymd_and_hms(2026, 12, 3, 10, 0, 0).unwrap();
    let clock = Arc::new(FixedClock::new(now));

    let cohort = ShowtimeCohortMetrics {
        showtime_id: "shw_demo_01".to_owned(),
        movie_id: "mov_demo_01".to_owned(),
        room_id: "rm_demo_01".to_owned(),
        starts_at: Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap(),
        status: "ACTIVE".to_owned(),
        capacity_snapshot: 20,
        revenue: 130_000,
        tickets_sold: 2,
        sold_seats: 2,
        admissions: 1,
        collected_amount: 230_000,
        refunded_amount: 50_000,
        pending_amount: 65_000,
        pending_refund_amount: 100_000,
    };

    let app = http::router(state_with_uc13_uc16(
        Arc::new(InMemoryReportStore::new(vec![cohort])),
        Arc::new(InMemoryNotificationStore::default()),
        clock,
    ));

    // STAFF gets 403 FORBIDDEN
    let forbidden = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/admin/dashboard?from=2026-12-01T00:00:00Z&to=2026-12-04T00:00:00Z")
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

    // Invalid date range (from >= to) -> 400 INVALID_QUERY
    let invalid_range = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/admin/reports?from=2026-12-05T00:00:00Z&to=2026-12-04T00:00:00Z")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_range.status(), StatusCode::BAD_REQUEST);
    let err: ErrorBody = common::read_json(invalid_range).await;
    assert_eq!(err.code, "INVALID_QUERY");

    // Empty cohort -> 200 with all zeros and rows=[]
    let empty_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/admin/reports?from=2026-11-01T00:00:00Z&to=2026-11-05T00:00:00Z")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty_resp.status(), StatusCode::OK);
    let empty: ReportDto = common::read_json(empty_resp).await;
    assert_eq!(empty.revenue, 0);
    assert_eq!(empty.occupancy_percent, 0.0);
    assert!(empty.rows.is_empty());

    // Authoritative 2-seat, 1-admission finance ledger check on getDashboard
    let dash_resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/admin/dashboard?from=2026-12-01T00:00:00Z&to=2026-12-04T00:00:00Z&groupBy=MOVIE")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dash_resp.status(), StatusCode::OK);
    let report: ReportDto = common::read_json(dash_resp).await;
    assert_eq!(report.as_of, now);
    assert_eq!(report.group_by, ReportGroupBy::Movie);
    assert_eq!(report.active_showtimes, 1);
    assert_eq!(report.revenue, 130_000);
    assert_eq!(report.tickets_sold, 2);
    assert_eq!(report.sold_seats, 2);
    assert_eq!(report.admissions, 1);
    assert_eq!(report.capacity, 20);
    assert_eq!(report.occupancy_percent, 10.0);
    assert_eq!(report.admission_percent, 5.0);
    assert_eq!(report.collected_amount, 230_000);
    assert_eq!(report.refunded_amount, 50_000);
    assert_eq!(report.pending_amount, 65_000);
    assert_eq!(report.pending_refund_amount, 100_000);
    assert_eq!(report.rows.len(), 1);
    assert_eq!(report.rows[0].group_id, "mov_demo_01");
}

#[tokio::test]
async fn uc16_notifications_read_only_explicit_mark_read_dedup_and_isolation() {
    // SC-U16-B01, SC-U16-B02, SC-U16-A02, SC-X-NOTIFICATION-ISOLATION
    let t0 = Utc.with_ymd_and_hms(2026, 12, 2, 10, 0, 0).unwrap();
    let clock = Arc::new(FixedClock::new(t0));

    let seeded = InMemoryNotificationRecord {
        internal_id: 1,
        owner_user_id: 1,
        related_internal_id: 2,
        dto: NotificationDto {
            id: "ntf_demo_01".to_owned(),
            notification_type: NotificationType::ETicket,
            title: "E-Ticket Issued".to_owned(),
            summary: "Your ticket for Night Runner is ready.".to_owned(),
            created_at: t0 - Duration::minutes(10),
            read_at: None,
            related_type: RelatedResourceType::Ticket,
            related_id: "tkt_demo_01".to_owned(),
            current_booking_status: Some("SUCCESS".to_owned()),
            current_ticket_status: Some(TicketStatus::Unused),
            current_showtime_status: Some("ACTIVE".to_owned()),
            details: "Present your e-ticket at Room A.".to_owned(),
        },
    };

    let notif_store = Arc::new(InMemoryNotificationStore::new(vec![seeded]));
    let app = http::router(state_with_uc13_uc16(
        Arc::new(InMemoryReportStore::default()),
        notif_store.clone(),
        clock.clone(),
    ));

    // List unread & get detail are strictly read-only (readAt stays null)
    let list_unread = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me/notifications?read=false")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_unread.status(), StatusCode::OK);
    let page: Page<NotificationDto> = common::read_json(list_unread).await;
    assert_eq!(page.items.len(), 1);
    assert!(page.items[0].read_at.is_none());

    let detail = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me/notifications/ntf_demo_01")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(detail.status(), StatusCode::OK);
    let detail_dto: NotificationDto = common::read_json(detail).await;
    assert!(detail_dto.read_at.is_none());

    // Foreign customer gets 404; ADMIN gets 403
    let foreign = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me/notifications/ntf_demo_01")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {FOREIGN_CUSTOMER_TOKEN}"),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(foreign.status(), StatusCode::NOT_FOUND);

    let admin = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me/notifications")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admin.status(), StatusCode::FORBIDDEN);

    // Explicit markNotificationRead sets first readAt = t0
    let marked = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/me/notifications/ntf_demo_01/read")
                .header("Idempotency-Key", "notif_read_key_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(marked.status(), StatusCode::OK);
    let read_dto: NotificationDto = common::read_json(marked).await;
    assert_eq!(read_dto.read_at, Some(t0));

    // Repeat markNotificationRead later with a new key preserves original readAt = t0
    clock.set(t0 + Duration::minutes(15));
    let marked_again = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/me/notifications/ntf_demo_01/read")
                .header("Idempotency-Key", "notif_read_key_0002")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(marked_again.status(), StatusCode::OK);
    let read_dto2: NotificationDto = common::read_json(marked_again).await;
    assert_eq!(read_dto2.read_at, Some(t0));

    // JOB-NOTIFICATION deduplication + delivery failure isolation (SC-X-NOTIFICATION-ISOLATION)
    let cmd = CreateNotificationCommand {
        user_id: 1,
        notification_type: NotificationType::BookingConfirmed,
        title: "Booking Confirmed".to_owned(),
        summary: "Your booking is confirmed.".to_owned(),
        details: "Thank you for booking with Medi-Cine.".to_owned(),
        related_type: RelatedResourceType::Booking,
        related_internal_id: 42,
        related_public_id: "bkg_demo_42".to_owned(),
    };

    let d1 = notif_store.create_notification_dedup(&cmd, t0).await;
    assert!(d1.delivered && !d1.deduplicated);
    let d2 = notif_store.create_notification_dedup(&cmd, t0).await;
    assert!(d2.delivered && d2.deduplicated);
    assert_eq!(d1.notification_id, d2.notification_id);
    assert_eq!(notif_store.count(), 2);

    // Outage is isolated cleanly without panicking or failing core transactions
    notif_store.set_fail_delivery(true);
    let mut cmd2 = cmd;
    cmd2.related_internal_id = 43;
    let failed = notif_store.create_notification_dedup(&cmd2, t0).await;
    assert!(!failed.delivered);
    assert!(failed.isolated_error.is_some());
}
