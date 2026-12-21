//! Security NFR regression tests covering 2.1–2.6:
//! - 2.1 Opaque 15m access token + HttpOnly refresh cookie rotation, reuse detection & family revocation
//! - 2.2 Global/Auth/Hold/Payment/Lookup rate limits, anti-hold-hogging, and 413 body limits
//! - 2.3 Security headers, optional CORS allowlist, and CSRF rejection on refresh endpoint
//! - 2.4 Log redaction helper (Redacted<T>, headers, nested JSON)
//! - 2.5 Webhook keyId rotation, eventId deduplication, and stale sentAt reconciliation (ACK 00)
//! - 2.6 SQL injection safety, unknown field rejection, and HTTPS URL validation

use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
};

use argon2::{Argon2, PasswordHasher, password_hash::SaltString};
use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Request, StatusCode, header},
};
use chrono::{DateTime, Duration, Utc};
use hmac::{Hmac, KeyInit, Mac};
use http_body_util::BodyExt;
use medi_cine_backend::{
    bootstrap::{config::Config, router::router_with_config},
    clock::Clock,
    http::middleware::rate_limit::{RateLimiters, WindowLimiter},
    infrastructure::payment::PaymentProvider,
    shared::redact::{Redacted, redact_header, redact_json},
    state::AppState,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

struct FixedClock(DateTime<Utc>);
impl Clock for FixedClock {
    fn now(&self) -> DateTime<Utc> {
        self.0
    }
}

fn test_config(cookie_secure: bool, hsts_enabled: bool, cors: Vec<String>) -> Config {
    Config {
        session_ttl: Duration::seconds(900),
        refresh_token_ttl: Duration::seconds(604_800),
        cookie_secure,
        hsts_enabled,
        cors_allowed_origins: cors,
        db_statement_timeout_ms: 10_000,
        db_lock_timeout_ms: 3_000,
        db_max_connections: 5,
        db_acquire_timeout_ms: 5_000,
        app_env: "development".to_owned(),
        bind_addr: SocketAddr::from(([127, 0, 0, 1], 0)),
        database_url: "postgres://unused:unused@127.0.0.1:5432/unused".to_owned(),
    }
}

fn hash_pw(password: &str) -> String {
    let salt = SaltString::encode_b64(&[7u8; 16]).unwrap();
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .unwrap()
        .to_string()
}

fn hash_tok(raw: &str) -> String {
    hex::encode(Sha256::digest(raw.as_bytes()))
}

fn canonical_query(fields: &BTreeMap<String, String>) -> String {
    let mut keys: Vec<_> = fields
        .keys()
        .filter(|k| k.as_str() != "signature")
        .collect();
    keys.sort();
    let enc = |s: &str| {
        url::form_urlencoded::byte_serialize(s.as_bytes())
            .collect::<String>()
            .replace('*', "%2A")
            .replace("%7E", "~")
    };
    keys.into_iter()
        .map(|k| format!("{}={}", enc(k), enc(&fields[k])))
        .collect::<Vec<_>>()
        .join("&")
}

fn sign_webhook(secret: &str, mut fields: BTreeMap<String, String>) -> String {
    let canonical = canonical_query(&fields);
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(canonical.as_bytes());
    let sig = hex::encode(mac.finalize().into_bytes());
    fields.insert("signature".to_owned(), sig);
    let mut map = serde_json::Map::new();
    for (k, v) in fields {
        if k == "amount" {
            map.insert(k, json!(v.parse::<i64>().unwrap()));
        } else {
            map.insert(k, json!(v));
        }
    }
    Value::Object(map).to_string()
}

fn extract_cookie_pair(headers: &HeaderMap, name: &str) -> Option<(String, String)> {
    for raw in headers.get_all(header::SET_COOKIE) {
        let s = raw.to_str().ok()?;
        let first = s.split(';').next()?.trim();
        if let Some((k, v)) = first.split_once('=')
            && k == name
        {
            return Some((v.to_owned(), s.to_owned()));
        }
    }
    None
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, HeaderMap, Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(&bytes) }))
    };
    (status, headers, body)
}

async fn seed_user(pool: &PgPool, email: &str, role: &str, password: &str) -> (i64, String) {
    let (id, pid): (i64, String) = sqlx::query_as(
        "INSERT INTO users (email, password_hash, full_name, role, status)
         VALUES ($1, $2, 'Test User', $3, 'ACTIVE')
         RETURNING id, public_id::text",
    )
    .bind(email)
    .bind(hash_pw(password))
    .bind(role)
    .fetch_one(pool)
    .await
    .unwrap();
    (id, pid)
}

