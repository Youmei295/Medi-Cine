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
            CreateNotificationCommand, NotificationDto, NotificationPage, NotificationType,
            RelatedResourceType,
        },
        reports::{ReportDto, ReportGroupBy, ShowtimeCohortMetrics},
        tickets::TicketStatus,
    },
    http::{
        self,
        auth::{AuthenticatedActor, Role, StaticAuthVerifier},
        error::ErrorBody,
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
            summary: "Your ticket for Godzilla Trừ Không is ready.".to_owned(),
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
    let page: NotificationPage = common::read_json(list_unread).await;
    assert_eq!(page.items.len(), 1);
    assert!(page.items[0].read_at.is_none());
    assert_eq!(page.unread_count, 1);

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

#[sqlx::test(migrations = "../../sql/migrations")]
async fn pg_uc13_reports_includes_conflict_and_reconciliation_required_in_pending_amount(
    pool: sqlx::PgPool,
) {
    use medi_cine_backend::domain::reports::ReportGroupBy;
    use medi_cine_backend::http::v1::reports::{PgReportStore, ReportFilter, ReportStore};

    let now = Utc::now();
    let show_start = now + Duration::hours(3);
    let show_end = show_start + Duration::hours(2);

    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash, full_name, role) VALUES ('uc13.pg@example.com', 'hash', 'UC13 User', 'CUSTOMER') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let movie_id: i64 = sqlx::query_scalar(
        "INSERT INTO movies (title, duration_min, age_rating, status) VALUES ('UC13 Film', 120, 'T13', 'NOW_SHOWING') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let room_id: i64 = sqlx::query_scalar(
        "INSERT INTO rooms (name, format, row_count, column_count, status) VALUES ('UC13 Room', '2D', 1, 2, 'ACTIVE') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let seat_type_id: i64 = sqlx::query_scalar(
        "INSERT INTO seat_types (name) VALUES ('REGULAR') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let seat1_id: i64 = sqlx::query_scalar(
        "INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label) VALUES ($1, $2, 1, 1, 'A1') RETURNING id",
    )
    .bind(room_id)
    .bind(seat_type_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    let seat2_id: i64 = sqlx::query_scalar(
        "INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label) VALUES ($1, $2, 1, 2, 'A2') RETURNING id",
    )
    .bind(room_id)
    .bind(seat_type_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    let (showtime_id, showtime_pub): (i64, uuid::Uuid) = sqlx::query_as(
        "INSERT INTO showtimes (movie_id, room_id, start_time, end_time, occupied_until, pricing_category, layout_version, status, capacity_snapshot) VALUES ($1, $2, $3, $4, $4 + interval '15 minutes', 'WEEKDAY', 1, 'ACTIVE', 2) RETURNING id, public_id",
    )
    .bind(movie_id)
    .bind(room_id)
    .bind(show_start)
    .bind(show_end)
    .fetch_one(&pool)
    .await
    .unwrap();

    let ss1_id: i64 = sqlx::query_scalar(
        "INSERT INTO showtime_seats (showtime_id, seat_id, status) VALUES ($1, $2, 'SOLD') RETURNING id",
    )
    .bind(showtime_id)
    .bind(seat1_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    let ss2_id: i64 = sqlx::query_scalar(
        "INSERT INTO showtime_seats (showtime_id, seat_id, status) VALUES ($1, $2, 'AVAILABLE') RETURNING id",
    )
    .bind(showtime_id)
    .bind(seat2_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    // Booking 1: SUCCESS + VERIFIED + 1 USED ticket (100,000 VND)
    let h1: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (user_id, showtime_id, status, expires_at) VALUES ($1, $2, 'CONSUMED', $3) RETURNING id",
    )
    .bind(user_id)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let q1: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at) VALUES ($1, $2, 1, 100000, 0, 100000, '{}'::jsonb, $3) RETURNING id",
    )
    .bind(h1)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let b1: i64 = sqlx::query_scalar(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at) VALUES ($1, $2, $3, '{}'::jsonb, 100000, 0, 100000, 'SUCCESS', $4) RETURNING id",
    )
    .bind(user_id)
    .bind(h1)
    .bind(q1)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let bi1: i64 = sqlx::query_scalar(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status) VALUES ($1, $2, 100000, 0, 100000, 'ACTIVE') RETURNING id",
    )
    .bind(b1)
    .bind(ss1_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO tickets (booking_item_id, qr_code, status, used_at) VALUES ($1, 'QR-UC13-1', 'USED', $2)",
    )
    .bind(bi1)
    .bind(now)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, verification_status, provider_outcome, reconciliation_status, expires_at) VALUES ($1, 'MOCK_GATEWAY', 'TX-UC13-1', 100000, 'SUCCESS', 'VERIFIED', 'SUCCESS', 'NONE', $2)",
    )
    .bind(b1)
    .bind(now + Duration::minutes(10))
    .execute(&pool)
    .await
    .unwrap();

    // Booking 2: FAILED + CONFLICT + REQUIRED (100,000 VND awaiting reconciliation)
    let h2: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (user_id, showtime_id, status, expires_at) VALUES ($1, $2, 'CONSUMED', $3) RETURNING id",
    )
    .bind(user_id)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let q2: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at) VALUES ($1, $2, 1, 100000, 0, 100000, '{}'::jsonb, $3) RETURNING id",
    )
    .bind(h2)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let b2: i64 = sqlx::query_scalar(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at) VALUES ($1, $2, $3, '{}'::jsonb, 100000, 0, 100000, 'FAILED', $4) RETURNING id",
    )
    .bind(user_id)
    .bind(h2)
    .bind(q2)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status) VALUES ($1, $2, 100000, 0, 100000, 'RELEASED')",
    )
    .bind(b2)
    .bind(ss2_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, verification_status, provider_outcome, reconciliation_status, expires_at) VALUES ($1, 'MOCK_GATEWAY', 'TX-UC13-2', 100000, 'FAILED', 'CONFLICT', 'UNKNOWN', 'REQUIRED', $2)",
    )
    .bind(b2)
    .bind(now + Duration::minutes(10))
    .execute(&pool)
    .await
    .unwrap();

    let store = PgReportStore::new(pool);
    let filter = ReportFilter {
        from: now,
        to: now + Duration::hours(12),
        movie_id: None,
        room_id: None,
        showtime_id: Some(showtime_pub.to_string()),
        group_by: ReportGroupBy::Showtime,
    };
    let rows = store.query_cohort_metrics(&filter).await.unwrap();
    assert_eq!(rows.len(), 1);
    let cohort = &rows[0];
    assert_eq!(cohort.revenue, 100_000);
    assert_eq!(cohort.collected_amount, 100_000);
    assert_eq!(cohort.pending_amount, 100_000);
    assert_eq!(cohort.refunded_amount, 0);
    assert_eq!(cohort.pending_refund_amount, 0);
    assert_eq!(cohort.sold_seats, 1);
    assert_eq!(cohort.admissions, 1);
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn pg_uc16_unread_count_is_owner_wide_through_filters_cursors_and_retries(
    pool: sqlx::PgPool,
) {
    use medi_cine_backend::http::v1::notifications::PgNotificationStore;

    let users: Vec<(i64, Uuid)> = sqlx::query_as(
        "INSERT INTO users (email, password_hash, full_name, role) VALUES
         ('uc16.owner@example.com', 'hash', 'Owner', 'CUSTOMER'),
         ('uc16.other@example.com', 'hash', 'Other', 'CUSTOMER')
         RETURNING id, public_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let (owner, owner_id) = users[0];
    let (other, other_id) = users[1];
    let now = Utc::now();
    sqlx::query(
        "INSERT INTO notifications(user_id,type,title,summary,details,related_type,related_id,created_at,read_at)
         SELECT owner_id, 'PROMOTION', 'Ưu đãi', 'Thông tin ưu đãi', 'Mở danh mục phim.', 'PROMOTION', age + 1,
                $3::timestamptz - age * interval '1 minute', CASE WHEN seen THEN $3 END
         FROM (VALUES ($1::bigint,0,false), ($1,1,false), ($1,2,true), ($1,3,true), ($2,0,false))
              AS sample(owner_id, age, seen)",
    )
    .bind(owner)
    .bind(other)
    .bind(now)
    .execute(&pool)
    .await
    .unwrap();
    let verifier = StaticAuthVerifier::new()
        .with_token(
            common::CUSTOMER_TOKEN,
            AuthenticatedActor {
                user_id: owner,
                public_id: owner_id,
                role: Role::Customer,
                session_id: 101,
            },
        )
        .with_token(
            FOREIGN_CUSTOMER_TOKEN,
            AuthenticatedActor {
                user_id: other,
                public_id: other_id,
                role: Role::Customer,
                session_id: 102,
            },
        );
    let app = http::router(
        AppState::with_auth(pool.clone(), Arc::new(verifier))
            .with_clock(Arc::new(FixedClock::new(now)))
            .with_notifications(Arc::new(PgNotificationStore::new(pool))),
    );
    let list = async |query: &str, token: &str| -> NotificationPage {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/me/notifications?{query}"))
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        common::read_json(res).await
    };

    let first_read = list("read=true&limit=1", common::CUSTOMER_TOKEN).await;
    assert_eq!(first_read.items.len(), 1);
    assert!(first_read.items[0].read_at.is_some());
    assert_eq!(first_read.unread_count, 2);
    let second_read = list(
        &format!(
            "read=true&limit=1&cursor={}",
            first_read.next_cursor.unwrap()
        ),
        common::CUSTOMER_TOKEN,
    )
    .await;
    assert_eq!(second_read.items.len(), 1);
    assert_ne!(first_read.items[0].id, second_read.items[0].id);
    assert_eq!(second_read.unread_count, 2);
    assert!(second_read.next_cursor.is_none());

    let foreign = list("read=true", FOREIGN_CUSTOMER_TOKEN).await;
    assert!(foreign.items.is_empty());
    assert_eq!(foreign.unread_count, 1);

    let unread = list("read=false&limit=1", common::CUSTOMER_TOKEN).await;
    assert_eq!(unread.items.len(), 1);
    assert_eq!(unread.unread_count, 2);
    for key in [
        "read_count_same_01",
        "read_count_same_01",
        "read_count_new_002",
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!(
                        "/api/v1/me/notifications/{}/read",
                        unread.items[0].id
                    ))
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", common::CUSTOMER_TOKEN),
                    )
                    .header("Idempotency-Key", key)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let page = list("read=false", common::CUSTOMER_TOKEN).await;
        assert_eq!(page.unread_count, 1);
        assert_eq!(page.items.len(), 1);
        assert_ne!(page.items[0].id, unread.items[0].id);
    }
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn pg_uc16_notification_event_worker_and_reminder_job(pool: sqlx::PgPool) {
    use medi_cine_backend::http::v1::notifications::PgNotificationStore;

    let now = Utc::now();
    let show_start = now + Duration::hours(2);
    let show_end = show_start + Duration::hours(2);

    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash, full_name, role) VALUES ('uc16.pg@example.com', 'hash', 'UC16 User', 'CUSTOMER') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let movie_id: i64 = sqlx::query_scalar(
        "INSERT INTO movies (title, duration_min, age_rating, status) VALUES ('UC16 Film', 120, 'T13', 'NOW_SHOWING') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let room_id: i64 = sqlx::query_scalar(
        "INSERT INTO rooms (name, format, row_count, column_count, status) VALUES ('UC16 Room', '2D', 1, 2, 'ACTIVE') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let seat_type_id: i64 = sqlx::query_scalar(
        "INSERT INTO seat_types (name) VALUES ('REGULAR') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let seat1_id: i64 = sqlx::query_scalar(
        "INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label) VALUES ($1, $2, 1, 1, 'A1') RETURNING id",
    )
    .bind(room_id)
    .bind(seat_type_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let seat2_id: i64 = sqlx::query_scalar(
        "INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label) VALUES ($1, $2, 1, 2, 'A2') RETURNING id",
    )
    .bind(room_id)
    .bind(seat_type_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let showtime_id: i64 = sqlx::query_scalar(
        "INSERT INTO showtimes (movie_id, room_id, start_time, end_time, occupied_until, pricing_category, layout_version, status, capacity_snapshot) VALUES ($1, $2, $3, $4, $4 + interval '15 minutes', 'WEEKDAY', 1, 'ACTIVE', 2) RETURNING id",
    )
    .bind(movie_id)
    .bind(room_id)
    .bind(show_start)
    .bind(show_end)
    .fetch_one(&pool)
    .await
    .unwrap();
    let ss1_id: i64 = sqlx::query_scalar(
        "INSERT INTO showtime_seats (showtime_id, seat_id, status) VALUES ($1, $2, 'SOLD') RETURNING id",
    )
    .bind(showtime_id)
    .bind(seat1_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let ss2_id: i64 = sqlx::query_scalar(
        "INSERT INTO showtime_seats (showtime_id, seat_id, status) VALUES ($1, $2, 'AVAILABLE') RETURNING id",
    )
    .bind(showtime_id)
    .bind(seat2_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    // Confirmed booking + ticket + EVT-PAYMENT-CONFIRMED + EVT-TICKETS-ISSUED
    let h1: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (user_id, showtime_id, status, expires_at) VALUES ($1, $2, 'CONSUMED', $3) RETURNING id",
    )
    .bind(user_id)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let q1: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at) VALUES ($1, $2, 1, 90000, 0, 90000, '{}'::jsonb, $3) RETURNING id",
    )
    .bind(h1)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let (b1, b1_pub): (i64, uuid::Uuid) = sqlx::query_as(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at) VALUES ($1, $2, $3, '{}'::jsonb, 90000, 0, 90000, 'SUCCESS', $4) RETURNING id, public_id",
    )
    .bind(user_id)
    .bind(h1)
    .bind(q1)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let bi1: i64 = sqlx::query_scalar(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status) VALUES ($1, $2, 90000, 0, 90000, 'ACTIVE') RETURNING id",
    )
    .bind(b1)
    .bind(ss1_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO tickets (booking_item_id, qr_code, status) VALUES ($1, 'QR-UC16-1', 'UNUSED')",
    )
    .bind(bi1)
    .execute(&pool)
    .await
    .unwrap();
    let p1_pub: uuid::Uuid = sqlx::query_scalar(
        "INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, verification_status, provider_outcome, expires_at) VALUES ($1, 'MOCK_GATEWAY', 'TX-UC16-1', 90000, 'SUCCESS', 'VERIFIED', 'SUCCESS', $2) RETURNING public_id",
    )
    .bind(b1)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO payment_domain_events (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload) VALUES ('EVT-PAYMENT-CONFIRMED', $1, 1, $2, 'corr-uc16-1', jsonb_build_object('paymentId', $1::text, 'bookingId', $3::text))",
    )
    .bind(p1_pub)
    .bind(now)
    .bind(b1_pub)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, available_at, created_at) VALUES ('BOOKING', $1, 'EVT-TICKETS-ISSUED', jsonb_build_object('bookingId', $1, 'ticketCount', 1), $2, $2)",
    )
    .bind(b1)
    .bind(now)
    .execute(&pool)
    .await
    .unwrap();

    // Failed booking + EVT-PAYMENT-FAILED
    let h2: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (user_id, showtime_id, status, expires_at) VALUES ($1, $2, 'CONSUMED', $3) RETURNING id",
    )
    .bind(user_id)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let q2: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at) VALUES ($1, $2, 1, 90000, 0, 90000, '{}'::jsonb, $3) RETURNING id",
    )
    .bind(h2)
    .bind(showtime_id)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let (b2, b2_pub): (i64, uuid::Uuid) = sqlx::query_as(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at) VALUES ($1, $2, $3, '{}'::jsonb, 90000, 0, 90000, 'FAILED', $4) RETURNING id, public_id",
    )
    .bind(user_id)
    .bind(h2)
    .bind(q2)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status) VALUES ($1, $2, 90000, 0, 90000, 'RELEASED')",
    )
    .bind(b2)
    .bind(ss2_id)
    .execute(&pool)
    .await
    .unwrap();
    let p2_pub: uuid::Uuid = sqlx::query_scalar(
        "INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, verification_status, provider_outcome, expires_at) VALUES ($1, 'MOCK_GATEWAY', 'TX-UC16-2', 90000, 'FAILED', 'VERIFIED', 'FAILED', $2) RETURNING public_id",
    )
    .bind(b2)
    .bind(now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO payment_domain_events (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload) VALUES ('EVT-PAYMENT-FAILED', $1, 1, $2, 'corr-uc16-2', jsonb_build_object('paymentId', $1::text, 'bookingId', $3::text, 'reason', 'PAYMENT_DECLINED'))",
    )
    .bind(p2_pub)
    .bind(now)
    .bind(b2_pub)
    .execute(&pool)
    .await
    .unwrap();

    let store = PgNotificationStore::new(pool.clone());
    let processed = store.process_notification_events(now, 25).await.unwrap();
    assert_eq!(processed, 3);
    // Second run is idempotent
    assert_eq!(store.process_notification_events(now, 25).await.unwrap(), 0);

    let types: Vec<String> =
        sqlx::query_scalar("SELECT type FROM notifications WHERE user_id = $1 ORDER BY type ASC")
            .bind(user_id)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        types,
        vec!["BOOKING_CONFIRMED", "E_TICKET", "PAYMENT_UPDATE"]
    );

    let outbox_created: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM outbox_events WHERE event_type = 'EVT-NOTIFICATION-CREATED'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(outbox_created, 3);

    // Run reminder job -> creates 1 SHOWTIME_REMINDER and deduplicates on repeat
    assert_eq!(store.run_reminder_job(now).await.unwrap(), 1);
    assert_eq!(store.run_reminder_job(now).await.unwrap(), 0);

    let messages: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT title, summary, details FROM notifications WHERE user_id = $1 ORDER BY type",
    )
    .bind(user_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        messages,
        [
            (
                "Đã xác nhận đặt vé",
                "Đã thanh toán 90.000 ₫. Đơn đặt vé đã được xác nhận.",
                "Đã thanh toán 90.000 ₫. Đơn đặt vé đã được xác nhận, vé điện tử đang được cấp. Mở đơn để xem tình trạng cấp vé.",
            ),
            (
                "Vé điện tử đã sẵn sàng: UC16 Film",
                "Ghế A1, UC16 Room.",
                "Ghế A1, UC16 Room. Mở vé để xem mã QR và thông tin chi tiết.",
            ),
            (
                "Thanh toán chưa hoàn tất",
                "Thanh toán cho đơn của bạn chưa hoàn tất.",
                "Thanh toán chưa hoàn tất. Ghế giữ cho đơn này đã được trả lại. Mở đơn để xem trạng thái hiện tại.",
            ),
            (
                "Nhắc lịch chiếu: UC16 Film",
                "Ghế A1, UC16 Room.",
                "Ghế A1, UC16 Room. Cửa soát vé mở 30 phút trước giờ chiếu. Mở vé để xem giờ chiếu và thông tin vào rạp.",
            ),
        ]
        .map(|(title, summary, details)| (title.to_owned(), summary.to_owned(), details.to_owned()))
    );
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn pg_uc16_notification_outbox_failure_rolls_back_atomically(pool: sqlx::PgPool) {
    use medi_cine_backend::http::v1::notifications::PgNotificationStore;

    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash, full_name, role) VALUES ('uc16.atom@example.com', 'hash', 'UC16 Atom', 'CUSTOMER') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    // Force outbox_events insert failure to verify notifications row rolls back atomically
    sqlx::query(
        r#"
        CREATE FUNCTION fail_outbox_insert() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'simulated outbox failure';
        END;
        $$;
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "CREATE TRIGGER trg_fail_outbox BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION fail_outbox_insert()",
    )
    .execute(&pool)
    .await
    .unwrap();

    let store = PgNotificationStore::new(pool.clone());
    let cmd = CreateNotificationCommand {
        user_id,
        notification_type: NotificationType::BookingConfirmed,
        title: "Atomic test".to_owned(),
        summary: "Must roll back if outbox fails.".to_owned(),
        details: "Details".to_owned(),
        related_type: RelatedResourceType::Booking,
        related_internal_id: 999,
        related_public_id: uuid::Uuid::new_v4().to_string(),
    };

    let res = store.create_notification_dedup(&cmd, Utc::now()).await;
    assert!(!res.delivered);
    assert!(res.isolated_error.is_some());

    let notif_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1")
            .bind(user_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(notif_count, 0);
}
