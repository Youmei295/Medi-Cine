//! UC14 acceptance through the production router and the actual Cargo binary.
use axum::Router;
use chrono::Duration;
use medi_cine_backend::bootstrap::router::router;
use reqwest::{Client, Response};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    net::{SocketAddr, TcpListener},
    process::{Child, Command, Stdio},
    time::Duration as Timeout,
};
use uuid::Uuid;

struct Server {
    base: String,
    client: Client,
    task: Option<tokio::task::JoinHandle<()>>,
    process: Option<Child>,
}
impl Drop for Server {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
        if let Some(process) = &mut self.process {
            let _ = process.kill();
            let _ = process.wait();
        }
    }
}
impl Server {
    fn client() -> Client {
        Client::builder()
            .no_proxy()
            .timeout(Timeout::from_secs(10))
            .build()
            .unwrap()
    }
    async fn start(pool: PgPool) -> Self {
        let app: Router = router(pool, Duration::hours(8));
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
            client: Self::client(),
            task: Some(task),
            process: None,
        }
    }
    async fn binary(pool: &PgPool) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let mut database =
            url::Url::parse(&std::env::var("DATABASE_URL").expect("isolated PostgreSQL required"))
                .unwrap();
        database.set_path(pool.connect_options().get_database().unwrap());
        let mut command = Command::new(env!("CARGO_BIN_EXE_medi-cine-backend"));
        command
            .env("DATABASE_URL", database.as_str())
            .env("BIND_ADDR", addr.to_string())
            .env("SESSION_TTL_SECONDS", "28800")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let process = command.spawn().unwrap();
        let mut server = Self {
            base: format!("http://{addr}/api/v1"),
            client: Self::client(),
            task: None,
            process: Some(process),
        };
        tokio::time::timeout(Timeout::from_secs(15), async {
            loop {
                assert!(
                    server
                        .process
                        .as_mut()
                        .unwrap()
                        .try_wait()
                        .unwrap()
                        .is_none(),
                    "binary exited during startup"
                );
                if server
                    .client
                    .get(format!("http://{addr}/ready"))
                    .send()
                    .await
                    .is_ok_and(|r| r.status() == 200)
                {
                    break;
                }
                tokio::time::sleep(Timeout::from_millis(25)).await;
            }
        })
        .await
        .expect("binary readiness");
        server
    }
    async fn send(
        &self,
        method: &str,
        path: &str,
        actor: Option<&str>,
        body: Option<Value>,
        key: Option<&str>,
    ) -> Response {
        let mut request = self
            .client
            .request(method.parse().unwrap(), format!("{}{path}", self.base));
        if let Some(actor) = actor {
            request = request.bearer_auth(token(actor));
        }
        if let Some(key) = key {
            request = request.header("Idempotency-Key", key);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        request.send().await.unwrap()
    }
    async fn call(
        &self,
        method: &str,
        path: &str,
        actor: Option<&str>,
        body: Option<Value>,
        key: Option<&str>,
        expected: u16,
    ) -> Value {
        let response = self.send(method, path, actor, body, key).await;
        let status = response.status().as_u16();
        let request_id = response.headers()["x-request-id"]
            .to_str()
            .unwrap()
            .to_owned();
        let body: Value = response.json().await.unwrap();
        assert_eq!(status, expected, "{method} {path}: {body}");
        if expected >= 400 {
            assert_eq!(body["requestId"], request_id);
            assert!(body["details"].is_array());
        }
        body
    }
    async fn get(&self, path: &str, actor: Option<&str>, expected: u16) -> Value {
        self.call("GET", path, actor, None, None, expected).await
    }
    async fn post(&self, path: &str, actor: &str, body: Value, expected: u16) -> Value {
        self.call(
            "POST",
            path,
            Some(actor),
            Some(body),
            Some(&Uuid::new_v4().to_string()),
            expected,
        )
        .await
    }
}
fn token(actor: &str) -> String {
    format!("uc14-session-{actor}-token-0123456789abcdef")
}
async fn movie(pool: &PgPool, name: &str) -> String {
    sqlx::query_scalar("SELECT public_id::text FROM movies WHERE title=$1")
        .bind(format!("UC14 {name}"))
        .fetch_one(pool)
        .await
        .unwrap()
}
async fn snapshot(pool: &PgPool) -> String {
    sqlx::query_scalar("SELECT md5(jsonb_build_object('bookings',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM bookings x),'payments',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM payments x),'tickets',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM tickets x),'inventory',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM showtime_seats x))::text)").fetch_one(pool).await.unwrap()
}
fn public_review(review: &Value) {
    let mut fields = review
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect::<Vec<_>>();
    fields.sort();
    assert_eq!(
        fields,
        vec![
            "createdAt",
            "displayName",
            "id",
            "movieId",
            "rating",
            "text"
        ]
    );
    assert!(review["createdAt"].as_str().unwrap().ends_with('Z'));
    assert!(
        review["displayName"]
            .as_str()
            .unwrap()
            .starts_with("Author ")
    );
}
async fn happy_path(server: &Server, pool: &PgPool) {
    let mid = movie(pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let eligibility = format!("/movies/{mid}/review-eligibility");
    let before = snapshot(pool).await;
    let detail = server.get(&format!("/movies/{mid}"), None, 200).await;
    assert_eq!(detail["averageRating"], Value::Null);
    assert_eq!(detail["reviewCount"], 0);
    assert_eq!(
        server.get(&path, None, 200).await,
        json!({"items":[],"nextCursor":null})
    );
    assert_eq!(
        server.get(&eligibility, Some("alice"), 200).await,
        json!({"eligible":true,"reason":"ELIGIBLE"})
    );
    let alice = server
        .post(
            &path,
            "alice",
            json!({"rating":4,"text":"Great film."}),
            201,
        )
        .await;
    public_review(&alice);
    assert_eq!(alice["movieId"], mid);
    assert_eq!(alice["text"], "Great film.");
    let bob = server.post(&path, "bob", json!({"rating":5}), 201).await;
    public_review(&bob);
    assert_eq!(bob["text"], "");
    assert_eq!(
        server.get(&eligibility, Some("alice"), 200).await,
        json!({"eligible":false,"reason":"ALREADY_REVIEWED"})
    );
    let list = server.get(&path, None, 200).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert!(list["nextCursor"].is_null());
    for item in list["items"].as_array().unwrap() {
        public_review(item);
    }
    let detail = server.get(&format!("/movies/{mid}"), None, 200).await;
    assert_eq!(detail["averageRating"], 4.5);
    assert_eq!(detail["reviewCount"], 2);
    let catalogue = server.get("/movies", None, 200).await;
    let entry = catalogue["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == mid)
        .unwrap();
    assert_eq!(entry["averageRating"], 4.5);
    assert_eq!(entry["reviewCount"], 2);
    assert_eq!(
        snapshot(pool).await,
        before,
        "review operations changed booking/payment/ticket data"
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_happy_path_and_public_aggregate(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    happy_path(&server, &pool).await;
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_integrated_binary(pool: PgPool) {
    let server = Server::binary(&pool).await;
    happy_path(&server, &pool).await;
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_eligibility_ownership_and_payment_matrix(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    let mid = movie(&pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let eligibility = format!("/movies/{mid}/review-eligibility");
    let before = snapshot(&pool).await;
    for actor in [
        "unused",
        "cancelled",
        "unpaid",
        "unverified",
        "pending",
        "foreign",
        "othermovie",
        "mixed",
    ] {
        assert_eq!(
            server.get(&eligibility, Some(actor), 200).await,
            json!({"eligible":false,"reason":"NO_USED_TICKET"}),
            "actor={actor}"
        );
        assert_eq!(
            server.post(&path, actor, json!({"rating":5}), 403).await["code"],
            "REVIEW_INELIGIBLE"
        );
    }
    server.post(&path, "multi", json!({"rating":3}), 201).await;
    assert_eq!(
        server.post(&path, "multi", json!({"rating":5}), 409).await["code"],
        "REVIEW_ALREADY_EXISTS"
    );
    let history = movie(&pool, "history").await;
    server
        .post(
            &format!("/movies/{history}/reviews"),
            "history",
            json!({"rating":5}),
            201,
        )
        .await;
    assert_eq!(
        server
            .get(&format!("/movies/{history}/reviews"), None, 200)
            .await["items"][0]["rating"],
        5
    );
    assert_eq!(snapshot(&pool).await, before);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_validation_authentication_and_database_failure(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    let mid = movie(&pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let eligibility = format!("/movies/{mid}/review-eligibility");
    for actor in [None, Some("expired"), Some("revoked"), Some("locked")] {
        assert_eq!(
            server.get(&eligibility, actor, 401).await["code"],
            "AUTH_REQUIRED"
        );
        server
            .call(
                "POST",
                &path,
                actor,
                Some(json!({"rating":5})),
                Some("valid-review-key-00001"),
                401,
            )
            .await;
    }
    for actor in ["staff", "admin"] {
        assert_eq!(
            server.get(&eligibility, Some(actor), 403).await["code"],
            "ROLE_FORBIDDEN"
        );
        assert_eq!(
            server.post(&path, actor, json!({"rating":5}), 403).await["code"],
            "ROLE_FORBIDDEN"
        );
    }
    for body in [
        json!({}),
        json!({"rating":0}),
        json!({"rating":6}),
        json!({"rating":3.5}),
        json!({"rating":"5"}),
        json!({"rating":5,"text":null}),
        json!({"rating":5,"text":"x".repeat(2001)}),
        json!({"rating":5,"userId":"other"}),
    ] {
        assert_eq!(
            server.post(&path, "alice", body, 422).await["code"],
            "VALIDATION_ERROR"
        );
    }
    for key in [None, Some("short"), Some("bad-key-value-0000!")] {
        server
            .call(
                "POST",
                &path,
                Some("alice"),
                Some(json!({"rating":5})),
                key,
                400,
            )
            .await;
    }
    let malformed = server
        .client
        .post(format!("{}{path}", server.base))
        .bearer_auth(token("alice"))
        .header("Content-Type", "application/json")
        .body("{")
        .send()
        .await
        .unwrap();
    assert_eq!(malformed.status(), 400);
    let missing = format!("/movies/{}/reviews", Uuid::new_v4());
    assert_eq!(
        server.get(&missing, None, 404).await["code"],
        "MOVIE_NOT_FOUND"
    );
    server
        .post(&missing, "alice", json!({"rating":5}), 404)
        .await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM reviews")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    pool.close().await;
    for route in [&path, &eligibility, &format!("/movies/{mid}")] {
        assert_eq!(
            server
                .get(
                    route,
                    if route == &eligibility {
                        Some("alice")
                    } else {
                        None
                    },
                    503
                )
                .await["code"],
            "SERVICE_UNAVAILABLE"
        );
    }
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_idempotency_and_duplicate_races(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    let mid = movie(&pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let key = "uc14-original-key-000001";
    let body = json!({"rating":4,"text":"Original"});
    let first = server
        .call(
            "POST",
            &path,
            Some("alice"),
            Some(body.clone()),
            Some(key),
            201,
        )
        .await;
    sqlx::query("UPDATE users SET full_name='Author changed' WHERE email='alice@uc14.invalid'")
        .execute(&pool)
        .await
        .unwrap();
    let replay = server
        .send("POST", &path, Some("alice"), Some(body.clone()), Some(key))
        .await;
    assert_eq!(replay.status(), 201);
    assert_eq!(replay.headers()["idempotency-replayed"], "true");
    assert_eq!(replay.json::<Value>().await.unwrap(), first);
    assert_eq!(
        server
            .call(
                "POST",
                &path,
                Some("alice"),
                Some(json!({"rating":5})),
                Some(key),
                409
            )
            .await["code"],
        "IDEMPOTENCY_KEY_REUSED"
    );
    let other = movie(&pool, "other").await;
    assert_eq!(
        server
            .call(
                "POST",
                &format!("/movies/{other}/reviews"),
                Some("alice"),
                Some(body),
                Some(key),
                409
            )
            .await["code"],
        "IDEMPOTENCY_KEY_REUSED"
    );
    let key1 = Uuid::new_v4().to_string();
    let key2 = Uuid::new_v4().to_string();
    let (a, b) = tokio::join!(
        server.send(
            "POST",
            &path,
            Some("bob"),
            Some(json!({"rating":5})),
            Some(&key1)
        ),
        server.send(
            "POST",
            &path,
            Some("bob"),
            Some(json!({"rating":5})),
            Some(&key2)
        )
    );
    let mut statuses = [a.status().as_u16(), b.status().as_u16()];
    statuses.sort();
    assert_eq!(statuses, [201, 409]);
    let key = "uc14-same-key-race-00001";
    let (a, b) = tokio::join!(
        server.send(
            "POST",
            &path,
            Some("multi"),
            Some(json!({"rating":3})),
            Some(key)
        ),
        server.send(
            "POST",
            &path,
            Some("multi"),
            Some(json!({"rating":3})),
            Some(key)
        )
    );
    for response in [a, b] {
        assert!([201, 409].contains(&response.status().as_u16()));
    }
    server
        .call(
            "POST",
            &path,
            Some("multi"),
            Some(json!({"rating":3})),
            Some(key),
            201,
        )
        .await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM reviews")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 3);
    let detail = server.get(&format!("/movies/{mid}"), None, 200).await;
    assert_eq!(detail["reviewCount"], 3);
    assert_eq!(detail["averageRating"], 4.0);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_preview_is_advisory_and_public_pagination(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    let mid = movie(&pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let eligibility = format!("/movies/{mid}/review-eligibility");
    assert_eq!(
        server.get(&eligibility, Some("alice"), 200).await["eligible"],
        true
    );
    sqlx::query("UPDATE payments p SET verification_status='CONFLICT' FROM bookings b JOIN users u ON u.id=b.user_id WHERE p.booking_id=b.id AND u.email='alice@uc14.invalid'").execute(&pool).await.unwrap();
    server.post(&path, "alice", json!({"rating":5}), 403).await;
    for actor in ["bob", "multi"] {
        server
            .post(
                &path,
                actor,
                json!({"rating":5,"text":"x".repeat(2000)}),
                201,
            )
            .await;
    }
    let first = server.get(&format!("{path}?limit=1"), None, 200).await;
    let cursor = first["nextCursor"].as_str().unwrap();
    let mut next = url::Url::parse(&format!("{}{path}", server.base)).unwrap();
    next.query_pairs_mut()
        .append_pair("limit", "1")
        .append_pair("cursor", cursor);
    let response = server.client.get(next).send().await.unwrap();
    assert_eq!(response.status(), 200);
    let second: Value = response.json().await.unwrap();
    assert_ne!(first["items"][0]["id"], second["items"][0]["id"]);
    assert!(second["nextCursor"].is_null());
    let other = movie(&pool, "other").await;
    assert_eq!(
        server
            .get(
                &format!("/movies/{other}/reviews?cursor={cursor}"),
                None,
                400
            )
            .await["code"],
        "INVALID_CURSOR"
    );
    for query in ["limit=0", "limit=101", "sort=rating", "limit=1&limit=2"] {
        assert_eq!(
            server.get(&format!("{path}?{query}"), None, 400).await["code"],
            "INVALID_QUERY"
        );
    }
    for query in ["cursor=", "cursor=invalid"] {
        assert_eq!(
            server.get(&format!("{path}?{query}"), None, 400).await["code"],
            "INVALID_CURSOR"
        );
    }
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_distinct_authors_commit_without_lost_totals(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    let mid = movie(&pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let akey = Uuid::new_v4().to_string();
    let bkey = Uuid::new_v4().to_string();
    let (a, b) = tokio::join!(
        server.send(
            "POST",
            &path,
            Some("alice"),
            Some(json!({"rating":4})),
            Some(&akey)
        ),
        server.send(
            "POST",
            &path,
            Some("bob"),
            Some(json!({"rating":5})),
            Some(&bkey)
        )
    );
    assert_eq!(a.status(), 201);
    assert_eq!(b.status(), 201);
    let detail = server.get(&format!("/movies/{mid}"), None, 200).await;
    assert_eq!(detail["averageRating"], 4.5);
    assert_eq!(detail["reviewCount"], 2);
    assert_eq!(
        server.get(&path, None, 200).await["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc14"))]
async fn uc14_waiting_submission_rechecks_changed_payment(pool: PgPool) {
    let server = Server::start(pool.clone()).await;
    let mid = movie(&pool, "film").await;
    let path = format!("/movies/{mid}/reviews");
    let mut fence = pool.begin().await.unwrap();
    let pid:i64=sqlx::query_scalar("SELECT p.id FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN users u ON u.id=b.user_id WHERE u.email='alice@uc14.invalid' FOR UPDATE OF p").fetch_one(&mut *fence).await.unwrap();
    let request = server
        .client
        .post(format!("{}{path}", server.base))
        .bearer_auth(token("alice"))
        .header("Idempotency-Key", Uuid::new_v4().to_string())
        .json(&json!({"rating":5}));
    let submission = tokio::spawn(async move { request.send().await.unwrap() });
    tokio::time::timeout(Timeout::from_secs(5),async {
        loop {
            let waiting:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR SHARE OF b,p,t%')").fetch_one(&pool).await.unwrap();
            if waiting {break;}tokio::task::yield_now().await;
        }
    }).await.expect("submission must reach authoritative payment lock");
    sqlx::query("UPDATE payments SET verification_status='CONFLICT' WHERE id=$1")
        .bind(pid)
        .execute(&mut *fence)
        .await
        .unwrap();
    fence.commit().await.unwrap();
    let response = submission.await.unwrap();
    assert_eq!(response.status(), 403);
    assert_eq!(
        response.json::<Value>().await.unwrap()["code"],
        "REVIEW_INELIGIBLE"
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM reviews")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
