use std::sync::Arc;

use axum::{
    Router,
    body::Body,
    http::{Method, Request, StatusCode},
};
use chrono::{DateTime, TimeDelta, Utc};
use hmac::{Hmac, KeyInit, Mac};
use http_body_util::BodyExt;
use medi_cine_backend::{
    clock::FixedClock,
    http::{router, v1::tickets::PgTicketStore},
    infrastructure::payment::PaymentProvider,
    jobs::hold_expiry,
    state::AppState,
};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::{Connection, PgConnection, PgPool};
use tower::ServiceExt;

const OWNER: &str = "usr_demo_01";
const OTHER: &str = "usr_demo_02";
// TEST / DEMO SIMULATION. This merchant and key are synthetic and never read by the server.
const MERCHANT: &str = "SIMULATED";
const SECRET: &str = "medicine-be05-fixture-hmac";

struct Fixture {
    app: Router,
    clock: FixedClock,
    initial: DateTime<Utc>,
    showtime: String,
    seats: [String; 2],
}

impl Fixture {
    async fn new(pool: &PgPool) -> Self {
        let initial = "2026-11-20T10:00:00Z".parse().unwrap();
        let clock = FixedClock::new(initial);
        let app = router(
            AppState::new(pool.clone())
                .with_clock(Arc::new(clock.clone()))
                .with_payment_provider(PaymentProvider::simulation(MERCHANT, SECRET)),
        );
        let (showtime, first, second) = sqlx::query_as(
            "SELECT be02_demo.id('shw_demo_01')::text, be02_demo.id('seat_a01')::text,
                    be02_demo.id('seat_a02')::text",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        Self {
            app,
            clock,
            initial,
            showtime,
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
    ) -> (StatusCode, Value) {
        let token = actor.map(|actor| format!("be02-test-session:{actor}"));
        request(&self.app, method, path, token.as_deref(), key, body).await
    }
}

async fn request(
    app: &Router,
    method: Method,
    path: &str,
    token: Option<&str>,
    key: Option<&str>,
    body: Value,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"));
    if let Some(token) = token {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    if let Some(key) = key {
        request = request.header("idempotency-key", key);
    }
    let body = if body.is_null() {
        Body::empty()
    } else {
        request = request.header("content-type", "application/json");
        Body::from(body.to_string())
    };
    let result = app
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = result.status();
    let bytes = result.into_body().collect().await.unwrap().to_bytes();
    let response = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, response)
}

impl Fixture {
    async fn hold(&self, actor: &str, key: &str, seats: &[String]) -> (StatusCode, Value) {
        self.request(
            Method::POST,
            "/seat-holds",
            Some(actor),
            Some(key),
            json!({"showtimeId": self.showtime, "seatIds": seats}),
        )
        .await
    }

    async fn quote(&self, hold: &str, code: Option<&str>, key: &str) -> (StatusCode, Value) {
        self.request(
            Method::POST,
            &format!("/seat-holds/{hold}/quotes"),
            Some(OWNER),
            Some(key),
            json!({"promotionCode": code}),
        )
        .await
    }

    async fn booking(&self, hold: &str, quote: &str, key: &str) -> (StatusCode, Value) {
        self.request(
            Method::POST,
            "/bookings",
            Some(OWNER),
            Some(key),
            json!({"holdId": hold, "quoteId": quote}),
        )
        .await
    }

    async fn payment(&self, booking: &str, key: &str) -> (StatusCode, Value) {
        self.request(
            Method::POST,
            &format!("/bookings/{booking}/payments"),
            Some(OWNER),
            Some(key),
            json!({}),
        )
        .await
    }

    async fn callback(&self, payload: &str) -> Value {
        let result = self
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/integrations/payments/gateway/webhook")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_owned()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(result.status(), StatusCode::OK);
        serde_json::from_slice(&result.into_body().collect().await.unwrap().to_bytes()).unwrap()
    }

    async fn quoted_hold(&self, promotion: Option<&str>) -> (Value, Value) {
        let (status, hold) = self.hold(OWNER, "pending_seats_0001", &self.seats).await;
        assert_eq!(status, StatusCode::CREATED, "{hold}");
        let (status, quote) = self.quote(id(&hold), promotion, "pending_quote_0001").await;
        assert_eq!(status, StatusCode::CREATED, "{quote}");
        (hold, quote)
    }

