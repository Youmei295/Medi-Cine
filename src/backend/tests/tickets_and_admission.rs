mod common;

use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use chrono::{DateTime, Duration, TimeZone, Utc};
use http_body_util::BodyExt;
use medi_cine_backend::{
    clock::FixedClock,
    domain::{
        admission::{
            AdmissionDto, AdmissionPreviewDto, AdmissionPreviewResult, AdmissionReason,
            ShowtimeDto, TicketEligibilityContext, TicketLookupDto,
        },
        tickets::{
            TicketDto, TicketPendingDto, TicketStatus, build_qr_image_url, build_qr_payload,
        },
    },
    http::{
        self,
        auth::{AuthenticatedActor, Role, StaticAuthVerifier},
        error::ErrorBody,
        pagination::Page,
        v1::{
            admission::{InMemoryAdmissionStore, InMemoryTicketRecord},
            tickets::{InMemoryBookingFixture, InMemoryTicketStore, TicketStore},
        },
    },
    state::AppState,
};
use tower::ServiceExt;
use uuid::Uuid;

const FOREIGN_CUSTOMER_TOKEN: &str = "test-customer-2-token";

fn sample_starts_at() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap()
}

fn build_two_seat_ticket_fixture(fail_after_writes: Option<usize>) -> InMemoryBookingFixture {
    let starts_at = sample_starts_at();
    let t1 = TicketDto {
        id: "tkt_demo_01".to_owned(),
        booking_id: "bkg_demo_01".to_owned(),
        movie_id: "mov_demo_01".to_owned(),
        movie_title: "Godzilla Trừ Không".to_owned(),
        room_id: "rm_demo_01".to_owned(),
        room_name: "Room A".to_owned(),
        showtime_id: "shw_demo_01".to_owned(),
        starts_at,
        seat_id: "seat_a1".to_owned(),
        seat_label: "A1".to_owned(),
        status: TicketStatus::Unused,
        qr_text: build_qr_payload("tkt_demo_01", 101),
        qr_image_url: build_qr_image_url("https://medi-cine.local", "tkt_demo_01"),
        used_at: None,
    };
    let t2 = TicketDto {
        id: "tkt_demo_02".to_owned(),
        seat_id: "seat_a2".to_owned(),
        seat_label: "A2".to_owned(),
        qr_text: build_qr_payload("tkt_demo_02", 102),
        qr_image_url: build_qr_image_url("https://medi-cine.local", "tkt_demo_02"),
        ..t1.clone()
    };

    InMemoryBookingFixture {
        booking_id: 10,
        booking_public_id: "bkg_demo_01".to_owned(),
        owner_user_id: 1,
        paid_verified: true,
        issuance_status: "PENDING".to_owned(),
        seat_items: vec![(101, t1), (102, t2)],
        issued_item_ids: Vec::new(),
        fail_after_writes,
    }
}

fn state_with_be06_fixtures(
    ticket_store: Arc<InMemoryTicketStore>,
    admission_store: Arc<InMemoryAdmissionStore>,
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
        .with_tickets(ticket_store)
        .with_admission(admission_store)
}