async fn seed_session_token(pool: &PgPool, user_id: i64) -> String {
    let token = format!("tok_{}", Uuid::new_v4().simple());
    sqlx::query(
        "INSERT INTO sessions (user_id, token_hash, created_at, expires_at)
         VALUES ($1, $2, now(), now() + interval '15 minutes')",
    )
    .bind(user_id)
    .bind(hash_tok(&token))
    .execute(pool)
    .await
    .unwrap();
    token
}

async fn seed_showtime_with_seats(
    pool: &PgPool,
    room_name: &str,
    start_offset_hours: i64,
) -> (String, Vec<String>) {
    let movie_id: i64 = sqlx::query_scalar(
        "INSERT INTO movies (title, duration_min, age_rating, status, supported_formats)
         VALUES ($1, 120, 'T13', 'NOW_SHOWING', ARRAY['2D']) RETURNING id",
    )
    .bind(format!("Movie {room_name}"))
    .fetch_one(pool)
    .await
    .unwrap();

    let room_id: i64 = sqlx::query_scalar(
        "INSERT INTO rooms (name, format, row_count, column_count, layout_version)
         VALUES ($1, '2D', 1, 2, 1) RETURNING id",
    )
    .bind(room_name)
    .fetch_one(pool)
    .await
    .unwrap();

    let seat_type_id: i64 =
        sqlx::query_scalar("SELECT id FROM seat_types WHERE name = 'REGULAR' LIMIT 1")
            .fetch_one(pool)
            .await
            .unwrap();

    sqlx::query(
        "INSERT INTO price_rules (seat_type_id, category, price)
         VALUES ($1, 'WEEKEND', 100000)
         ON CONFLICT (seat_type_id, category) DO NOTHING",
    )
    .bind(seat_type_id)
    .execute(pool)
    .await
    .unwrap();

    let s1: (i64, String) = sqlx::query_as(
        "INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label, is_active)
         VALUES ($1, $2, 1, 1, 'A1', true) RETURNING id, public_id::text",
    )
    .bind(room_id)
    .bind(seat_type_id)
    .fetch_one(pool)
    .await
    .unwrap();
    let s2: (i64, String) = sqlx::query_as(
        "INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label, is_active)
         VALUES ($1, $2, 1, 2, 'A2', true) RETURNING id, public_id::text",
    )
    .bind(room_id)
    .bind(seat_type_id)
    .fetch_one(pool)
    .await
    .unwrap();

    let snapshot = json!([
        {"seatId": s1.1, "row": 1, "number": 1, "label": "A1", "type": "REGULAR", "operationalStatus": "ACTIVE"},
        {"seatId": s2.1, "row": 1, "number": 2, "label": "A2", "type": "REGULAR", "operationalStatus": "ACTIVE"}
    ]);
    sqlx::query(
        "INSERT INTO room_layout_versions (room_id, layout_version, row_count, column_count, seats_snapshot)
         VALUES ($1, 1, 1, 2, $2)",
    )
    .bind(room_id)
    .bind(snapshot)
    .execute(pool)
    .await
    .unwrap();

    let start = Utc::now() + Duration::hours(start_offset_hours);
    let end = start + Duration::hours(2);
    let occ = end + Duration::minutes(15);
    let (show_id, show_pid): (i64, String) = sqlx::query_as(
        "INSERT INTO showtimes (movie_id, room_id, start_time, end_time, status, pricing_category,
            cleaning_minutes, occupied_until, layout_version, capacity_snapshot, inventory_version, stream_epoch)
         VALUES ($1, $2, $3, $4, 'ACTIVE', 'WEEKEND', 15, $5, 1, 2, 1, gen_random_uuid())
         RETURNING id, public_id::text",
    )
    .bind(movie_id)
    .bind(room_id)
    .bind(start)
    .bind(end)
    .bind(occ)
    .fetch_one(pool)
    .await
    .unwrap();

    for seat_id in [s1.0, s2.0] {
        sqlx::query("INSERT INTO showtime_seats (showtime_id, seat_id) VALUES ($1, $2)")
            .bind(show_id)
            .bind(seat_id)
            .execute(pool)
            .await
            .unwrap();
    }
    (show_pid, vec![s1.1, s2.1])
}