    async fn pending(&self) -> (Value, Value, Value) {
        let (hold, quote) = self.quoted_hold(Some("DEMO10")).await;
        assert_eq!(quote["total"], 190_000);
        let (status, booking) = self
            .booking(id(&hold), id(&quote), "pending_booking_0001")
            .await;
        assert_eq!(status, StatusCode::CREATED, "{booking}");
        assert_eq!(booking["status"], "PENDING");
        assert_eq!(booking["paymentStatus"], Value::Null);
        let (status, payment) = self.payment(id(&booking), "pending_payment_0001").await;
        assert_eq!(status, StatusCode::CREATED, "{payment}");
        assert_eq!(payment["status"], "PENDING");
        assert_eq!(payment["sessionStatus"], "READY");
        assert!(
            payment["checkoutUrl"]
                .as_str()
                .unwrap()
                .contains(".invalid/SIMULATION/")
        );
        (hold, booking, payment)
    }
}

fn id(response: &Value) -> &str {
    response["id"].as_str().unwrap()
}

fn test_database_url(pool: &PgPool) -> url::Url {
    let mut url = url::Url::parse(&std::env::var("DATABASE_URL").unwrap()).unwrap();
    url.set_path(pool.connect_options().get_database().unwrap());
    url
}

fn approve_refund_cli(pool: &PgPool, refund: uuid::Uuid, token: &str) -> std::process::Output {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    let mut child = Command::new(env!("CARGO_BIN_EXE_medi-cine-backend"))
        .args(["approve-refund", &refund.to_string()])
        .env("DATABASE_URL", test_database_url(pool).as_str())
        .env_remove("MOCK_GATEWAY_BASE_URL")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(child.stdin.take().unwrap(), "{token}").unwrap();
    child.wait_with_output().unwrap()
}

async fn reference(pool: &PgPool, payment: &Value) -> String {
    sqlx::query_scalar(
        "SELECT transaction_ref FROM payments WHERE public_id::text=$1 AND gateway='SIMULATION'",
    )
    .bind(id(payment))
    .fetch_one(pool)
    .await
    .unwrap()
}

fn signed_callback(
    merchant: &str,
    reference: &str,
    amount: i64,
    response: &str,
    status: &str,
) -> String {
    let mut fields = std::collections::BTreeMap::from([
        ("accountId", merchant.to_owned()),
        ("amount", amount.to_string()),
        ("providerRef", reference.to_owned()),
        ("responseCode", response.to_owned()),
        ("statusCode", status.to_owned()),
        ("transactionId", "42".to_owned()),
    ]);
    let content = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(&fields)
        .finish();
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(content.as_bytes());
    fields.insert("signature", hex::encode(mac.finalize().into_bytes()));
    let mut body = serde_json::to_value(fields).unwrap();
    body["amount"] = amount.into();
    body.to_string()
}

async fn history_booking(fixture: &Fixture, seat: &str, name: &str) -> Value {
    let (status, hold) = fixture
        .hold(OWNER, &format!("uc11_hold_{name}"), &[seat.to_owned()])
        .await;
    assert_eq!(status, StatusCode::CREATED, "{hold}");
    let (status, quote) = fixture
        .quote(id(&hold), None, &format!("uc11_quote_{name}"))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{quote}");
    let (status, booking) = fixture
        .booking(id(&hold), id(&quote), &format!("uc11_booking_{name}"))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{booking}");
    booking
}

async fn history_read(fixture: &Fixture, path: &str, actor: Option<&str>) -> (StatusCode, Value) {
    fixture
        .request(Method::GET, path, actor, None, Value::Null)
        .await
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn uc11_history_pages_current_states_and_immutable_snapshots(pool: PgPool) {
    // This pagination fixture creates two concurrent bookings for the same owner on one showtime.
    sqlx::query(
        "UPDATE system_settings SET value = '5'::jsonb
         WHERE key IN ('max_active_holds_per_showtime_per_customer', 'max_active_holds_per_customer')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let fixture = Fixture::new(&pool).await;
    let list = "/me/bookings";
    let owner = Some(OWNER);
    let empty = json!({"items": [], "nextCursor": null});
    assert_eq!(
        history_read(&fixture, list, owner).await,
        (StatusCode::OK, empty.clone())
    );

    let confirmed = history_booking(&fixture, &fixture.seats[0], "confirmed").await;
    let expiring = history_booking(&fixture, &fixture.seats[1], "expired").await;
    assert_eq!(confirmed["createdAt"], expiring["createdAt"]);
    let (status, paid) = fixture
        .payment(id(&confirmed), "uc11_payment_confirmed")
        .await;
    assert_eq!(status, StatusCode::CREATED, "{paid}");
    let payment_ref = reference(&pool, &paid).await;
    let amount = confirmed["quoteSnapshot"]["total"].as_i64().unwrap();
    assert_eq!(
        fixture
            .callback(&signed_callback(MERCHANT, &payment_ref, amount, "00", "00"))
            .await["RspCode"],
        "00"
    );

    let deadline = expiring["expiresAt"].as_str().unwrap().parse().unwrap();
    fixture.clock.set(deadline);
    let expiring_path = format!("/bookings/{}", id(&expiring));
    let (status, at_deadline) = history_read(&fixture, &expiring_path, owner).await;
    assert_eq!(status, StatusCode::OK, "{at_deadline}");
    assert_eq!(at_deadline["status"], "PENDING");
    assert_eq!(at_deadline["remainingSeconds"], 0);
    let (status, still_pending) =
        history_read(&fixture, "/me/bookings?status=PENDING", owner).await;
    assert_eq!(status, StatusCode::OK, "{still_pending}");
    assert_eq!(still_pending["items"][0]["id"], expiring["id"]);
    assert!(
        medi_cine_backend::jobs::hold_expiry::run_once(&pool, deadline)
            .await
            .unwrap(),
        "reads must leave expiry to the job"
    );

    let (status, first) = history_read(&fixture, "/me/bookings?limit=1", owner).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let cursor = first["nextCursor"].as_str().unwrap();
    let mut expected = [id(&confirmed), id(&expiring)];
    expected.sort_unstable_by(|left, right| right.cmp(left));
    assert_eq!(first["items"].as_array().unwrap().len(), 1);
    assert_eq!(first["items"][0]["id"], expected[0]);
    for (path, actor) in [
        (format!("{list}?cursor={cursor}"), Some(OTHER)),
        (format!("{list}?cursor={cursor}&status=PENDING"), owner),
    ] {
        let (status, body) = history_read(&fixture, &path, actor).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(body["code"], "INVALID_CURSOR");
    }

    fixture.clock.set(deadline + TimeDelta::seconds(1));
    let unknown = history_booking(&fixture, &fixture.seats[1], "unknown").await;
    let (status, initiated) = fixture.payment(id(&unknown), "uc11_payment_unknown").await;
    assert_eq!(status, StatusCode::CREATED, "{initiated}");
    let (status, second) = history_read(
        &fixture,
        &format!("/me/bookings?limit=1&cursor={cursor}"),
        owner,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{second}");
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    assert_eq!(second["items"][0]["id"], expected[1]);
    assert_eq!(second["nextCursor"], Value::Null);
    let (status, refresh) = history_read(&fixture, list, owner).await;
    assert_eq!(status, StatusCode::OK, "{refresh}");
    assert_eq!(refresh["items"].as_array().unwrap().len(), 3);
    assert_eq!(refresh["items"][0]["id"], unknown["id"]);

    sqlx::query("UPDATE price_rules SET price = price + 1000, version = version + 1")
        .execute(&pool)
        .await
        .unwrap();
    let expected_states = [
        (
            &confirmed,
            "SUCCESS",
            json!("SUCCESS"),
            json!("SUCCESS"),
            "PENDING",
            Value::Null,
        ),
        (
            &expiring,
            "EXPIRED",
            Value::Null,
            Value::Null,
            "NOT_REQUESTED",
            json!("HOLD_EXPIRED"),
        ),
        (
            &unknown,
            "PENDING",
            json!("PENDING"),
            json!("UNKNOWN"),
            "NOT_REQUESTED",
            Value::Null,
        ),
    ];
    for (booking, state, payment, outcome, issuance, reason) in expected_states {
        let path = format!("/bookings/{}", id(booking));
        let (status, detail) = history_read(&fixture, &path, owner).await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        assert_eq!(detail["quoteSnapshot"], booking["quoteSnapshot"]);
        assert_eq!(detail["expiresAt"], booking["expiresAt"]);
        assert_eq!(detail["status"], state);
        assert_eq!(detail["paymentStatus"], payment);
        assert_eq!(detail["paymentProviderOutcome"], outcome);
        assert_eq!(detail["ticketIssuanceStatus"], issuance);
        assert_eq!(detail["failureReason"], reason);
        let (status, filtered) =
            history_read(&fixture, &format!("/me/bookings?status={state}"), owner).await;
        assert_eq!(status, StatusCode::OK, "{filtered}");
        assert_eq!(filtered, json!({"items": [detail], "nextCursor": null}));
    }
    assert_eq!(
        history_read(&fixture, "/me/bookings?status=FAILED", owner).await,
        (StatusCode::OK, empty)
    );

    let ticket_store = PgTicketStore::new(pool.clone(), "https://medi-cine.example.invalid".into());
    assert_eq!(
        ticket_store
            .process_payment_confirmed_outbox(10)
            .await
            .unwrap(),
        1
    );
    let (status, detail) =
        history_read(&fixture, &format!("/bookings/{}", id(&confirmed)), owner).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["ticketIssuanceStatus"], "READY");
    let expired_tickets: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM tickets t JOIN booking_items bi ON bi.id = t.booking_item_id
         JOIN bookings b ON b.id = bi.booking_id WHERE b.public_id::text = $1",
    )
    .bind(id(&expiring))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(expired_tickets, 0);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn uc11_history_conceals_foreign_bookings_and_validates_auth_and_queries(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let booking = history_booking(&fixture, &fixture.seats[0], "private").await;
    let path = format!("/bookings/{}", id(&booking));
    let list = "/me/bookings";
    let (status, mut foreign) = history_read(&fixture, &path, Some(OTHER)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(foreign["code"], "RESOURCE_NOT_FOUND");
    let (status, mut missing) = history_read(
        &fixture,
        &format!("/bookings/{}", uuid::Uuid::new_v4()),
        Some(OTHER),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Each request has its own trace ID.
    foreign
        .as_object_mut()
        .unwrap()
        .remove("requestId")
        .unwrap();
    missing
        .as_object_mut()
        .unwrap()
        .remove("requestId")
        .unwrap();
    assert_eq!(foreign, missing);
    assert_eq!(
        history_read(&fixture, list, Some(OTHER)).await,
        (StatusCode::OK, json!({"items": [], "nextCursor": null}))
    );

    for (query, code) in [
        ("status=CONFIRMED", "INVALID_QUERY"),
        ("status=PENDING&status=EXPIRED", "INVALID_QUERY"),
        ("ownerId=usr_demo_01", "INVALID_QUERY"),
        ("limit=0", "INVALID_QUERY"),
        ("cursor=garbage", "INVALID_CURSOR"),
    ] {
        let (status, body) = history_read(&fixture, &format!("{list}?{query}"), Some(OWNER)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(body["code"], code);
    }
    for path in [list, path.as_str()] {
        let (status, body) = history_read(&fixture, path, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
        assert_eq!(body["code"], "AUTH_REQUIRED");
    }
    sqlx::query("UPDATE sessions SET created_at = $1 - interval '1 hour', expires_at = $1")
        .bind(fixture.initial)
        .execute(&pool)
        .await
        .unwrap();
    for path in [list, path.as_str()] {
        let (status, body) = history_read(&fixture, path, Some(OWNER)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
        assert_eq!(body["code"], "AUTH_REQUIRED");
    }
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn uc11_production_router_reads_history_and_reports_database_outage(pool: PgPool) {
    let mut fixture = Fixture::new(&pool).await;
    let booking = history_booking(&fixture, &fixture.seats[0], "production").await;
    fixture.app = medi_cine_backend::bootstrap::router::router(pool.clone(), TimeDelta::hours(8));
    let detail = format!("/bookings/{}", id(&booking));
    let routes = ["/me/bookings", detail.as_str()];

    let (status, page) = history_read(&fixture, routes[0], Some(OWNER)).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["items"][0]["id"], booking["id"]);
    let (status, body) = history_read(&fixture, routes[1], Some(OWNER)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["quoteSnapshot"], booking["quoteSnapshot"]);
    for path in routes {
        let (status, body) = history_read(&fixture, path, Some("adm_user_01")).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        assert_eq!(body["code"], "ROLE_FORBIDDEN");
    }

    pool.close().await;
    for path in routes {
        let (status, body) = history_read(&fixture, path, Some(OWNER)).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
        assert_eq!(body["code"], "SERVICE_UNAVAILABLE");
    }

    let recovered_pool = PgPool::connect_with(pool.connect_options().as_ref().clone())
        .await
        .unwrap();
    fixture.app =
        medi_cine_backend::bootstrap::router::router(recovered_pool.clone(), TimeDelta::hours(8));
    let (status, recovered) = history_read(&fixture, &detail, Some(OWNER)).await;
    assert_eq!(status, StatusCode::OK, "{recovered}");
    for field in [
        "id",
        "status",
        "quoteSnapshot",
        "expiresAt",
        "failureReason",
    ] {
        assert_eq!(recovered[field], body[field], "{field}");
    }
    recovered_pool.close().await;
}

const IPN_SHOWTIME_LOCK_QUERY: &str =
    "SELECT status FROM showtimes WHERE id = $1 FOR NO KEY UPDATE";

async fn wait_for_blocked_query(pool: &PgPool, query_pattern: &str) {
    use std::time::Duration;

    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let blocked: bool = sqlx::query_scalar(
                "SELECT EXISTS (
                    SELECT FROM pg_stat_activity
                    WHERE datname=current_database() AND wait_event_type='Lock'
                      AND query LIKE $1
                 )",
            )
            .bind(query_pattern)
            .fetch_one(pool)
            .await
            .unwrap();
            if blocked {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("Query never reached the expected lock: {query_pattern}"));
}

async fn assert_late_ipn_keeps_booking_closed(pool: &PgPool, booking: &Value, callback: &str) {
    let verified: bool = sqlx::query_scalar(
        "SELECT b.status='EXPIRED' AND p.status='EXPIRED' AND p.provider_outcome='SUCCESS'
             AND p.verification_status='VERIFIED' AND p.reconciliation_status='REQUIRED'
             AND p.refund_status='AWAITING_APPROVAL'
             AND EXISTS (SELECT FROM refunds r WHERE r.payment_id=p.id
                           AND r.status='AWAITING_APPROVAL' AND r.amount=p.amount)
             AND EXISTS (SELECT FROM payment_events e
                         WHERE e.payment_id=p.id AND e.raw_payload->>'rawBody'=$2)
             AND (SELECT count(*) FROM outbox_events o
                  WHERE o.aggregate_id=p.id AND o.event_type='JOB-PAYMENT-RECONCILE')=1
             AND NOT EXISTS (SELECT FROM payment_domain_events e
                             WHERE e.aggregate_id=p.public_id AND e.event_type='EVT-PAYMENT-CONFIRMED')
             AND NOT EXISTS (SELECT FROM booking_items bi JOIN tickets t ON t.booking_item_id=bi.id
                             WHERE bi.booking_id=b.id)
         FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE b.public_id::text=$1",
    )
    .bind(id(booking))
    .bind(callback)
    .fetch_one(pool)
    .await
    .unwrap();
    assert!(
        verified,
        "Expected a closed booking with the late collection queued and no tickets"
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn expiry_worker_and_ipn_compete_at_the_deadline(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, booking, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    let callback = signed_callback(MERCHANT, &reference, 190_000, "00", "00");
    let deadline = hold["expiresAt"].as_str().unwrap().parse().unwrap();
    fixture.clock.set(deadline);

    // Pause the worker on the booking after it acquires the showtime lock.
    let mut gate = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM bookings WHERE public_id::text=$1 FOR UPDATE")
        .bind(id(&booking))
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    let expiry_pool = pool.clone();
    let worker = tokio::spawn(async move { hold_expiry::run_once(&expiry_pool, deadline).await });
    wait_for_blocked_query(&pool, "UPDATE bookings SET status = 'EXPIRED'%").await;
    let (reply, ()) = tokio::join!(fixture.callback(&callback), async {
        wait_for_blocked_query(&pool, IPN_SHOWTIME_LOCK_QUERY).await;
        gate.commit().await.unwrap();
    });
    assert!(worker.await.unwrap().unwrap());
    assert_eq!(reply["RspCode"], "00");
    assert_eq!(fixture.callback(&callback).await["RspCode"], "02");
    assert_late_ipn_keeps_booking_closed(&pool, &booking, &callback).await;

    let seats: Vec<String> = sqlx::query_scalar(
        "SELECT status FROM showtime_seats WHERE showtime_id=(
            SELECT id FROM showtimes WHERE public_id::text=$1
         ) ORDER BY id",
    )
    .bind(&fixture.showtime)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(seats, ["AVAILABLE", "AVAILABLE"]);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn gateway_post_contract_and_timeout_without_callback_preserve_expiry(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, booking, payment) = fixture.pending().await;
    let get = fixture
        .request(
            Method::GET,
            "/integrations/payments/gateway/webhook",
            None,
            None,
            Value::Null,
        )
        .await;
    assert_eq!(get.0, StatusCode::METHOD_NOT_ALLOWED);
    let deadline = hold["expiresAt"].as_str().unwrap().parse().unwrap();
    fixture.clock.set(deadline);
    assert!(hold_expiry::run_once(&pool, deadline).await.unwrap());
    let result = fixture
        .request(
            Method::GET,
            &format!("/payments/{}", id(&payment)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(result.1["status"], "EXPIRED");
    assert_eq!(result.1["providerOutcome"], "UNKNOWN");
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM payment_events e JOIN payments p ON p.id=e.payment_id WHERE p.public_id::text=$1")
        .bind(id(&payment)).fetch_one(&pool).await.unwrap();
    assert_eq!(count, 0);
    let tickets: i64 = sqlx::query_scalar("SELECT count(*) FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id JOIN bookings b ON b.id=bi.booking_id WHERE b.public_id::text=$1")
        .bind(id(&booking)).fetch_one(&pool).await.unwrap();
    assert_eq!(tickets, 0);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn cancellation_http_fences_concurrent_signed_ipn(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    // Scheduling uses the production router's clock. Place the fixture in its live window.
    let now = Utc::now();
    fixture.clock.set(now);
    sqlx::raw_sql(
        "UPDATE showtimes SET start_time=now()+interval '1 day',
                end_time=now()+interval '1 day 2 hours',
                occupied_until=now()+interval '1 day 2 hours 15 minutes';
         UPDATE promotions SET start_at=now()-interval '1 day',end_at=now()+interval '1 day';",
    )
    .execute(&pool)
    .await
    .unwrap();
    let (_, booking, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    let callback = signed_callback(MERCHANT, &reference, 190_000, "00", "00");
    sqlx::query(
        "INSERT INTO user_permissions(user_id,permission)
         SELECT id,'SHOWTIME_CANCEL' FROM users WHERE public_id=be02_demo.id('adm_user_01')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let admin_token = uuid::Uuid::new_v4().simple().to_string();
    sqlx::query(
        "INSERT INTO sessions(user_id,token_hash,created_at,expires_at)
         SELECT id,$1,now(),now()+interval '1 hour'
         FROM users WHERE public_id=be02_demo.id('adm_user_01')",
    )
    .bind(medi_cine_backend::http::auth::hash_session_token(
        &admin_token,
    ))
    .execute(&pool)
    .await
    .unwrap();
    let scheduling =
        medi_cine_backend::bootstrap::router::router(pool.clone(), TimeDelta::hours(8));
    let path = format!("/admin/showtimes/{}", fixture.showtime);
    let (status, impact) = request(
        &scheduling,
        Method::GET,
        &format!("{path}/cancellation-impact"),
        Some(&admin_token),
        None,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{impact}");
    let cancellation_path = format!("{path}/cancellations");
    let cancellation = request(
        &scheduling,
        Method::POST,
        &cancellation_path,
        Some(&admin_token),
        Some("cancel_while_ipn_waits"),
        json!({
            "expectedVersion": impact["version"],
            "impactToken": impact["impactToken"],
            "confirm": true,
            "reason": "Cancel while a signed payment callback waits"
        }),
    );
    let mut gate = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM showtimes WHERE public_id::text=$1 FOR UPDATE")
        .bind(&fixture.showtime)
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    // Queue cancellation first and verify that both HTTP requests reach the same row lock.
    let (cancellation, (reply, ())) = tokio::join!(cancellation, async {
        wait_for_blocked_query(
            &pool,
            "SELECT id,version,inventory_version,status FROM showtimes%FOR UPDATE",
        )
        .await;
        tokio::join!(fixture.callback(&callback), async {
            wait_for_blocked_query(&pool, IPN_SHOWTIME_LOCK_QUERY).await;
            gate.commit().await.unwrap();
        })
    });
    assert_eq!(cancellation.0, StatusCode::ACCEPTED, "{}", cancellation.1);
    assert_eq!(reply["RspCode"], "00");
    assert_late_ipn_keeps_booking_closed(&pool, &booking, &callback).await;
    let state: (String, i64) = sqlx::query_as(
        "SELECT s.status,count(ss.id) FILTER (WHERE ss.status='SOLD')
         FROM showtimes s JOIN showtime_seats ss ON ss.showtime_id=s.id
         WHERE s.public_id::text=$1 GROUP BY s.id",
    )
    .bind(&fixture.showtime)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(state, ("CANCELLED".to_owned(), 0));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn committed_confirmation_is_visible_and_conflicts_are_durable(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (status, map) = fixture
        .request(
            Method::GET,
            &format!("/showtimes/{}/seats", fixture.showtime),
            None,
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{map}");
    assert_eq!(map["seats"][0]["state"], "AVAILABLE");
    assert!(map["seats"][0].get("holdId").is_none());
    let (hold, booking, payment) = fixture.pending().await;
    let same_payment = fixture.payment(id(&booking), "another_payment_0001").await;
    assert_eq!(same_payment.0, StatusCode::OK, "{}", same_payment.1);
    assert_eq!(id(&same_payment.1), id(&payment));
    let reference = reference(&pool, &payment).await;
    let amount = 190_000;
    let signed = signed_callback(MERCHANT, &reference, amount, "00", "00");
    assert_eq!(
        fixture
            .callback(&signed_callback("WRONG", &reference, amount, "00", "00"))
            .await["RspCode"],
        "97"
    );
    assert_eq!(
        fixture
            .callback(&signed_callback(
                MERCHANT,
                &reference,
                amount + 1,
                "00",
                "00"
            ))
            .await["RspCode"],
        "04"
    );
    assert_eq!(
        fixture
            .callback(&signed_callback(MERCHANT, "unknown", amount, "00", "00"))
            .await["RspCode"],
        "01"
    );
    assert_eq!(
        fixture.callback(&format!("{signed}0")).await["RspCode"],
        "97"
    );
    assert_eq!(fixture.callback(&signed).await["RspCode"], "00");
    let stored_raw: String = sqlx::query_scalar(
        "SELECT raw_payload->>'rawBody' FROM payment_events WHERE payment_id=(SELECT id FROM payments WHERE public_id::text=$1)",
    )
    .bind(id(&payment))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored_raw, signed);

    // This is a new physical connection, opened after the endpoint sends its ACK.
    let mut observer = PgConnection::connect_with(&pool.connect_options())
        .await
        .unwrap();
    let (event_id, version, schema, payload, occurred, correlation): (uuid::Uuid, i32, i32, Value, DateTime<Utc>, String) =
        sqlx::query_as("SELECT event_id, aggregate_version, schema_version, payload, occurred_at, correlation_id
              FROM payment_domain_events WHERE aggregate_id::text=$1 AND event_type='EVT-PAYMENT-CONFIRMED'")
            .bind(id(&payment)).fetch_one(&mut observer).await.unwrap();
    assert!(!event_id.is_nil());
    assert_eq!((version, schema, occurred), (1, 1, fixture.initial));
    assert!(!correlation.is_empty());
    assert_eq!(
        payload,
        json!({"bookingId": id(&booking), "paymentId": id(&payment)})
    );
    let (booking_status, payment_status, hold_status, sold): (String, String, String, i64) = sqlx::query_as(
        "SELECT b.status,p.status,h.status,
           (SELECT count(*) FROM booking_items bi JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id
            WHERE bi.booking_id=b.id AND ss.status='SOLD')
         FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN seat_holds h ON h.id=b.hold_id
         WHERE p.public_id::text=$1",
    ).bind(id(&payment)).fetch_one(&mut observer).await.unwrap();
    assert_eq!(
        (
            booking_status.as_str(),
            payment_status.as_str(),
            hold_status.as_str(),
            sold
        ),
        ("SUCCESS", "SUCCESS", "CONSUMED", 2)
    );
    let sale: Value = sqlx::query_scalar(
        "SELECT payload FROM outbox_events WHERE event_type = 'EVT-SEAT'
         ORDER BY (payload->>'version')::bigint DESC LIMIT 1",
    )
    .fetch_one(&mut observer)
    .await
    .unwrap();
    assert_eq!(sale["version"], 44);
    let changes = sale["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 2);
    assert!(changes.iter().all(|change| change["state"] == "SOLD"));
    let consumed = fixture
        .request(
            Method::GET,
            &format!("/seat-holds/{}", id(&hold)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(consumed.1["status"], "CONSUMED");
    assert_eq!(consumed.1["seatIds"].as_array().unwrap().len(), 2);
    let queued: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox_events WHERE event_type='EVT-PAYMENT-CONFIRMED' AND payload->>'eventId'=$1",
    ).bind(event_id.to_string()).fetch_one(&mut observer).await.unwrap();
    assert_eq!(queued, 1);
    let booking_status = fixture
        .request(
            Method::GET,
            &format!("/bookings/{}", id(&booking)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(booking_status.0, StatusCode::OK);
    assert_eq!(booking_status.1["status"], "SUCCESS");
    assert_eq!(booking_status.1["paymentId"], id(&payment));
    let admin_payment_path = format!("/admin/payments/{}", id(&payment));
    let denied = fixture
        .request(
            Method::GET,
            &admin_payment_path,
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(denied.0, StatusCode::FORBIDDEN);
    assert_eq!(denied.1["code"], "ROLE_FORBIDDEN");
    let allowed = fixture
        .request(
            Method::GET,
            &admin_payment_path,
            Some("adm_user_01"),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(allowed.0, StatusCode::OK);
    assert_eq!(allowed.1["id"], id(&payment));

    let ticket_store = PgTicketStore::new(pool.clone(), "https://medi-cine.example.invalid".into());
    let (first, second) = tokio::join!(
        ticket_store.process_payment_confirmed_outbox(10),
        ticket_store.process_payment_confirmed_outbox(10)
    );
    assert_eq!(first.unwrap() + second.unwrap(), 1);
    let issued: i64 = sqlx::query_scalar("SELECT count(*) FROM tickets")
        .fetch_one(&mut observer)
        .await
        .unwrap();
    assert_eq!(issued, 2);
    let issuance_events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox_events WHERE event_type='EVT-TICKETS-ISSUED'",
    )
    .fetch_one(&mut observer)
    .await
    .unwrap();
    assert_eq!(issuance_events, 1);

    let conflicting = signed_callback(MERCHANT, &reference, amount, "24", "02");
    assert_eq!(fixture.callback(&conflicting).await["RspCode"], "00");
    assert_eq!(fixture.callback(&signed).await["RspCode"], "02");
    assert_eq!(fixture.callback(&conflicting).await["RspCode"], "02");
    let checked = fixture
        .request(
            Method::GET,
            &format!("/payments/{}", id(&payment)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(checked.1["status"], "SUCCESS");
    assert_eq!(checked.1["verificationStatus"], "CONFLICT");
    assert_eq!(checked.1["reconciliationStatus"], "REQUIRED");
    let counts: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM payment_events), (SELECT count(*) FROM payment_domain_events),
                (SELECT count(*) FROM outbox_events WHERE event_type='JOB-PAYMENT-RECONCILE')",
    ).fetch_one(&mut observer).await.unwrap();
    assert_eq!(counts, (2, 1, 1));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn backend_process_issues_tickets_after_simulated_ipn(pool: PgPool) {
    use std::{
        io,
        net::TcpListener,
        process::{Child, Command, Stdio},
        time::Duration,
    };

    struct BackendProcess(Child);
    impl Drop for BackendProcess {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let fixture = Fixture::new(&pool).await;
    let (_, booking, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    let callback = signed_callback(MERCHANT, &reference, 190_000, "00", "00");
    assert_eq!(fixture.callback(&callback).await["RspCode"], "00");

    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let bind_addr = socket.local_addr().unwrap();
    drop(socket);
    let database_url = test_database_url(&pool);
    let mut server = BackendProcess(
        Command::new(env!("CARGO_BIN_EXE_medi-cine-backend"))
            .env("BIND_ADDR", bind_addr.to_string())
            .env("DATABASE_URL", database_url.as_str())
            .env_remove("MOCK_GATEWAY_BASE_URL")
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let result = tokio::time::timeout(Duration::from_secs(10), async {
        let client = reqwest::Client::new();
        loop {
            if server.0.try_wait()?.is_some() {
                return Err(io::Error::other("Backend exited before ticket issuance"));
            }
            let health = client
                .get(format!("http://{bind_addr}/health"))
                .send()
                .await;
            if health.is_ok_and(|reply| reply.status() == StatusCode::OK) {
                let ready = client.get(format!("http://{bind_addr}/ready")).send().await;
                let state: (String, i64) = sqlx::query_as(
                    "SELECT b.ticket_issuance_status, count(t.id)
                     FROM bookings b LEFT JOIN booking_items bi ON bi.booking_id=b.id
                     LEFT JOIN tickets t ON t.booking_item_id=bi.id
                     WHERE b.public_id::text=$1 GROUP BY b.id",
                )
                .bind(id(&booking))
                .fetch_one(&pool)
                .await
                .unwrap();
                if ready.is_ok_and(|reply| reply.status() == StatusCode::OK)
                    && state == ("READY".to_owned(), 2)
                {
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    result
        .expect("Backend did not issue tickets before timeout")
        .unwrap();

    // Advance the test router's clock into the admission window and use a ticket
    // issued by the executable for this booking.
    let list_path = format!("/bookings/{}/tickets", id(&booking));
    let (status, tickets) = fixture
        .request(Method::GET, &list_path, Some(OWNER), None, Value::Null)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tickets["items"].as_array().unwrap().len(), 2);
    let ticket = &tickets["items"][0];
    assert_eq!(ticket["status"], "UNUSED");
    let starts_at: DateTime<Utc> = ticket["startsAt"].as_str().unwrap().parse().unwrap();
    fixture.clock.set(starts_at - TimeDelta::minutes(10));
    let staff = Some("stf_demo_01");
    let (status, preview) = fixture
        .request(
            Method::POST,
            "/staff/admission-validations",
            staff,
            None,
            json!({"showtimeId": fixture.showtime, "ticketIdentifier": ticket["qrText"]}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["result"], "VALID", "{preview}");
    let (status, admission) = fixture
        .request(
            Method::POST,
            "/staff/admissions",
            staff,
            Some("fe08_admission_0001"),
            json!({
                "attemptId": "fe08_check_in",
                "showtimeId": fixture.showtime,
                "ticketIdentifier": ticket["qrText"],
            }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{admission}");
    assert_eq!(admission["ticketId"], id(ticket));
    let (status, used_ticket) = fixture
        .request(
            Method::GET,
            &format!("/tickets/{}", id(ticket)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(used_ticket["status"], "USED");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn concurrent_and_partial_holds_and_ownership(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let unauthenticated = fixture
        .request(
            Method::POST,
            "/seat-holds",
            None,
            Some("unauthorized_hold_01"),
            json!({"showtimeId": fixture.showtime, "seatIds": fixture.seats}),
        )
        .await;
    assert_eq!(unauthenticated.0, StatusCode::UNAUTHORIZED);
    assert_eq!(unauthenticated.1["code"], "AUTH_REQUIRED");
    let a = fixture.hold(OWNER, "concurrent_hold_a01", &fixture.seats[..1]);
    let b = fixture.hold(OTHER, "concurrent_hold_b01", &fixture.seats[..1]);
    let (a, b) = tokio::join!(a, b);
    let (winner, loser, winner_hold) = if a.0 == StatusCode::CREATED {
        (OWNER, OTHER, a.1)
    } else {
        (OTHER, OWNER, b.1)
    };
    let partial = fixture
        .hold(loser, "partial_selection_01", &fixture.seats)
        .await;
    assert_eq!(partial.0, StatusCode::CONFLICT, "{}", partial.1);
    assert_eq!(partial.1["code"], "SEAT_CONFLICT");
    assert_eq!(
        partial.1["context"]["conflictingSeatIds"],
        json!([fixture.seats[0]])
    );
    let statuses: Vec<String> =
        sqlx::query_scalar("SELECT status FROM showtime_seats ORDER BY status")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(statuses, ["AVAILABLE", "HELD"]);
    let path = format!("/seat-holds/{}", id(&winner_hold));
    let foreign = fixture
        .request(Method::GET, &path, Some(loser), None, Value::Null)
        .await;
    assert_eq!(foreign.0, StatusCode::NOT_FOUND);
    let foreign = fixture
        .request(
            Method::DELETE,
            &path,
            Some(loser),
            Some("foreign_release_001"),
            Value::Null,
        )
        .await;
    assert_eq!(foreign.0, StatusCode::NOT_FOUND);
    let released = fixture
        .request(
            Method::DELETE,
            &path,
            Some(winner),
            Some("allowed_release_001"),
            Value::Null,
        )
        .await;
    assert_eq!(released.0, StatusCode::NO_CONTENT);
    let released = fixture
        .request(Method::GET, &path, Some(winner), None, Value::Null)
        .await;
    assert_eq!(released.1["status"], "RELEASED");
    assert_eq!(released.1["seatIds"], json!([fixture.seats[0]]));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn quote_rounding_minimum_and_price_version(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (status, hold) = fixture
        .hold(OWNER, "quote_setup_hold_001", &fixture.seats[..1])
        .await;
    assert_eq!(status, StatusCode::CREATED, "{hold}");
    sqlx::query("UPDATE price_rules SET price=100005, version=version+1")
        .execute(&pool)
        .await
        .unwrap();
    let (status, rounded) = fixture
        .quote(id(&hold), Some("DEMO_PERCENT"), "rounding_quote_0001")
        .await;
    assert_eq!(status, StatusCode::CREATED, "{rounded}");
    assert_eq!(rounded["discount"], 10001);
    for (discount, code) in [
        (100005, "ZERO_PAYABLE_UNSUPPORTED"),
        (95006, "PAYMENT_BELOW_GATEWAY_MINIMUM"),
    ] {
        sqlx::query("UPDATE promotions SET discount_value=$1 WHERE code='DEMO_BELOW_MINIMUM'")
            .bind(discount)
            .execute(&pool)
            .await
            .unwrap();
        let too_low = fixture
            .quote(id(&hold), Some("DEMO_BELOW_MINIMUM"), "minimum_quote_0001")
            .await;
        assert_eq!(too_low.1["code"], code, "{}", too_low.1);
    }
    sqlx::query("UPDATE price_rules SET version=version+1")
        .execute(&pool)
        .await
        .unwrap();
    let stale = fixture
        .booking(id(&hold), id(&rounded), "stale_price_key_001")
        .await;
    assert_eq!(stale.1["code"], "QUOTE_STALE");
    let (status, current) = fixture.quote(id(&hold), None, "current_quote_0001").await;
    assert_eq!(status, StatusCode::CREATED, "{current}");
    assert_eq!(current["total"], 100_005);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_quote_expiry_rejects_booking_and_keeps_hold(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, quote) = fixture.quoted_hold(None).await;
    let quote_expiry: DateTime<Utc> = quote["expiresAt"].as_str().unwrap().parse().unwrap();
    let hold_expiry: DateTime<Utc> = hold["expiresAt"].as_str().unwrap().parse().unwrap();
    assert_eq!(quote_expiry, fixture.initial + TimeDelta::minutes(5));
    assert!(quote_expiry < hold_expiry);
    fixture.clock.set(quote_expiry);
    let expired = fixture
        .booking(id(&hold), id(&quote), "stale_quote_key_01")
        .await;
    assert_eq!(expired.0, StatusCode::CONFLICT);
    assert_eq!(expired.1["code"], "QUOTE_EXPIRED");
    assert_eq!(bookings_for_hold(&pool, &hold).await, 0);
    let current = fixture
        .request(
            Method::GET,
            &format!("/seat-holds/{}", id(&hold)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(current.0, StatusCode::OK);
    assert_eq!(current.1["status"], "ACTIVE");
    assert_eq!(current.1["expiresAt"], hold["expiresAt"]);
    assert_eq!(
        fixture
            .quote(id(&hold), None, "replacement_quote_001")
            .await
            .0,
        StatusCode::CREATED
    );
}

async fn bookings_for_hold(pool: &PgPool, hold: &Value) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM bookings b JOIN seat_holds h ON h.id=b.hold_id WHERE h.public_id::text=$1")
        .bind(id(hold)).fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_idempotency_exact_replay_and_seeded_booking_checkpoint(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, quote) = fixture.quoted_hold(Some("DEMO10")).await;
    assert_eq!(quote["subtotal"], 200_000);
    assert_eq!(quote["discount"], 10_000);
    assert_eq!(quote["items"].as_array().unwrap().len(), 2);
    assert_eq!(quote["total"], 190_000);
    let foreign = fixture
        .request(
            Method::POST,
            "/bookings",
            Some(OTHER),
            Some("foreign_booking_001"),
            json!({"holdId": id(&hold), "quoteId": id(&quote)}),
        )
        .await;
    assert_eq!(foreign.0, StatusCode::NOT_FOUND);
    assert_eq!(bookings_for_hold(&pool, &hold).await, 0);
    let first = fixture
        .booking(id(&hold), id(&quote), "booking_retry_key_1")
        .await;
    assert_eq!(first.0, StatusCode::CREATED, "{}", first.1);
    assert_eq!(first.1["status"], "PENDING");
    assert_eq!(first.1["paymentStatus"], Value::Null);
    assert_eq!(first.1["quoteSnapshot"], quote);

    let stored: (String, i64, DateTime<Utc>, Value, String, i64, i64) = sqlx::query_as(
        "SELECT b.public_id::text, b.total_amount, b.expires_at, b.quote_snapshot, h.status,
              (SELECT count(*) FROM showtime_seats ss WHERE ss.held_hold_id=h.id AND ss.status='HELD'),
              (SELECT sum(price)::bigint FROM booking_items WHERE booking_id=b.id)
         FROM bookings b JOIN seat_holds h ON h.id=b.hold_id WHERE h.public_id::text=$1",
    ).bind(id(&hold)).fetch_one(&pool).await.unwrap();
    let hold_expiry: DateTime<Utc> = hold["expiresAt"].as_str().unwrap().parse().unwrap();
    let response_expiry: DateTime<Utc> = first.1["expiresAt"].as_str().unwrap().parse().unwrap();
    assert_eq!(
        stored,
        (
            id(&first.1).to_owned(),
            190_000,
            hold_expiry,
            quote.clone(),
            "ACTIVE".into(),
            2,
            190_000
        )
    );
    assert_eq!(response_expiry, hold_expiry);

    sqlx::query("UPDATE price_rules SET price=price+1, version=version+1")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE promotions SET active=false WHERE code='DEMO10'")
        .execute(&pool)
        .await
        .unwrap();
    fixture.clock.set(fixture.initial + TimeDelta::minutes(6));
    let replay = fixture
        .booking(id(&hold), id(&quote), "booking_retry_key_1")
        .await;
    assert_eq!(first, replay);
    assert_eq!(bookings_for_hold(&pool, &hold).await, 1);
    let path = format!("/bookings/{}", id(&first.1));
    let read = fixture
        .request(Method::GET, &path, Some(OWNER), None, Value::Null)
        .await;
    assert_eq!(read.0, StatusCode::OK);
    assert_eq!(id(&read.1), id(&first.1));
    assert_eq!(read.1["quoteSnapshot"], quote);
    assert_eq!(read.1["expiresAt"], first.1["expiresAt"]);
    assert_eq!(
        fixture
            .request(Method::GET, &path, Some(OTHER), None, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_idempotency_rejects_same_key_with_different_payload(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, original) = fixture.quoted_hold(None).await;
    let (status, revised) = fixture
        .quote(id(&hold), Some("DEMO10"), "changed_promo_0001")
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let first = fixture
        .booking(id(&hold), id(&revised), "booking_retry_key_1")
        .await;
    assert_eq!(first.0, StatusCode::CREATED);
    let changed = fixture
        .booking(id(&hold), id(&original), "booking_retry_key_1")
        .await;
    assert_eq!(changed.0, StatusCode::CONFLICT);
    assert_eq!(changed.1["code"], "IDEMPOTENCY_KEY_REUSED");
    assert_eq!(bookings_for_hold(&pool, &hold).await, 1);
    assert_eq!(
        fixture
            .booking(id(&hold), id(&revised), "booking_retry_key_1")
            .await,
        first
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_key_expiry_reuses_pending_then_rejects_terminal_booking(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, quote) = fixture.quoted_hold(None).await;
    let first = fixture
        .booking(id(&hold), id(&quote), "booking_retry_key_1")
        .await;
    assert_eq!(first.0, StatusCode::CREATED);

    sqlx::query("UPDATE idempotency_keys SET expires_at=created_at+interval '1 second' WHERE operation_id='createBooking'")
        .execute(&pool).await.unwrap();
    fixture.clock.set(fixture.initial + TimeDelta::minutes(5));
    let replay = fixture
        .booking(id(&hold), id(&quote), "booking_retry_key_1")
        .await;
    assert_eq!(replay.0, StatusCode::OK, "{}", replay.1);
    assert_eq!(id(&replay.1), id(&first.1));
    assert_eq!(replay.1["quoteSnapshot"], first.1["quoteSnapshot"]);

    fixture.clock.set(fixture.initial + TimeDelta::hours(25));
    for _ in 0..2 {
        let terminal = fixture
            .booking(id(&hold), id(&quote), "booking_retry_key_1")
            .await;
        assert_eq!(terminal.0, StatusCode::CONFLICT);
        assert_eq!(terminal.1["code"], "HOLD_ALREADY_CONSUMED");
    }
    assert_eq!(bookings_for_hold(&pool, &hold).await, 1);
    let durable = fixture
        .request(
            Method::GET,
            &format!("/bookings/{}", id(&first.1)),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(durable.0, StatusCode::OK);
    assert_eq!(durable.1["status"], "EXPIRED");
    assert_eq!(durable.1["quoteSnapshot"], quote);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn concurrent_booking_keys_and_database_constraint_allow_one_booking(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, quote) = fixture.quoted_hold(None).await;
    let (first, second) = tokio::join!(
        fixture.booking(id(&hold), id(&quote), "concurrent_booking_01"),
        fixture.booking(id(&hold), id(&quote), "concurrent_booking_02"),
    );
    assert!(matches!(
        (first.0, second.0),
        (StatusCode::CREATED, StatusCode::OK) | (StatusCode::OK, StatusCode::CREATED)
    ));
    assert_eq!(id(&first.1), id(&second.1));
    assert_eq!(bookings_for_hold(&pool, &hold).await, 1);

    let duplicate = sqlx::query(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot,
            subtotal, discount_amount, total_amount, created_at, expires_at)
         SELECT user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount,
            total_amount, created_at, expires_at FROM bookings WHERE public_id::text=$1",
    )
    .bind(id(&first.1))
    .execute(&pool)
    .await
    .unwrap_err();
    assert_eq!(
        duplicate.as_database_error().unwrap().constraint(),
        Some("uq_bookings_hold_id")
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn recover_booking_from_durable_state_before_payment(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, quote) = fixture.quoted_hold(None).await;
    let hold_path = format!("/seat-holds/{}", id(&hold));
    sqlx::raw_sql(
        "CREATE FUNCTION reject_booking_retry_commit() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'test commit failure'; END; $$;
         CREATE CONSTRAINT TRIGGER reject_booking_retry_commit
         AFTER INSERT OR UPDATE ON idempotency_keys DEFERRABLE INITIALLY DEFERRED
         FOR EACH ROW WHEN (NEW.operation_id='createBooking')
         EXECUTE FUNCTION reject_booking_retry_commit();",
    )
    .execute(&pool)
    .await
    .unwrap();
    let missing = fixture
        .booking(id(&hold), id(&quote), "uncertain_booking_01")
        .await;
    assert_eq!(missing.0, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(bookings_for_hold(&pool, &hold).await, 0);
    let read = fixture
        .request(Method::GET, &hold_path, Some(OWNER), None, Value::Null)
        .await;
    assert_eq!(read.0, StatusCode::OK);
    assert_eq!(read.1["bookingId"], Value::Null);

    sqlx::query("DROP TRIGGER reject_booking_retry_commit ON idempotency_keys")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        fixture
            .booking(id(&hold), id(&quote), "uncertain_booking_01")
            .await
            .0,
        StatusCode::CREATED
    );
    // Discard the initial body to simulate a client losing the success response.
    let read = fixture
        .request(Method::GET, &hold_path, Some(OWNER), None, Value::Null)
        .await;
    let booking_id = read.1["bookingId"].as_str().unwrap();
    let durable = fixture
        .request(
            Method::GET,
            &format!("/bookings/{booking_id}"),
            Some(OWNER),
            None,
            Value::Null,
        )
        .await;
    assert_eq!(durable.0, StatusCode::OK);
    assert_eq!(durable.1["status"], "PENDING");
    assert_eq!(durable.1["quoteSnapshot"], quote);
    let payment = fixture.payment(booking_id, "uncertain_payment_01").await;
    assert_eq!(payment.0, StatusCode::CREATED, "{}", payment.1);
    let repeated = fixture.payment(booking_id, "uncertain_payment_02").await;
    assert_eq!(repeated.0, StatusCode::OK);
    assert_eq!(id(&payment.1), id(&repeated.1));
    assert_eq!(bookings_for_hold(&pool, &hold).await, 1);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn late_success_cannot_resell_or_issue_tickets(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (_, _, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    fixture.clock.set(fixture.initial + TimeDelta::minutes(10));
    let callback = signed_callback(MERCHANT, &reference, 190_000, "00", "00");
    let competing_hold = fixture.hold(OTHER, "next_hold_after_expiry", &fixture.seats);
    let callback = fixture.callback(&callback);
    let (result, callback) = tokio::join!(competing_hold, callback);
    assert_eq!(result.0, StatusCode::CREATED, "{}", result.1);
    assert_eq!(callback["RspCode"], "00");
    let (payment_status, provider, reconciliation, events): (String, String, String, Vec<String>) =
        sqlx::query_as(
            "SELECT p.status,p.provider_outcome,p.reconciliation_status,
            ARRAY(SELECT event_type FROM payment_domain_events WHERE aggregate_id=p.public_id)
         FROM payments p WHERE p.public_id::text=$1",
        )
        .bind(id(&payment))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        (
            payment_status.as_str(),
            provider.as_str(),
            reconciliation.as_str()
        ),
        ("EXPIRED", "SUCCESS", "REQUIRED")
    );
    assert_eq!(events, ["EVT-PAYMENT-FAILED"]);
    let owned_by_next: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM showtime_seats ss JOIN seat_holds h ON h.id=ss.held_hold_id
         WHERE ss.status='HELD' AND h.public_id::text=$1",
    )
    .bind(id(&result.1))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(owned_by_next, 2);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn late_success_after_resale_waits_for_authorized_refund(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (_, original_booking, original_payment) = fixture.pending().await;
    let original_reference = reference(&pool, &original_payment).await;

    // Expire the first booking, then have another customer complete a new booking
    // for the released seats before the original provider success arrives.
    fixture.clock.set(fixture.initial + TimeDelta::minutes(10));
    let (status, next_hold) = fixture
        .hold(OTHER, "resold_hold_key_0001", &fixture.seats)
        .await;
    assert_eq!(status, StatusCode::CREATED, "{next_hold}");
    let (status, next_quote) = fixture
        .request(
            Method::POST,
            &format!("/seat-holds/{}/quotes", id(&next_hold)),
            Some(OTHER),
            Some("resold_quote_key_0001"),
            json!({"promotionCode": null}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{next_quote}");
    let (status, next_booking) = fixture
        .request(
            Method::POST,
            "/bookings",
            Some(OTHER),
            Some("resold_booking_key_0001"),
            json!({"holdId": id(&next_hold), "quoteId": id(&next_quote)}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{next_booking}");
    let (status, next_payment) = fixture
        .request(
            Method::POST,
            &format!("/bookings/{}/payments", id(&next_booking)),
            Some(OTHER),
            Some("resold_payment_key_0001"),
            json!({}),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{next_payment}");
    let next_reference = reference(&pool, &next_payment).await;
    assert_eq!(
        fixture
            .callback(&signed_callback(
                MERCHANT,
                &next_reference,
                next_payment["amount"].as_i64().unwrap(),
                "00",
                "00"
            ))
            .await["RspCode"],
        "00"
    );

    assert_eq!(
        fixture
            .callback(&signed_callback(
                MERCHANT,
                &original_reference,
                190_000,
                "00",
                "00"
            ))
            .await["RspCode"],
        "00"
    );
    let (original_status, provider, reconciliation, refund_status, sold): (String, String, String, String, i64) = sqlx::query_as(
        "SELECT p.status,p.provider_outcome,p.reconciliation_status,p.refund_status,
           (SELECT count(*) FROM booking_items bi JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id
            JOIN bookings b ON b.id=bi.booking_id
            WHERE b.public_id::text=$2 AND bi.status='ACTIVE' AND ss.status='SOLD')
         FROM payments p WHERE p.public_id::text=$1",
    ).bind(id(&original_payment)).bind(id(&next_booking)).fetch_one(&pool).await.unwrap();
    assert_eq!(
        (
            original_status.as_str(),
            provider.as_str(),
            reconciliation.as_str(),
            refund_status.as_str(),
            sold
        ),
        ("EXPIRED", "SUCCESS", "REQUIRED", "AWAITING_APPROVAL", 2)
    );
    let (refund_id, refund_amount, approval_status): (uuid::Uuid, i64, String) = sqlx::query_as(
        "SELECT r.public_id,r.amount,r.status FROM refunds r JOIN payments p ON p.id=r.payment_id
         WHERE p.public_id::text=$1",
    )
    .bind(id(&original_payment))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        (refund_amount, approval_status.as_str()),
        (190_000, "AWAITING_APPROVAL")
    );

    let admin: i64 =
        sqlx::query_scalar("SELECT id FROM users WHERE public_id=be02_demo.id('adm_user_01')")
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query("INSERT INTO user_permissions(user_id,permission) VALUES($1,'SHOWTIME_CANCEL') ON CONFLICT DO NOTHING")
        .bind(admin).execute(&pool).await.unwrap();
    let rejected = approve_refund_cli(&pool, refund_id, "be02-invalid-session");
    assert!(!rejected.status.success());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("Invalid, expired, or revoked"));
    let token = "be02-test-session:adm_user_01";
    let forbidden = approve_refund_cli(&pool, refund_id, token);
    assert!(!forbidden.status.success());
    assert!(String::from_utf8_lossy(&forbidden.stderr).contains("Refund approval denied"));
    sqlx::query("INSERT INTO user_permissions(user_id,permission) VALUES($1,'REFUND_APPROVE')")
        .bind(admin)
        .execute(&pool)
        .await
        .unwrap();
    let approved = approve_refund_cli(&pool, refund_id, token);
    assert!(
        approved.status.success(),
        "{}",
        String::from_utf8_lossy(&approved.stderr)
    );
    assert!(String::from_utf8_lossy(&approved.stdout).contains("queued (PENDING)"));
    let duplicate = approve_refund_cli(&pool, refund_id, token);
    assert!(!duplicate.status.success());

    let (approved_by, state, paid_total, issued): (i64, String, i64, i64) = sqlx::query_as(
        "SELECT r.approved_by,r.status,p.refunded_amount,(SELECT count(*) FROM tickets t
           JOIN booking_items bi ON bi.id=t.booking_item_id
           JOIN bookings b ON b.id=bi.booking_id WHERE b.public_id::text=$2)
         FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE r.public_id=$1",
    )
    .bind(refund_id)
    .bind(id(&original_booking))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        (approved_by, state.as_str(), paid_total, issued),
        (admin, "PENDING", 0, 0)
    );
    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_logs WHERE actor_id=$1 AND action='approveRefund'",
    )
    .bind(admin)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audit_count, 2);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn ipn_retries_when_raw_evidence_or_reconciliation_job_cannot_commit(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (_, _, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    let success = signed_callback(MERCHANT, &reference, 190_000, "00", "00");
    let conflict = signed_callback(MERCHANT, &reference, 190_000, "24", "02");
    sqlx::raw_sql(
        "CREATE FUNCTION reject_test_ipn_write() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'simulated IPN persistence failure'; END; $$;
         CREATE TRIGGER reject_raw_ipn BEFORE INSERT ON payment_events
            FOR EACH ROW EXECUTE FUNCTION reject_test_ipn_write();
         CREATE TRIGGER reject_reconciliation_job BEFORE INSERT ON outbox_events
            FOR EACH ROW WHEN (NEW.event_type = 'JOB-PAYMENT-RECONCILE')
            EXECUTE FUNCTION reject_test_ipn_write();",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(fixture.callback(&success).await["RspCode"], "99");
    let before_retry: (bool, i64, i64) = sqlx::query_as(
        "SELECT status='PENDING' AND provider_outcome='UNKNOWN',
                (SELECT count(*) FROM payment_events),
                (SELECT count(*) FROM showtime_seats WHERE status='SOLD')
         FROM payments WHERE public_id::text=$1",
    )
    .bind(id(&payment))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(before_retry, (true, 0, 0));
    sqlx::query("DROP TRIGGER reject_raw_ipn ON payment_events")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(fixture.callback(&success).await["RspCode"], "00");

    assert_eq!(fixture.callback(&conflict).await["RspCode"], "99");
    let rejected_conflict: (bool, i64, i64, i64) = sqlx::query_as(
        "SELECT status='SUCCESS' AND verification_status='VERIFIED' AND reconciliation_status='NONE',
                (SELECT count(*) FROM payment_events),
                (SELECT count(*) FROM outbox_events WHERE event_type='JOB-PAYMENT-RECONCILE'),
                (SELECT count(*) FROM showtime_seats WHERE status='SOLD')
         FROM payments WHERE public_id::text=$1",
    )
    .bind(id(&payment))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(rejected_conflict, (true, 1, 0, 2));
    sqlx::query("DROP TRIGGER reject_reconciliation_job ON outbox_events")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(fixture.callback(&conflict).await["RspCode"], "00");
    assert_eq!(fixture.callback(&success).await["RspCode"], "02");
    assert_eq!(fixture.callback(&conflict).await["RspCode"], "02");
    let accepted_conflict: (bool, i64, i64, i64) = sqlx::query_as(
        "SELECT status='SUCCESS' AND verification_status='CONFLICT' AND reconciliation_status='REQUIRED',
                (SELECT count(*) FROM payment_events),
                (SELECT count(*) FROM outbox_events o JOIN payment_events e
                   ON o.payload->>'evidenceId'=e.public_id::text
                 WHERE o.event_type='JOB-PAYMENT-RECONCILE' AND e.raw_payload->>'rawBody'=$2),
                (SELECT count(*) FROM showtime_seats WHERE status='SOLD')
         FROM payments WHERE public_id::text=$1",
    )
    .bind(id(&payment))
    .bind(&conflict)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(accepted_conflict, (true, 2, 1, 2));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn callback_retries_after_transaction_rollback(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (_, _, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    let signed = signed_callback(MERCHANT, &reference, 190_000, "00", "00");
    sqlx::raw_sql(
        "CREATE FUNCTION test_reject_event() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'test event sink failed'; END; $$;
         CREATE TRIGGER test_reject_event BEFORE INSERT ON payment_domain_events
            FOR EACH ROW EXECUTE FUNCTION test_reject_event();",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(fixture.callback(&signed).await["RspCode"], "99");
    let state: (String, i64, i64) = sqlx::query_as(
        "SELECT status,(SELECT count(*) FROM payment_events),
            (SELECT count(*) FROM showtime_seats WHERE status='SOLD') FROM payments",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((state.0.as_str(), state.1, state.2), ("PENDING", 0, 0));
    sqlx::query("DROP TRIGGER test_reject_event ON payment_domain_events")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(fixture.callback(&signed).await["RspCode"], "00");
    assert_eq!(fixture.callback(&signed).await["RspCode"], "02");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn verified_decline_releases_seats_and_records_the_failure(pool: PgPool) {
    let fixture = Fixture::new(&pool).await;
    let (hold, booking, payment) = fixture.pending().await;
    let reference = reference(&pool, &payment).await;
    let signed = signed_callback(MERCHANT, &reference, 190_000, "24", "02");
    assert_eq!(fixture.callback(&signed).await["RspCode"], "00");
    let (booking_state, payment_state, hold_state, event, reason, seats): (String, String, String, String, String, i64) =
        sqlx::query_as(
            "SELECT b.status, p.status, h.status, e.event_type, e.payload->>'reason',
               (SELECT count(*) FROM showtime_seats WHERE status='AVAILABLE')
             FROM bookings b JOIN payments p ON p.booking_id=b.id JOIN seat_holds h ON h.id=b.hold_id
             JOIN payment_domain_events e ON e.aggregate_id=p.public_id
             WHERE b.public_id::text=$1 AND h.public_id::text=$2",
        ).bind(id(&booking)).bind(id(&hold)).fetch_one(&pool).await.unwrap();
    assert_eq!(
        (
            booking_state.as_str(),
            payment_state.as_str(),
            hold_state.as_str()
        ),
        ("FAILED", "FAILED", "RELEASED")
    );
    assert_eq!(
        (event.as_str(), reason.as_str(), seats),
        ("EVT-PAYMENT-FAILED", "PROVIDER_PAYMENT_FAILED", 2)
    );
    let (status, detail) = history_read(
        &fixture,
        &format!("/bookings/{}", id(&booking)),
        Some(OWNER),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["status"], "FAILED");
    assert_eq!(detail["paymentStatus"], "FAILED");
    assert_eq!(detail["failureReason"], "PROVIDER_PAYMENT_FAILED");
    assert_eq!(detail["ticketIssuanceStatus"], "NOT_REQUESTED");
}