fn sample_admission_store() -> Arc<InMemoryAdmissionStore> {
    let starts_at = sample_starts_at();
    let showtime = ShowtimeDto {
        id: "shw_demo_01".to_owned(),
        version: 1,
        ends_at: starts_at + Duration::minutes(120),
        cleaning_minutes: 15,
        occupied_until: starts_at + Duration::minutes(135),
        format: "2D".to_owned(),
        layout_version: 1,
        cancellation_status: "NONE".to_owned(),
        movie_id: "mov_demo_01".to_owned(),
        movie_title: "Night Runner".to_owned(),
        room_id: "rm_demo_01".to_owned(),
        room_name: "Room A".to_owned(),
        starts_at,
        pricing_category: "WEEKDAY".to_owned(),
        status: "ACTIVE".to_owned(),
    };

    let ticket = InMemoryTicketRecord {
        qr_code: build_qr_payload("tkt_demo_01", 101),
        ctx: TicketEligibilityContext {
            ticket_lookup: TicketLookupDto {
                ticket_id: "tkt_demo_01".to_owned(),
                movie_title: "Godzilla Trừ Không".to_owned(),
                room_name: "Room A".to_owned(),
                showtime_id: "shw_demo_01".to_owned(),
                starts_at,
                seat_label: "A1".to_owned(),
                status: TicketStatus::Unused,
            },
            used_at: None,
            booking_paid_verified: true,
            showtime_status: "ACTIVE".to_owned(),
            showtime_cancellation_status: "NONE".to_owned(),
        },
    };

    Arc::new(InMemoryAdmissionStore::new(vec![showtime], vec![ticket]))
}