#[test]
fn log_redaction_never_leaks_secrets() {
    let secret = Redacted::new("super-secret-webhook-key".to_owned());
    assert_eq!(format!("{secret:?}"), "[REDACTED]");
    assert_eq!(format!("{secret}"), "[REDACTED]");
    assert_eq!(redact_header("Authorization", "Bearer abc"), "[REDACTED]");
    assert_eq!(redact_header("Cookie", "mc_refresh=deadbeef"), "[REDACTED]");
    assert_eq!(redact_header("X-Request-Id", "req_123"), "req_123");
    let masked = redact_json(&json!({
        "password": "pw",
        "accessToken": "tok",
        "refresh_token": "ref",
        "signature": "sig",
        "safe": "ok"
    }));
    assert_eq!(masked["password"], "[REDACTED]");
    assert_eq!(masked["accessToken"], "[REDACTED]");
    assert_eq!(masked["refresh_token"], "[REDACTED]");
    assert_eq!(masked["signature"], "[REDACTED]");
    assert_eq!(masked["safe"], "ok");
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn refresh_rotation_reuse_detection_csrf_and_revocation(pool: PgPool) {
    let (user_id, _) = seed_user(
        &pool,
        "rotate@example.invalid",
        "CUSTOMER",
        "StrongPass123!",
    )
    .await;
    let app = router_with_config(pool.clone(), &test_config(true, true, vec![]));

    // 1. Login returns 15m access token + HttpOnly SameSite=Strict Secure refresh cookie + security headers
    let (status, headers, login_body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"email":"rotate@example.invalid","password":"StrongPass123!"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::X_CONTENT_TYPE_OPTIONS).unwrap(),
        "nosniff"
    );
    assert_eq!(headers.get(header::REFERRER_POLICY).unwrap(), "no-referrer");
    assert_eq!(
        headers.get(header::CONTENT_SECURITY_POLICY).unwrap(),
        "default-src 'none'; frame-ancestors 'none'"
    );
    assert!(headers.get("permissions-policy").is_some());
    assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    assert!(headers.get(header::STRICT_TRANSPORT_SECURITY).is_some());

    let (refresh1, cookie_attr) =
        extract_cookie_pair(&headers, "mc_refresh").expect("mc_refresh cookie missing");
    assert!(cookie_attr.contains("HttpOnly"));
    assert!(cookie_attr.contains("SameSite=Strict"));
    assert!(cookie_attr.contains("Path=/api/v1/auth"));
    assert!(cookie_attr.contains("Secure"));
    let access1 = login_body["accessToken"].as_str().unwrap().to_owned();

    // 2. CSRF protection: missing X-Requested-With or disallowed Origin -> 403 CSRF_REJECTED
    let (status, _, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh1}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["code"], "CSRF_REJECTED");

    let (status, _, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh1}"))
            .header("x-requested-with", "fetch")
            .header(header::HOST, "api.medi-cine.test")
            .header(header::ORIGIN, "https://evil.example.com")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["code"], "CSRF_REJECTED");

    // 3. Valid refresh rotates both access and refresh tokens
    let (status, headers, refresh_body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh1}"))
            .header("x-requested-with", "fetch")
            .header(header::HOST, "localhost:3000")
            .header(header::ORIGIN, "http://localhost:3000")
            .header("sec-fetch-site", "same-origin")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (refresh2, _) = extract_cookie_pair(&headers, "mc_refresh").expect("rotated cookie");
    let access2 = refresh_body["accessToken"].as_str().unwrap().to_owned();
    assert_ne!(refresh1, refresh2);
    assert_ne!(access1, access2);

    // 4. Reusing refresh1 triggers reuse detection and revokes the ENTIRE token family
    let (status, headers, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh1}"))
            .header("x-requested-with", "fetch")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["code"], "AUTH_REQUIRED");
    let (_, clear_attr) = extract_cookie_pair(&headers, "mc_refresh").expect("cleared cookie");
    assert!(clear_attr.contains("Max-Age=0"));

    // Both access1/access2 and refresh2 must now be revoked!
    for tok in [&access1, &access2] {
        let (st, _, _) = send(
            &app,
            Request::builder()
                .method("GET")
                .uri("/api/v1/auth/session")
                .header(header::AUTHORIZATION, format!("Bearer {tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
    }
    let (st, _, _) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh2}"))
            .header("x-requested-with", "fetch")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_logs WHERE actor_id = $1 AND action = 'refreshTokenReuseDetected'",
    )
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    // Both presenting rotated refresh1 and family-revoked refresh2 are audited as reuse attempts.
    assert_eq!(audit_count, 2);

    // 5. Logout revokes session + refresh token cookie family
    let (st, hdr, b) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"email":"rotate@example.invalid","password":"StrongPass123!"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let access3 = b["accessToken"].as_str().unwrap();
    let (refresh3, _) = extract_cookie_pair(&hdr, "mc_refresh").unwrap();
    let (st, logout_hdr, _) = send(
        &app,
        Request::builder()
            .method("DELETE")
            .uri("/api/v1/auth/session")
            .header(header::AUTHORIZATION, format!("Bearer {access3}"))
            .header(header::COOKIE, format!("mc_refresh={refresh3}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert!(
        extract_cookie_pair(&logout_hdr, "mc_refresh")
            .unwrap()
            .1
            .contains("Max-Age=0")
    );
    let (st, _, _) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh3}"))
            .header("x-requested-with", "fetch")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // 6. Account deactivation blocks refresh immediately
    let (st, hdr, _) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"email":"rotate@example.invalid","password":"StrongPass123!"}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (refresh4, _) = extract_cookie_pair(&hdr, "mc_refresh").unwrap();
    sqlx::query("UPDATE users SET status = 'LOCKED' WHERE id = $1")
        .bind(user_id)
        .execute(&pool)
        .await
        .unwrap();
    let (st, _, _) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions/refresh")
            .header(header::COOKIE, format!("mc_refresh={refresh4}"))
            .header("x-requested-with", "fetch")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn oversized_body_returns_413_and_anti_hold_hogging_returns_422(pool: PgPool) {
    let (user_id, _) = seed_user(&pool, "hold@example.invalid", "CUSTOMER", "StrongPass123!").await;
    let token = seed_session_token(&pool, user_id).await;
    let (show1, seats1) = seed_showtime_with_seats(&pool, "HoldRoom1", 4).await;
    let (show2, seats2) = seed_showtime_with_seats(&pool, "HoldRoom2", 8).await;
    let (show3, seats3) = seed_showtime_with_seats(&pool, "HoldRoom3", 12).await;

    let app = router_with_config(pool.clone(), &test_config(false, false, vec![]));

    // 413 on oversized login body (> 16 KiB)
    let big_body = format!(
        "{{\"email\":\"a@b.com\",\"password\":\"{}\"}}",
        "x".repeat(20 * 1024)
    );
    let (status, _, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(big_body))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body["code"], "PAYLOAD_TOO_LARGE");

    // First hold on showtime 1 succeeds
    let (st, _, _) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/seat-holds")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header("idempotency-key", "hold_limit_key_0001")
            .body(Body::from(
                json!({"showtimeId": show1, "seatIds": [seats1[0]]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    // Second active hold on SAME showtime rejected (max_active_holds_per_showtime_per_customer = 1)
    let (st, _, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/seat-holds")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header("idempotency-key", "hold_limit_key_0002")
            .body(Body::from(
                json!({"showtimeId": show1, "seatIds": [seats1[1]]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "LIMIT_EXCEEDED");

    // Hold on showtime 2 succeeds (total = 2)
    let (st, _, _) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/seat-holds")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header("idempotency-key", "hold_limit_key_0003")
            .body(Body::from(
                json!({"showtimeId": show2, "seatIds": [seats2[0]]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    // Third active hold across showtimes rejected (max_active_holds_per_customer = 2)
    let (st, _, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/seat-holds")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header("idempotency-key", "hold_limit_key_0004")
            .body(Body::from(
                json!({"showtimeId": show3, "seatIds": [seats3[0]]}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "LIMIT_EXCEEDED");
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn webhook_key_rotation_event_id_dedup_and_stale_sent_at_reconciliation(pool: PgPool) {
    let fixed_now: DateTime<Utc> = "2026-12-20T10:00:00Z".parse().unwrap();
    let (user_id, _) = seed_user(&pool, "wh@example.invalid", "CUSTOMER", "StrongPass123!").await;
    let (show_pid, seats) = seed_showtime_with_seats(&pool, "WhRoom1", 5000).await;
    let show_id: i64 = sqlx::query_scalar("SELECT id FROM showtimes WHERE public_id::text = $1")
        .bind(&show_pid)
        .fetch_one(&pool)
        .await
        .unwrap();
    let hold_id: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (user_id, showtime_id, status, created_at, expires_at)
         VALUES ($1, $2, 'ACTIVE', $3, $4) RETURNING id",
    )
    .bind(user_id)
    .bind(show_id)
    .bind(fixed_now)
    .bind(fixed_now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let ss_id: i64 = sqlx::query_scalar(
        "SELECT ss.id FROM showtime_seats ss JOIN seats s ON s.id = ss.seat_id
         WHERE ss.showtime_id = $1 AND s.public_id::text = $2",
    )
    .bind(show_id)
    .bind(&seats[0])
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE showtime_seats SET status = 'HELD', held_hold_id = $2, held_until = $3 WHERE id = $1")
        .bind(ss_id)
        .bind(hold_id)
        .bind(fixed_now + Duration::minutes(10))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO seat_hold_selections (hold_id, showtime_seat_id) VALUES ($1, $2)")
        .bind(hold_id)
        .bind(ss_id)
        .execute(&pool)
        .await
        .unwrap();
    let quote_id: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, total_amount, snapshot, created_at, expires_at)
         VALUES ($1, $2, 1, 100000, 100000, '{}', $3, $4) RETURNING id",
    )
    .bind(hold_id)
    .bind(show_id)
    .bind(fixed_now)
    .bind(fixed_now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    let booking_id: i64 = sqlx::query_scalar(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, total_amount, status, created_at, expires_at)
         VALUES ($1, $2, $3, '{}', 100000, 100000, 'PENDING', $4, $5) RETURNING id",
    )
    .bind(user_id)
    .bind(hold_id)
    .bind(quote_id)
    .bind(fixed_now)
    .bind(fixed_now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, price, status)
         VALUES ($1, $2, 100000, 100000, 'ACTIVE')",
    )
    .bind(booking_id)
    .bind(ss_id)
    .execute(&pool)
    .await
    .unwrap();
    let payment_id: i64 = sqlx::query_scalar(
        "INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at, provider_merchant_code)
         VALUES ($1, 'SIMULATION', 'REF-NFR-01', 100000, 'PENDING', $2, 'medi-cine') RETURNING id",
    )
    .bind(booking_id)
    .bind(fixed_now + Duration::minutes(10))
    .fetch_one(&pool)
    .await
    .unwrap();

    let provider = PaymentProvider::with_key_ring(
        "medi-cine",
        "k2",
        [
            ("k2".to_owned(), "secret-new-key-value-2222".to_owned()),
            ("k1".to_owned(), "secret-old-key-value-1111".to_owned()),
        ],
    );
    let state = AppState::new(pool.clone())
        .with_clock(Arc::new(FixedClock(fixed_now)))
        .with_payment_provider(provider);
    let app = medi_cine_backend::http::router(state);

    // 1. Unknown keyId returns 97
    let bad_key_payload = sign_webhook(
        "secret-new-key-value-2222",
        BTreeMap::from([
            ("accountId".into(), "medi-cine".into()),
            ("providerRef".into(), "REF-NFR-01".into()),
            ("amount".into(), "100000".into()),
            ("responseCode".into(), "00".into()),
            ("statusCode".into(), "00".into()),
            ("transactionId".into(), "9001".into()),
            ("keyId".into(), "k_unknown".into()),
        ]),
    );
    let (st, _, ack) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/integrations/payments/gateway/webhook")
            .body(Body::from(bad_key_payload))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ack["RspCode"], "97");

    // 2. Stale sentAt (> 5 minutes) signed with PREVIOUS key k1 is accepted as 00,
    // durably saved, leaves booking PENDING, and queues JOB-PAYMENT-RECONCILE.
    let stale_ts = (fixed_now - Duration::minutes(10)).to_rfc3339();
    let stale_payload = sign_webhook(
        "secret-old-key-value-1111",
        BTreeMap::from([
            ("accountId".into(), "medi-cine".into()),
            ("providerRef".into(), "REF-NFR-01".into()),
            ("amount".into(), "100000".into()),
            ("responseCode".into(), "00".into()),
            ("statusCode".into(), "00".into()),
            ("transactionId".into(), "9001".into()),
            ("eventId".into(), "evt-stale-001".into()),
            ("sentAt".into(), stale_ts.clone()),
            ("keyId".into(), "k1".into()),
        ]),
    );
    let (st, _, ack) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/integrations/payments/gateway/webhook")
            .body(Body::from(stale_payload))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ack["RspCode"], "00");

    let booking_status: String = sqlx::query_scalar("SELECT status FROM bookings WHERE id = $1")
        .bind(booking_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(booking_status, "PENDING");

    let reconcile_queued: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox_events
         WHERE aggregate_type = 'PAYMENT' AND aggregate_id = $1 AND event_type = 'JOB-PAYMENT-RECONCILE'",
    )
    .bind(payment_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(reconcile_queued, 1);

    // 3. Replaying same eventId with a different sentAt (new canonical fingerprint) still returns 02
    let dup_event_payload = sign_webhook(
        "secret-new-key-value-2222",
        BTreeMap::from([
            ("accountId".into(), "medi-cine".into()),
            ("providerRef".into(), "REF-NFR-01".into()),
            ("amount".into(), "100000".into()),
            ("responseCode".into(), "00".into()),
            ("statusCode".into(), "00".into()),
            ("transactionId".into(), "9001".into()),
            ("eventId".into(), "evt-stale-001".into()),
            ("sentAt".into(), fixed_now.to_rfc3339()),
            ("keyId".into(), "k2".into()),
        ]),
    );
    let (st, _, ack) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/integrations/payments/gateway/webhook")
            .body(Body::from(dup_event_payload))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ack["RspCode"], "02");
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn sqli_unknown_fields_and_malicious_urls_are_rejected(pool: PgPool) {
    let (admin_id, _) =
        seed_user(&pool, "adm-sec@example.invalid", "ADMIN", "StrongPass123!").await;
    let admin_token = seed_session_token(&pool, admin_id).await;
    let app = router_with_config(pool, &test_config(false, false, vec![]));

    // SQLi attempt in movie search returns empty 200 safely
    let (st, _, body) = send(
        &app,
        Request::builder()
            .method("GET")
            .uri("/api/v1/movies?search=%27%20OR%201%3D1--")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["items"].as_array().unwrap().len(), 0);

    // Unknown query parameter rejected
    let (st, _, _) = send(
        &app,
        Request::builder()
            .method("GET")
            .uri("/api/v1/movies?sortBy=drop_table")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Unknown JSON field on login rejected 422
    let (st, _, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/api/v1/auth/sessions")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"email":"x@example.invalid","password":"pass","isAdmin":true}).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["code"], "VALIDATION_ERROR");

    // Malicious posterUrl / trailerUrl / backdropUrl rejected 422
    for bad_url in [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "http://insecure.example.com/poster.png",
        "https://user:pass@example.com/poster.png",
    ] {
        let (st, _, _) = send(
            &app,
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/movies")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {admin_token}"))
                .header(
                    "idempotency-key",
                    format!("bad_url_key_{}", Uuid::new_v4().simple()),
                )
                .body(Body::from(
                    json!({
                        "title": "URL Test Movie",
                        "durationMinutes": 100,
                        "ageRating": "T13",
                        "status": "NOW_SHOWING",
                        "genres": ["Drama"],
                        "supportedFormats": ["2D"],
                        "posterUrl": bad_url
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(
            st,
            StatusCode::UNPROCESSABLE_ENTITY,
            "expected rejection for {bad_url}"
        );
    }
}

#[test]
fn rate_limit_helpers_return_429_with_retry_after() {
    let limiters = RateLimiters {
        global_ip: WindowLimiter::new(1, 60),
        seat_hold: WindowLimiter::new(1, 600),
        payment_initiate: WindowLimiter::new(1, 60),
        payment_query: WindowLimiter::new(1, 60),
        ticket_lookup: WindowLimiter::new(1, 60),
        ..RateLimiters::default()
    };
    let ip = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1));
    let now = Utc::now();
    assert!(limiters.check_global_ip(ip, now).is_ok());
    assert_eq!(
        limiters.check_global_ip(ip, now).unwrap_err().status,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert!(limiters.check_seat_hold(1, now).is_ok());
    assert_eq!(
        limiters
            .check_seat_hold(1, now)
            .unwrap_err()
            .retry_after_seconds,
        Some(600)
    );
    assert!(limiters.check_payment_initiate(1, now).is_ok());
    assert_eq!(
        limiters.check_payment_initiate(1, now).unwrap_err().status,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert!(limiters.check_payment_query(1, now).is_ok());
    assert_eq!(
        limiters.check_payment_query(1, now).unwrap_err().status,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert!(limiters.check_ticket_lookup(1, now).is_ok());
    assert_eq!(
        limiters.check_ticket_lookup(1, now).unwrap_err().status,
        StatusCode::TOO_MANY_REQUESTS
    );
}
