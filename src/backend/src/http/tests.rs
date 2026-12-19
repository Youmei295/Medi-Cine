use super::*;
use crate::http::error::ApiError;
use crate::modules::identity::{Actor, Policy};
use argon2::{Argon2, PasswordHasher, password_hash::SaltString};
use axum::{
    body::{Body, to_bytes},
    extract::{ConnectInfo, Path},
    http::{Request, StatusCode},
};
use chrono::{DateTime, Duration, Utc};
use std::{
    net::SocketAddr,
    sync::Arc,
    sync::atomic::{AtomicI64, Ordering},
};
use tower::ServiceExt;

const SESSIONS: &str = "/api/v1/auth/sessions";
const SESSION: &str = "/api/v1/auth/session";

async fn request(
    app: &Router,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: &str,
    status: u16,
) -> Value {
    let mut req = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json")
        .extension(ConnectInfo(
            "127.0.0.1:12345".parse::<SocketAddr>().unwrap(),
        ));
    if let Some(token) = token {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body.to_owned())).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), status, "{method} {path}");
    let id = res.headers()["x-request-id"].to_str().unwrap().to_owned();
    uuid::Uuid::parse_str(&id).unwrap();
    if status == 429 {
        assert!(res.headers().contains_key("retry-after"));
    }
    let bytes = to_bytes(res.into_body(), 10240).await.unwrap();
    if status == 204 {
        assert!(bytes.is_empty());
        return Value::Null;
    }
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    if status >= 400 {
        assert_eq!(value["requestId"], id);
        assert!(value["details"].is_array());
        assert!(value["message"].is_string());
    }
    value
}

