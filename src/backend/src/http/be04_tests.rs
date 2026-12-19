//! HTTP acceptance against the production router; no replacement domain handlers.
use super::*;
use argon2::{Argon2, PasswordHasher, password_hash::SaltString};
use chrono::{DateTime, Duration};
use reqwest::{Client, Method};
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
};

const MOVIE: &str = "04000000-0000-0000-0000-000000000001";
const SOON: &str = "04000000-0000-0000-0000-000000000002";
const HIDDEN: &str = "04000000-0000-0000-0000-000000000003";
const SLOT: &str = "04000000-0000-0000-0000-000000000021";
const SESSION: &str = "/auth/session";
const PASSWORD: &str = "BE04ExampleOnly123!";

struct Server {
    base: String,
    client: Client,
    clock: Arc<AtomicI64>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Server {
    async fn start(pool: PgPool) -> Self {
        let clock = Arc::new(AtomicI64::new(
            "2026-11-20T10:00:00Z"
                .parse::<DateTime<chrono::Utc>>()
                .unwrap()
                .timestamp(),
        ));
        let app = build(
            AppState {
                pool,
                session_ttl: Duration::hours(8),
                login_limits: Arc::default(),
                now: Arc::new({
                    let clock = clock.clone();
                    move || DateTime::from_timestamp(clock.load(Ordering::SeqCst), 0).unwrap()
                }),
            },
            Router::new(),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap();
        });
        Self {
            base,
            client: Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(5))
                .build()
                .unwrap(),
            clock,
            task,
        }
    }
    async fn call(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
        status: u16,
    ) -> Value {
        let mut request = self
            .client
            .request(method.clone(), format!("{}{path}", self.base));
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        assert_eq!(response.status().as_u16(), status, "{method} {path}");
        let id = response.headers()["x-request-id"]
            .to_str()
            .unwrap()
            .to_owned();
        assert!(!id.is_empty());
        let bytes = response.bytes().await.unwrap();
        if status == 204 {
            assert!(bytes.is_empty());
            return Value::Null;
        }
        let value: Value = serde_json::from_slice(&bytes).unwrap();
        if status >= 400 {
            assert_eq!(value["requestId"], id);
            assert!(value["code"].is_string());
            assert!(value["message"].is_string());
            assert!(value["details"].is_array());
        }
        value
    }
    async fn get(&self, path: &str, status: u16) -> Value {
        self.call(Method::GET, path, None, None, status).await
    }
    async fn login(&self, email: &str, password: &str, status: u16) -> Value {
        self.call(
            Method::POST,
            "/auth/sessions",
            None,
            Some(json!({"email":email,"password":password})),
            status,
        )
        .await
    }
}