#[tokio::test]
async fn uc05_ticket_retry_after_partial_write_and_binary_downloads() {
    // SC-X-TICKET-RETRY: first issuance fails after 1st seat; retry completes 2nd seat cleanly.
    let ticket_store = Arc::new(InMemoryTicketStore::new(vec![
        build_two_seat_ticket_fixture(Some(1)),
    ]));
    let admission_store = sample_admission_store();
    let clock = Arc::new(FixedClock::new(sample_starts_at() - Duration::minutes(20)));
    let app = http::router(state_with_be06_fixtures(
        ticket_store.clone(),
        admission_store,
        clock,
    ));

    // Before issuance -> 202 Accepted (PENDING), Retry-After header, no QR code
    let pending_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/bookings/bkg_demo_01/tickets")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pending_resp.status(), StatusCode::ACCEPTED);
    assert_eq!(
        pending_resp.headers().get(header::RETRY_AFTER).unwrap(),
        "3"
    );
    let pending: TicketPendingDto = common::read_json(pending_resp).await;
    assert_eq!(pending.ticket_issuance_status, "PENDING");

    // 1st attempt fails mid-way after writing 1 ticket
    let first_try = ticket_store.issue_tickets_for_booking(10).await;
    assert!(first_try.is_err());

    // Partial write must NOT expose a premature ticket or QR
    let retrying_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/bookings/bkg_demo_01/tickets")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(retrying_resp.status(), StatusCode::ACCEPTED);
    let retrying: TicketPendingDto = common::read_json(retrying_resp).await;
    assert_eq!(retrying.ticket_issuance_status, "RETRYING");

    // Retry succeeds and yields exactly 1 ticket per booked seat (2 total, no duplicates)
    let report = ticket_store
        .issue_tickets_for_booking(10)
        .await
        .expect("Retry should complete issuance");
    assert!(report.ready);
    assert_eq!(report.expected_seats, 2);
    assert_eq!(report.issued_tickets, 2);

    // Now listBookingTickets returns 200 with 2 tickets and nextCursor=null
    let ready_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/bookings/bkg_demo_01/tickets")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ready_resp.status(), StatusCode::OK);
    let page: Page<TicketDto> = common::read_json(ready_resp).await;
    assert_eq!(page.items.len(), 2);
    assert!(page.next_cursor.is_none());

    // downloadTicket returns valid PDF with no-store and attachment disposition
    let pdf_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/tickets/tkt_demo_01/download")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pdf_resp.status(), StatusCode::OK);
    assert_eq!(
        pdf_resp.headers().get(header::CONTENT_TYPE).unwrap(),
        "application/pdf"
    );
    assert_eq!(
        pdf_resp.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    assert_eq!(
        pdf_resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
        "attachment; filename=\"ve-medi-cine-A1-tktdemo0.pdf\""
    );
    let pdf_bytes = pdf_resp.into_body().collect().await.unwrap().to_bytes();
    assert!(pdf_bytes.starts_with(b"%PDF-1.4\n"));

    // getTicketQrImage returns valid PNG with no-store
    let qr_resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/tickets/tkt_demo_01/qr")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::CUSTOMER_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(qr_resp.status(), StatusCode::OK);
    assert_eq!(
        qr_resp.headers().get(header::CONTENT_TYPE).unwrap(),
        "image/png"
    );
    assert_eq!(
        qr_resp.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    let png_bytes = qr_resp.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&png_bytes[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
}

#[tokio::test]
async fn uc05_foreign_owner_and_admin_cannot_access_customer_tickets() {
    // SC-X-FOREIGN-TICKET
    let ticket_store = Arc::new(InMemoryTicketStore::new(vec![
        build_two_seat_ticket_fixture(None),
    ]));
    ticket_store.issue_tickets_for_booking(10).await.unwrap();

    let app = http::router(state_with_be06_fixtures(
        ticket_store,
        sample_admission_store(),
        Arc::new(FixedClock::new(sample_starts_at())),
    ));

    for uri in [
        "/api/v1/bookings/bkg_demo_01/tickets",
        "/api/v1/tickets/tkt_demo_01",
        "/api/v1/tickets/tkt_demo_01/download",
        "/api/v1/tickets/tkt_demo_01/qr",
    ] {
        // Different customer -> 404 RESOURCE_NOT_FOUND
        let foreign = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {FOREIGN_CUSTOMER_TOKEN}"),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(foreign.status(), StatusCode::NOT_FOUND, "uri={uri}");

        // ADMIN does NOT inherit customer ticket endpoints -> 403 FORBIDDEN
        let admin = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", common::ADMIN_TOKEN),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(admin.status(), StatusCode::FORBIDDEN, "uri={uri}");
    }
}

#[tokio::test]
async fn uc19_manual_lookup_is_read_only_and_validates_format() {
    // SC-U19-B02, SC-U19-A01, SC-U19-A02, SC-X-LOOKUP-NO-ADMISSION
    let admission_store = sample_admission_store();
    let app = http::router(state_with_be06_fixtures(
        Arc::new(InMemoryTicketStore::default()),
        admission_store.clone(),
        Arc::new(FixedClock::new(sample_starts_at())),
    ));

    // Valid lookup repeated twice by Staff
    for _ in 0..2 {
        let ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/staff/ticket-lookups")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(
                        header::AUTHORIZATION,
                        format!("Bearer {}", common::STAFF_TOKEN),
                    )
                    .body(Body::from(r#"{"ticketIdentifier":"tkt_demo_01"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        let lookup: TicketLookupDto = common::read_json(ok).await;
        assert_eq!(lookup.ticket_id, "tkt_demo_01");
        assert_eq!(lookup.status, TicketStatus::Unused);
    }
    assert_eq!(admission_store.admission_count(), 0);

    // Malformed identifier -> 422
    let bad = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/ticket-lookups")
                .header(header::CONTENT_TYPE, "application/json")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(r#"{"ticketIdentifier":"bad id!"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Unknown identifier -> 404 TICKET_NOT_FOUND
    let missing = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/ticket-lookups")
                .header(header::CONTENT_TYPE, "application/json")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::ADMIN_TOKEN),
                )
                .body(Body::from(r#"{"ticketIdentifier":"tkt_missing_99"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    let err: ErrorBody = common::read_json(missing).await;
    assert_eq!(err.code, "TICKET_NOT_FOUND");
}

#[tokio::test]
async fn uc12_admission_window_boundaries_and_idempotent_retry() {
    // SC-X-WINDOW + SC-X-CHECKIN-RETRY
    let starts_at = sample_starts_at();
    let clock = Arc::new(FixedClock::new(
        starts_at - Duration::minutes(30) - Duration::seconds(1),
    ));
    let admission_store = sample_admission_store();
    let app = http::router(state_with_be06_fixtures(
        Arc::new(InMemoryTicketStore::default()),
        admission_store.clone(),
        clock.clone(),
    ));

    let showtimes = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/staff/showtimes")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(showtimes.status(), StatusCode::OK);
    let showtimes: serde_json::Value = common::read_json(showtimes).await;
    assert_eq!(showtimes["items"][0]["movieTitle"], "Night Runner");
    assert_eq!(showtimes["items"][0]["roomName"], "Room A");

    // 1 second before lower bound -> preview INVALID OUTSIDE_WINDOW, confirm 409
    let early_preview = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admission-validations")
                .header(header::CONTENT_TYPE, "application/json")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(early_preview.status(), StatusCode::OK);
    let prev: AdmissionPreviewDto = common::read_json(early_preview).await;
    assert_eq!(prev.result, AdmissionPreviewResult::Invalid);
    assert_eq!(prev.reason, AdmissionReason::OutsideWindow);

    // Exact upper bound (startsAt + 15m) is EXCLUSIVE -> 409 OUTSIDE_ADMISSION_WINDOW
    clock.set(starts_at + Duration::minutes(15));
    let late_confirm = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "checkin_key_upper_bound_01")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"attemptId":"att_demo_01","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(late_confirm.status(), StatusCode::CONFLICT);
    let late_err: ErrorBody = common::read_json(late_confirm).await;
    assert_eq!(late_err.code, "OUTSIDE_ADMISSION_WINDOW");

    // Exact lower bound (startsAt - 30m) is INCLUSIVE -> 201 Created
    clock.set(starts_at - Duration::minutes(30));
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "checkin_key_valid_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"attemptId":"att_demo_01","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let adm1: AdmissionDto = common::read_json(created).await;
    assert_eq!(adm1.status, "RECORDED");

    // Exact same Idempotency-Key replay -> 200 OK with Idempotency-Replayed: true
    let replayed = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "checkin_key_valid_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"attemptId":"att_demo_01","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replayed.status(), StatusCode::OK);
    assert_eq!(
        replayed.headers().get("idempotency-replayed").unwrap(),
        "true"
    );
    let adm2: AdmissionDto = common::read_json(replayed).await;
    assert_eq!(adm2.id, adm1.id);

    // New Idempotency-Key with same actor + attemptId -> 200 OK domain reuse
    let attempt_replay = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "checkin_key_new_retry_02")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"attemptId":"att_demo_01","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(attempt_replay.status(), StatusCode::OK);
    let adm3: AdmissionDto = common::read_json(attempt_replay).await;
    assert_eq!(adm3.id, adm1.id);
    assert_eq!(admission_store.admission_count(), 1);
}

#[tokio::test]
async fn uc12_concurrent_confirmations_and_cancel_race() {
    // SC-X-PREVIEW-RACE: two competing attempts after VALID preview -> only 1 succeeds
    let starts_at = sample_starts_at();
    let clock = Arc::new(FixedClock::new(starts_at - Duration::minutes(5)));
    let admission_store = sample_admission_store();
    let app = http::router(state_with_be06_fixtures(
        Arc::new(InMemoryTicketStore::default()),
        admission_store.clone(),
        clock.clone(),
    ));

    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/staff/admissions")
        .header(header::CONTENT_TYPE, "application/json")
        .header("Idempotency-Key", "race_key_staff_0001")
        .header(
            header::AUTHORIZATION,
            format!("Bearer {}", common::STAFF_TOKEN),
        )
        .body(Body::from(
            r#"{"attemptId":"att_race_01","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
        ))
        .unwrap();
    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/staff/admissions")
        .header(header::CONTENT_TYPE, "application/json")
        .header("Idempotency-Key", "race_key_admin_0002")
        .header(
            header::AUTHORIZATION,
            format!("Bearer {}", common::ADMIN_TOKEN),
        )
        .body(Body::from(
            r#"{"attemptId":"att_race_02","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
        ))
        .unwrap();

    let (r1, r2) = tokio::join!(app.clone().oneshot(req1), app.clone().oneshot(req2));
    let mut statuses = [r1.unwrap().status(), r2.unwrap().status()];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::CREATED, StatusCode::CONFLICT]);
    assert_eq!(admission_store.admission_count(), 1);

    // SC-X-CANCEL-RACE: preview VALID, then showtime cancelled before confirm -> 409 blocked
    let cancel_store = sample_admission_store();
    let cancel_app = http::router(state_with_be06_fixtures(
        Arc::new(InMemoryTicketStore::default()),
        cancel_store.clone(),
        clock,
    ));

    let preview_ok = cancel_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admission-validations")
                .header(header::CONTENT_TYPE, "application/json")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let p: AdmissionPreviewDto = common::read_json(preview_ok).await;
    assert_eq!(p.result, AdmissionPreviewResult::Valid);

    // Cancellation wins the race
    cancel_store.cancel_showtime("shw_demo_01");

    let blocked = cancel_app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "cancel_race_key_0001")
                .header(
                    header::AUTHORIZATION,
                    format!("Bearer {}", common::STAFF_TOKEN),
                )
                .body(Body::from(
                    r#"{"attemptId":"att_cancel_01","showtimeId":"shw_demo_01","ticketIdentifier":"tkt_demo_01"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(blocked.status(), StatusCode::CONFLICT);
    assert_eq!(cancel_store.admission_count(), 0);
}

#[tokio::test]
#[ignore = "Requires running PostgreSQL with migrations 001-015 and seeds 001-002 applied"]
async fn be06_end_to_end_on_real_postgres_seed() {
    use sqlx::Row;

    let pool = common::connect_test_db().await;

    // Fetch seeded Booking 2 (SUCCESS), Ticket 1 (UNUSED), and Showtime 1
    let row = sqlx::query(
        r#"
        SELECT
            b.public_id  AS booking_id,
            t.public_id  AS ticket_id,
            sh.public_id AS showtime_id,
            sh.start_time
        FROM tickets t
        JOIN booking_items bi  ON bi.id = t.booking_item_id
        JOIN bookings b        ON b.id  = bi.booking_id
        JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
        JOIN showtimes sh      ON sh.id = ss.showtime_id
        WHERE t.id = 1
        "#,
    )
    .fetch_one(&pool)
    .await
    .expect("Seeded ticket id=1 must exist");

    let booking_id: Uuid = row.try_get("booking_id").unwrap();
    let ticket_id: Uuid = row.try_get("ticket_id").unwrap();
    let showtime_id: Uuid = row.try_get("showtime_id").unwrap();
    let starts_at: DateTime<Utc> = row.try_get("start_time").unwrap();

    // Ensure clean starting state for ticket id=1
    sqlx::query("DELETE FROM ticket_scans WHERE ticket_id = 1")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM idempotency_keys WHERE operation_id = 'confirmAdmission'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE tickets SET status = 'UNUSED', used_at = NULL WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();

    let customer_token = common::insert_test_session(&pool, 1).await;
    let staff_token = common::insert_test_session(&pool, 2).await;

    // Set server clock inside [starts_at - 30m, starts_at + 15m)
    let clock = Arc::new(FixedClock::new(starts_at - Duration::minutes(10)));
    let state = AppState::new(pool.clone()).with_clock(clock);

    // 1. JOB-TICKET-ISSUE idempotent run on seeded SUCCESS booking id=2
    let issuance = state
        .tickets
        .issue_tickets_for_booking(2)
        .await
        .expect("Idempotent issuance should succeed");
    assert!(issuance.ready);
    assert_eq!(issuance.expected_seats, 1);
    assert_eq!(issuance.issued_tickets, 1);

    let app = http::router(state);

    // 2. UC05: Customer reads ticket list, detail, PDF, and QR PNG via real PgTicketStore
    let list_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/bookings/{booking_id}/tickets"))
                .header(header::AUTHORIZATION, format!("Bearer {customer_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let page: Page<TicketDto> = common::read_json(list_resp).await;
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].id, ticket_id.to_string());

    let pdf_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/tickets/{ticket_id}/download"))
                .header(header::AUTHORIZATION, format!("Bearer {customer_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pdf_resp.status(), StatusCode::OK);
    let pdf_bytes = pdf_resp.into_body().collect().await.unwrap().to_bytes();
    assert!(pdf_bytes.starts_with(b"%PDF-1.4\n"));

    let qr_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/tickets/{ticket_id}/qr"))
                .header(header::AUTHORIZATION, format!("Bearer {customer_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(qr_resp.status(), StatusCode::OK);
    let png_bytes = qr_resp.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&png_bytes[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);

    // 3. UC19: Staff read-only lookup via real PgAdmissionStore
    let lookup_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/ticket-lookups")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {staff_token}"))
                .body(Body::from(format!(
                    r#"{{"ticketIdentifier":"{ticket_id}"}}"#
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lookup_resp.status(), StatusCode::OK);
    let lookup: TicketLookupDto = common::read_json(lookup_resp).await;
    assert_eq!(lookup.status, TicketStatus::Unused);

    // 4. UC12: Preview -> VALID, Confirm -> 201, Replay -> 200, Duplicate -> 409
    let preview_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admission-validations")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {staff_token}"))
                .body(Body::from(format!(
                    r#"{{"showtimeId":"{showtime_id}","ticketIdentifier":"{ticket_id}"}}"#
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(preview_resp.status(), StatusCode::OK);
    let preview: AdmissionPreviewDto = common::read_json(preview_resp).await;
    assert_eq!(preview.result, AdmissionPreviewResult::Valid);

    let confirm_body = format!(
        r#"{{"attemptId":"att_pg_seed_01","showtimeId":"{showtime_id}","ticketIdentifier":"{ticket_id}"}}"#
    );
    let confirm_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pg_seed_checkin_key_0001")
                .header(header::AUTHORIZATION, format!("Bearer {staff_token}"))
                .body(Body::from(confirm_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(confirm_resp.status(), StatusCode::CREATED);
    let adm1: AdmissionDto = common::read_json(confirm_resp).await;

    let replay_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pg_seed_checkin_key_0001")
                .header(header::AUTHORIZATION, format!("Bearer {staff_token}"))
                .body(Body::from(confirm_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay_resp.status(), StatusCode::OK);
    assert_eq!(
        replay_resp.headers().get("idempotency-replayed").unwrap(),
        "true"
    );
    let adm2: AdmissionDto = common::read_json(replay_resp).await;
    assert_eq!(adm2.id, adm1.id);

    let second_attempt = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/staff/admissions")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Idempotency-Key", "pg_seed_checkin_key_0002")
                .header(header::AUTHORIZATION, format!("Bearer {staff_token}"))
                .body(Body::from(format!(
                    r#"{{"attemptId":"att_pg_seed_02","showtimeId":"{showtime_id}","ticketIdentifier":"{ticket_id}"}}"#
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(second_attempt.status(), StatusCode::CONFLICT);
    let err: ErrorBody = common::read_json(second_attempt).await;
    assert_eq!(err.code, "TICKET_ALREADY_USED");

    // Clean up test mutations so seeded DB stays pristine
    sqlx::query("DELETE FROM ticket_scans WHERE ticket_id = 1")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM idempotency_keys WHERE operation_id = 'confirmAdmission'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "DELETE FROM outbox_events WHERE event_type = 'EVT-TICKETS-ISSUED' AND aggregate_id = 2",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE tickets SET status = 'UNUSED', used_at = NULL WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM sessions WHERE token_hash IN ($1, $2)")
        .bind(medi_cine_backend::http::auth::hash_session_token(
            &customer_token,
        ))
        .bind(medi_cine_backend::http::auth::hash_session_token(
            &staff_token,
        ))
        .execute(&pool)
        .await
        .unwrap();
}