async fn check_policy(actor: Actor, Path(name): Path<String>) -> Result<StatusCode, ApiError> {
    let policy = match name.as_str() {
        "customer" => Policy::Customer,
        "staff" => Policy::StaffOrAdmin,
        "admin" => Policy::Admin,
        "cancel" => Policy::CancelShowtime,
        "refund" => Policy::ApproveRefund,
        _ => unreachable!(),
    };
    actor.authorize(policy, &name, "shw_demo_01").await?;
    Ok(StatusCode::NO_CONTENT)
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be01"))]
async fn session_lifecycle_and_authorization(pool: PgPool) {
    let fixture: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM showtimes s JOIN rooms r ON r.id=s.room_id
        JOIN movies m ON m.id=s.movie_id WHERE (s.public_id,r.public_id,m.public_id)=('shw_demo_01','rom_demo_01','mov_demo_01')
        AND s.status='ACTIVE' AND m.duration_min=120 AND s.start_time='2026-11-21T12:00:00Z')").fetch_one(&pool).await.unwrap();
    assert!(fixture);
    let password = "ExampleOnly123!";
    let hash = Argon2::default()
        .hash_password(
            password.as_bytes(),
            &SaltString::encode_b64(b"test fixture salt").unwrap(),
        )
        .unwrap()
        .to_string();
    let t0 = "2026-11-20T10:00:00Z"
        .parse::<DateTime<Utc>>()
        .unwrap()
        .timestamp();
    let clock = Arc::new(AtomicI64::new(t0));
    let app = crate::http::build(
        AppState {
            pool: pool.clone(),
            session_ttl: Duration::hours(8),
            now: Arc::new({
                let clock = clock.clone();
                move || DateTime::from_timestamp(clock.load(Ordering::SeqCst), 123456789).unwrap()
            }),
            login_limits: Arc::default(),
        },
        Router::new().route("/test/{name}", get(check_policy)),
    );
    for (method, path) in [
        ("GET", SESSION),
        ("DELETE", SESSION),
        ("GET", "/test/admin"),
    ] {
        assert_eq!(
            request(&app, method, path, None, "", 401).await["code"],
            "AUTH_REQUIRED"
        );
    }
    let mut tokens = Vec::new();
    for (role, id, email, name) in [
        (
            "CUSTOMER",
            "usr_demo_01",
            "customer@example.invalid",
            "Customer A",
        ),
        (
            "CUSTOMER",
            "usr_demo_02",
            "customerb@example.invalid",
            "Customer B",
        ),
        ("STAFF", "stf_demo_01", "staff@example.invalid", "Staff"),
        ("ADMIN", "adm_user_01", "admin@example.invalid", "Admin"),
    ] {
        sqlx::query("INSERT INTO users (public_id,role,email,full_name,password_hash) VALUES ($1,$2,$3,$4,$5)")
            .bind(id).bind(role).bind(email).bind(name).bind(&hash).execute(&pool).await.unwrap();
        let body = json!({"email":email,"password":password}).to_string();
        let login = request(&app, "POST", SESSIONS, None, &body, 200).await;
        assert_eq!(login["tokenType"], "Bearer");
        let token = login["accessToken"].as_str().unwrap();
        assert_eq!(token.len(), 64);
        let session = request(&app, "GET", SESSION, Some(token), "", 200).await;
        assert_eq!(
            session,
            json!({"expiresAt":"2026-11-20T18:00:00.123456Z","user":{"id":id,"displayName":name,"email":email,"role":role,"active":true}})
        );
        assert_eq!(login["user"], session["user"]);
        assert_eq!(login["expiresAt"], session["expiresAt"]);
        let stored: String = sqlx::query_scalar(
            "SELECT token_hash FROM sessions s JOIN users u ON s.user_id=u.id WHERE u.public_id=$1",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(stored, crate::modules::identity::digest(token));
        for (guard, allowed) in [
            ("customer", role == "CUSTOMER"),
            ("staff", role != "CUSTOMER"),
            ("admin", role == "ADMIN"),
        ] {
            let result = request(
                &app,
                "GET",
                &format!("/test/{guard}"),
                Some(token),
                "",
                if allowed { 204 } else { 403 },
            )
            .await;
            if !allowed {
                assert_eq!(result["code"], "ROLE_FORBIDDEN");
            }
        }
        tokens.push(token.to_owned());
    }
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    for body in [
        json!(["customer@example.invalid", password]),
        json!(null),
        json!(42),
        json!("text"),
    ] {
        assert_eq!(
            request(&app, "POST", SESSIONS, None, &body.to_string(), 422).await["code"],
            "VALIDATION_ERROR"
        );
    }
    for name in ["".to_owned(), "x".repeat(101)] {
        sqlx::query("UPDATE users SET full_name=$1 WHERE public_id='stf_demo_01'")
            .bind(name)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            request(
                &app,
                "POST",
                SESSIONS,
                None,
                &json!({"email":"staff@example.invalid","password":password}).to_string(),
                503
            )
            .await["code"],
            "SERVICE_UNAVAILABLE"
        );
        assert_eq!(
            request(&app, "GET", SESSION, Some(&tokens[2]), "", 503).await["code"],
            "SERVICE_UNAVAILABLE"
        );
    }
    let after: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);
    sqlx::query("UPDATE users SET full_name='Staff' WHERE public_id='stf_demo_01'")
        .execute(&pool)
        .await
        .unwrap();
    for email in [
        "invalid-without-at".to_owned(),
        format!("{}@example.invalid", "x".repeat(239)),
    ] {
        sqlx::query("UPDATE users SET email=$1 WHERE public_id='stf_demo_01'")
            .bind(email)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            request(&app, "GET", SESSION, Some(&tokens[2]), "", 503).await["code"],
            "SERVICE_UNAVAILABLE"
        );
    }
    sqlx::query("UPDATE users SET email='staff@example.invalid' WHERE public_id='stf_demo_01'")
        .execute(&pool)
        .await
        .unwrap();
    for (grant, allowed, denied) in [
        ("SHOWTIME_CANCEL", "cancel", "refund"),
        ("REFUND_APPROVE", "refund", "cancel"),
    ] {
        sqlx::query("DELETE FROM user_permissions")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO user_permissions SELECT id,$1 FROM users WHERE public_id='adm_user_01'",
        )
        .bind(grant)
        .execute(&pool)
        .await
        .unwrap();
        request(
            &app,
            "GET",
            &format!("/test/{allowed}"),
            Some(&tokens[3]),
            "",
            204,
        )
        .await;
        let error = request(
            &app,
            "GET",
            &format!("/test/{denied}"),
            Some(&tokens[3]),
            "",
            403,
        )
        .await;
        assert_eq!(error["code"], "PERMISSION_REQUIRED");
        let audited: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM audit_logs WHERE new_value->>'requestId'=$1 AND new_value->>'result'='PERMISSION_REQUIRED')")
            .bind(error["requestId"].as_str().unwrap()).fetch_one(&pool).await.unwrap();
        assert!(audited);
    }
    request(&app, "DELETE", SESSION, Some(&tokens[0]), "", 204).await;
    for method in ["GET", "DELETE"] {
        assert_eq!(
            request(&app, method, SESSION, Some(&tokens[0]), "", 401).await["code"],
            "AUTH_REQUIRED"
        );
    }
    sqlx::query("UPDATE users SET status='LOCKED' WHERE public_id='usr_demo_02'")
        .execute(&pool)
        .await
        .unwrap();
    request(&app, "GET", SESSION, Some(&tokens[1]), "", 401).await;
    for (email, pw) in [
        ("customerb@example.invalid", password),
        ("unknown@example.invalid", password),
        ("customer@example.invalid", "bad"),
    ] {
        assert_eq!(
            request(
                &app,
                "POST",
                SESSIONS,
                None,
                &json!({"email":email,"password":pw}).to_string(),
                401
            )
            .await["code"],
            "INVALID_CREDENTIALS"
        );
    }
    clock.store(t0 + 8 * 3600 - 1, Ordering::SeqCst);
    request(&app, "GET", SESSION, Some(&tokens[2]), "", 200).await;
    clock.fetch_add(1, Ordering::SeqCst);
    request(&app, "GET", SESSION, Some(&tokens[2]), "", 401).await;
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn uuid_accounts_use_shared_sessions(pool: PgPool) {
    let password = "ExampleOnly123!";
    let hash = Argon2::default()
        .hash_password(
            password.as_bytes(),
            &SaltString::encode_b64(b"uuid test salt").unwrap(),
        )
        .unwrap()
        .to_string();
    let id: String = sqlx::query_scalar(
        "INSERT INTO users (email,password_hash,full_name,role)
         VALUES ('uuid@example.invalid',$1,'UUID Customer','CUSTOMER') RETURNING public_id::text",
    )
    .bind(hash)
    .fetch_one(&pool)
    .await
    .unwrap();
    uuid::Uuid::parse_str(&id).unwrap();
    let app = crate::bootstrap::router::router(pool.clone(), Duration::hours(8));
    let login = request(
        &app,
        "POST",
        SESSIONS,
        None,
        &json!({"email":"uuid@example.invalid","password":password}).to_string(),
        200,
    )
    .await;
    assert_eq!(login["user"]["id"], id);
    let token = login["accessToken"].as_str().unwrap();
    let stored: String = sqlx::query_scalar("SELECT token_hash FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, crate::modules::identity::digest(token));
    let session = request(&app, "GET", SESSION, Some(token), "", 200).await;
    assert_eq!(session["user"], login["user"]);
    assert_eq!(session["expiresAt"], login["expiresAt"]);
    request(&app, "DELETE", SESSION, Some(token), "", 204).await;
    request(&app, "GET", SESSION, Some(token), "", 401).await;
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn public_routes_errors_and_probes(pool: PgPool) {
    let app = crate::bootstrap::router::router(pool.clone(), Duration::hours(8));
    assert_eq!(
        request(&app, "GET", "/health", None, "", 200).await["status"],
        "ok"
    );
    assert_eq!(
        request(&app, "GET", "/ready", None, "", 200).await["status"],
        "ready"
    );
    assert_eq!(
        request(&app, "GET", "/api/v1/capabilities", None, "", 200).await,
        json!({
        "aiEnabled":false,"pushEnabled":false,"holdTtlSeconds":600,"maxSeatsPerHold":8,
        "ageRatings":["P","K","T13","T16","T18"],"admissionPolicyConfigured":true})
    );
    request(&app, "GET", "/test/admin", None, "", 404).await;
    request(&app, "POST", SESSION, None, "", 405).await;
    assert_eq!(
        request(&app, "POST", SESSIONS, None, "{", 400).await["code"],
        "MALFORMED_REQUEST"
    );
    for (field, body) in [
        ("email", r#"{"password":"secret"}"#),
        ("password", r#"{"email":"customer@example.invalid"}"#),
    ] {
        let e = request(&app, "POST", SESSIONS, None, body, 422).await;
        assert_eq!(e["details"][0]["field"], field);
        assert!(e["details"][0]["reason"].is_string());
        assert!(!e.to_string().contains("secret"));
    }
    for _ in 3..20 {
        assert_eq!(
            request(&app, "POST", SESSIONS, None, "{}", 422).await["code"],
            "VALIDATION_ERROR"
        );
    }
    request(&app, "POST", SESSIONS, None, "{}", 429).await;
    pool.close().await;
    assert_eq!(
        request(&app, "GET", "/ready", None, "", 503).await["code"],
        "SERVICE_UNAVAILABLE"
    );
    request(&app, "GET", "/health", None, "", 200).await;
}