async fn staff(pool: &PgPool) {
    let hash = Argon2::default()
        .hash_password(
            PASSWORD.as_bytes(),
            &SaltString::encode_b64(b"be04 test fixture salt").unwrap(),
        )
        .unwrap()
        .to_string();
    for (email, status) in [
        ("be04@example.invalid", "ACTIVE"),
        ("locked-be04@example.invalid", "LOCKED"),
    ] {
        sqlx::query("INSERT INTO users (email,password_hash,full_name,role,status) VALUES ($1,$2,'BE04 Staff','STAFF',$3)")
            .bind(email).bind(&hash).bind(status).execute(pool).await.unwrap();
    }
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn be04_staff_session_http(pool: PgPool) {
    staff(&pool).await;
    let app = Server::start(pool.clone()).await;
    assert_eq!(app.get(SESSION, 401).await["code"], "AUTH_REQUIRED");
    for email in [
        "be04@example.invalid",
        "locked-be04@example.invalid",
        "unknown@example.invalid",
    ] {
        assert_eq!(
            app.login(email, "wrong", 401).await["code"],
            "INVALID_CREDENTIALS"
        );
    }
    assert_eq!(
        app.login("locked-be04@example.invalid", PASSWORD, 401)
            .await["code"],
        "INVALID_CREDENTIALS"
    );
    let bad = app
        .call(Method::POST, "/auth/sessions", None, Some(json!({})), 422)
        .await;
    assert_eq!(bad["code"], "VALIDATION_ERROR");
    let login = app.login("be04@example.invalid", PASSWORD, 200).await;
    assert_eq!(login["tokenType"], "Bearer");
    assert_eq!(login["user"]["role"], "STAFF");
    uuid::Uuid::parse_str(login["user"]["id"].as_str().unwrap()).unwrap();
    let token = login["accessToken"].as_str().unwrap();
    let info = app.call(Method::GET, SESSION, Some(token), None, 200).await;
    assert_eq!(
        info,
        json!({"user":login["user"],"expiresAt":login["expiresAt"]})
    );
    let digest: String = sqlx::query_scalar("SELECT token_hash FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(digest, crate::modules::identity::digest(token));
    app.call(Method::DELETE, SESSION, Some(token), None, 204)
        .await;
    app.call(Method::GET, SESSION, Some(token), None, 401).await;
    let login = app.login("be04@example.invalid", PASSWORD, 200).await;
    app.clock.fetch_add(8 * 3600, Ordering::SeqCst);
    app.call(
        Method::GET,
        SESSION,
        login["accessToken"].as_str(),
        None,
        401,
    )
    .await;
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn be04_fixture_and_session_db_failure(pool: PgPool) {
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM showtime_seats")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 4);
    let app = Server::start(pool.clone()).await;
    pool.close().await;
    assert_eq!(
        app.login("be04@example.invalid", PASSWORD, 503).await["code"],
        "SERVICE_UNAVAILABLE"
    );
}

fn page(value: &Value) -> &Vec<Value> {
    assert!(value.get("nextCursor").is_some());
    value["items"].as_array().expect("contract page.items")
}

async fn discovery_snapshot(pool: &PgPool) -> Value {
    sqlx::query_scalar("SELECT jsonb_build_object('movies', (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM movies m), 'showtimes', (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM showtimes s), 'seats', (SELECT jsonb_agg(to_jsonb(s) ORDER BY showtime_id,seat_id) FROM showtime_seats s))")
        .fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn be04_showtimes_count_free_seats(pool: PgPool) {
    staff(&pool).await;
    let app = Server::start(pool.clone()).await;
    let free = async || {
        let slots = app.get("/showtimes", 200).await;
        let one = app.get(&format!("/showtimes/{SLOT}"), 200).await;
        assert_eq!(slots["items"][0], one);
        one["availableSeats"].as_i64().unwrap()
    };
    assert_eq!(free().await, 1);
    // A running hold takes the seat; an overdue one no longer does, even before the cleanup job runs.
    for (expires, expected) in [("2026-11-20T10:05Z", 0), ("2026-11-20T09:55Z", 1)] {
        sqlx::query("WITH hold AS (INSERT INTO seat_holds(user_id,showtime_id,created_at,expires_at) SELECT (SELECT min(id) FROM users),id,'2026-11-20T09:00Z',$2::timestamptz FROM showtimes WHERE public_id::text=$1 RETURNING id,showtime_id) UPDATE showtime_seats ss SET status='HELD',held_hold_id=hold.id,held_until=$2::timestamptz FROM hold WHERE ss.showtime_id=hold.showtime_id")
            .bind(SLOT)
            .bind(expires)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(free().await, expected, "{expires}");
    }
    sqlx::query("UPDATE showtime_seats SET status='SOLD'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(free().await, 0);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn be04_discovery_http(pool: PgPool) {
    staff(&pool).await;
    let before = discovery_snapshot(&pool).await;
    let app = Server::start(pool.clone()).await;
    let movies = app.get("/movies", 200).await;
    assert_eq!(page(&movies).len(), 2);
    assert!(!page(&movies).iter().any(|m| m["id"] == HIDDEN));
    let found = app
        .get(
            "/movies?search=%20example%20&genre=drama&status=NOW_SHOWING",
            200,
        )
        .await;
    assert_eq!(page(&found).len(), 1);
    assert_eq!(found["items"][0]["id"], MOVIE);
    let soon = app.get("/movies?status=COMING_SOON", 200).await;
    assert_eq!(soon["items"][0]["id"], SOON);
    let empty = app.get("/movies?search=NoMatch", 200).await;
    assert_eq!(empty, json!({"items":[],"nextCursor":null}));
    let first = app.get("/movies?limit=1", 200).await;
    assert_eq!(page(&first).len(), 1);
    let cursor = first["nextCursor"]
        .as_str()
        .expect("second movie needs cursor");
    let path = reqwest::Url::parse_with_params(
        &format!("{}/movies", app.base),
        &[("limit", "1"), ("cursor", cursor)],
    )
    .unwrap();
    let second = app
        .get(&format!("/movies?{}", path.query().unwrap()), 200)
        .await;
    assert_eq!(page(&second).len(), 1);
    assert_ne!(first["items"][0]["id"], second["items"][0]["id"]);
    assert_eq!(app.get(&format!("/movies/{MOVIE}"), 200).await["id"], MOVIE);
    for id in [HIDDEN, "04000000-0000-0000-0000-000000000099"] {
        assert_eq!(
            app.get(&format!("/movies/{id}"), 404).await["code"],
            "MOVIE_NOT_FOUND"
        );
    }
    for path in [
        "/movies?search=",
        "/movies?limit=0",
        "/movies?status=INACTIVE",
        "/showtimes?date=invalid",
        "/showtimes?format=4D",
    ] {
        assert_eq!(app.get(path, 400).await["code"], "INVALID_QUERY");
    }
    assert_eq!(
        app.get("/movies?cursor=invalid", 400).await["code"],
        "INVALID_CURSOR"
    );
    let slots = app.get("/showtimes", 200).await;
    assert_eq!(page(&slots).len(), 2);
    assert_eq!(slots["items"][0]["id"], SLOT);
    let first_slot = app.get("/showtimes?limit=1", 200).await;
    assert_eq!(page(&first_slot).len(), 1);
    let cursor = first_slot["nextCursor"]
        .as_str()
        .expect("second slot needs cursor");
    let url = reqwest::Url::parse_with_params(
        &format!("{}/showtimes", app.base),
        &[("limit", "1"), ("cursor", cursor)],
    )
    .unwrap();
    let next_slot = app
        .get(&format!("/showtimes?{}", url.query().unwrap()), 200)
        .await;
    assert_eq!(page(&next_slot).len(), 1);
    assert_eq!(next_slot["items"][0], slots["items"][1]);
    assert!(next_slot["nextCursor"].is_null());
    assert_eq!(
        app.get("/showtimes?cursor=invalid", 400).await["code"],
        "INVALID_CURSOR"
    );
    assert_eq!(
        slots["items"][1]["id"],
        "04000000-0000-0000-0000-000000000022"
    );
    let filtered=app.get(&format!("/showtimes?movieId={MOVIE}&roomId=04000000-0000-0000-0000-000000000011&date=2026-11-21&format=3D"),200).await;
    assert_eq!(page(&filtered).len(), 1);
    assert_eq!(filtered["items"][0]["id"], slots["items"][1]["id"]);
    let empty = app.get(&format!("/showtimes?movieId={SOON}"), 200).await;
    assert_eq!(empty, json!({"items":[],"nextCursor":null}));
    assert_eq!(
        app.get(&format!("/showtimes/{SLOT}"), 200).await,
        slots["items"][0]
    );
    assert_eq!(
        app.get("/showtimes/04000000-0000-0000-0000-000000000099", 404)
            .await["code"],
        "SHOWTIME_NOT_FOUND"
    );
    let login = app.login("be04@example.invalid", PASSWORD, 200).await;
    let token = login["accessToken"].as_str();
    assert_eq!(
        app.call(Method::GET, SESSION, token, None, 200).await["user"]["role"],
        "STAFF"
    );
    app.call(Method::DELETE, SESSION, token, None, 204).await;
    app.call(Method::GET, SESSION, token, None, 401).await;
    let unchanged: i64 =
        sqlx::query_scalar("SELECT count(*) FROM showtime_seats WHERE status='AVAILABLE'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(unchanged, 4);
    assert_eq!(discovery_snapshot(&pool).await, before);
    pool.close().await;
    for path in [
        "/movies",
        &format!("/movies/{MOVIE}"),
        "/showtimes",
        &format!("/showtimes/{SLOT}"),
    ] {
        assert_eq!(app.get(path, 503).await["code"], "SERVICE_UNAVAILABLE");
    }
}
