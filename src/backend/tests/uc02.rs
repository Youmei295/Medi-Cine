use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use axum::http::StatusCode;
use chrono::{DateTime, TimeDelta, Utc};
use futures_util::{SinkExt, StreamExt};
use medi_cine_backend::{
    clock::{Clock, FixedClock},
    http::router,
    jobs::hold_expiry,
    state::AppState,
};
use reqwest::{Client, Method};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Barrier,
    task::JoinHandle,
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};

const OWNER: &str = "usr_demo_01";
const OTHER: &str = "usr_demo_02";
const PROTOCOL: &str = "medi-cine.seats.v1";
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn initial_time() -> DateTime<Utc> {
    "2026-11-20T10:00:00Z".parse().unwrap()
}

struct ElapsedClock(Instant);

impl Clock for ElapsedClock {
    fn now(&self) -> DateTime<Utc> {
        initial_time() + TimeDelta::from_std(self.0.elapsed()).unwrap()
    }
}

struct Fixture {
    base: String,
    server: JoinHandle<()>,
    client: Client,
    showtime: String,
    seats: [String; 2],
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Fixture {
    async fn start(pool: &PgPool, clock: Arc<dyn Clock>) -> Self {
        let (showtime, first, second) = sqlx::query_as(
            "SELECT be02_demo.id('shw_demo_01')::text, be02_demo.id('seat_a01')::text, be02_demo.id('seat_a02')::text",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        // This test specifically verifies the PostgreSQL lock fence under 60 concurrent contenders
        // sharing two fixture accounts (NFR-02).
        let limiters = medi_cine_backend::http::middleware::rate_limit::RateLimiters {
            seat_hold: medi_cine_backend::http::middleware::rate_limit::WindowLimiter::new(
                1000, 600,
            ),
            ..Default::default()
        };
        let app = router(
            AppState::new(pool.clone())
                .with_clock(clock)
                .with_rate_limiters(Arc::new(limiters)),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = listener.local_addr().unwrap().to_string();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        Self {
            base,
            server,
            client,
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
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut request = self
            .client
            .request(method, format!("http://{}/api/v1{path}", self.base));
        if let Some(actor) = actor {
            request = request.bearer_auth(format!("be02-test-session:{actor}"));
        }
        if let Some(key) = key {
            request = request.header("Idempotency-Key", key);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status();
        let body = response.bytes().await.unwrap();
        (
            status,
            if body.is_empty() {
                Value::Null
            } else {
                serde_json::from_slice(&body).unwrap()
            },
        )
    }

    async fn hold(&self, actor: &str, key: &str, seats: &[String]) -> (StatusCode, Value) {
        self.request(
            Method::POST,
            "/seat-holds",
            Some(actor),
            Some(key),
            Some(json!({"showtimeId": self.showtime, "seatIds": seats})),
        )
        .await
    }

    async fn read_hold(&self, hold: &Value, actor: &str) -> (StatusCode, Value) {
        self.request(
            Method::GET,
            &format!("/seat-holds/{}", id(hold)),
            Some(actor),
            None,
            None,
        )
        .await
    }

    async fn release(&self, hold: &Value, actor: &str, key: &str) -> (StatusCode, Value) {
        self.request(
            Method::DELETE,
            &format!("/seat-holds/{}", id(hold)),
            Some(actor),
            Some(key),
            None,
        )
        .await
    }

    async fn map(&self) -> Value {
        let (status, body) = self
            .request(
                Method::GET,
                &format!("/showtimes/{}/seats", self.showtime),
                None,
                None,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn socket(&self) -> Socket {
        let mut request = format!("ws://{}/api/v1/realtime/seats", self.base)
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("sec-websocket-protocol", PROTOCOL.parse().unwrap());
        request
            .headers_mut()
            .insert("origin", format!("http://{}", self.base).parse().unwrap());
        let (socket, response) = connect_async(request).await.unwrap();
        assert_eq!(response.headers()["sec-websocket-protocol"], PROTOCOL);
        socket
    }
}

fn id(hold: &Value) -> &str {
    hold["id"].as_str().unwrap()
}

async fn send(socket: &mut Socket, command: Value) {
    socket
        .send(Message::Text(command.to_string().into()))
        .await
        .unwrap();
}

async fn receive(socket: &mut Socket) -> Value {
    let message = timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    serde_json::from_str(message.to_text().unwrap()).unwrap()
}

async fn subscribe(socket: &mut Socket, snapshot: &Value) -> Value {
    send(
        socket,
        json!({
            "type": "subscribe", "requestId": "req_uc02_sub", "showtimeId": snapshot["showtimeId"],
            "streamEpoch": snapshot["streamEpoch"], "afterVersion": snapshot["version"]
        }),
    )
    .await;
    receive(socket).await
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_seat_race(pool: PgPool) {
    // Allow both shared fixture actors to contend past the per-customer hold quota so this test
    // exercises the PostgreSQL seat conflict lock fence across all 60 simultaneous requests.
    sqlx::query(
        "UPDATE system_settings SET value = '100'::jsonb
         WHERE key IN ('max_active_holds_per_showtime_per_customer', 'max_active_holds_per_customer')",
    )
    .execute(&pool)
    .await
    .unwrap();
    const REQUESTS: usize = 60;
    let app_pool = || {
        PgPoolOptions::new()
            .max_connections(32)
            .connect_lazy_with((*pool.connect_options()).clone())
    };
    let clock = Arc::new(FixedClock::new(initial_time()));
    let servers = [
        Arc::new(Fixture::start(&app_pool(), clock.clone()).await),
        Arc::new(Fixture::start(&app_pool(), clock).await),
    ];
    let mut blocker = pool.begin().await.unwrap();
    sqlx::query(
        "SELECT id FROM showtimes WHERE public_id = be02_demo.id('shw_demo_01') FOR UPDATE",
    )
    .execute(&mut *blocker)
    .await
    .unwrap();
    let start = Arc::new(Barrier::new(REQUESTS + 1));
    let mut tasks = tokio::task::JoinSet::new();
    for index in 0..REQUESTS {
        let server = servers[index % servers.len()].clone();
        let start = start.clone();
        tasks.spawn(async move {
            let actor = if index % 2 == 0 { OWNER } else { OTHER };
            start.wait().await;
            server
                .hold(
                    actor,
                    &format!("uc02_seat_race_{index:03}"),
                    &server.seats[..1],
                )
                .await
        });
    }
    start.wait().await;
    // Observe at least 50 actual HTTP requests queued at the database fence before releasing it.
    let waiting = timeout(Duration::from_secs(15), async {
        loop {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
                 AND wait_event_type = 'Lock'
                 AND query LIKE 'SELECT id, status, start_time FROM showtimes%FOR UPDATE'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            if waiting >= 50 {
                break waiting;
            }
            sleep(Duration::from_millis(25)).await;
        }
    })
    .await;
    blocker.commit().await.unwrap();
    let waiting = waiting.expect("fewer than 50 requests reached the database concurrently");
    let mut winner = None;
    let mut conflicts = 0;
    while let Some(response) = tasks.join_next().await {
        let (status, body) = response.unwrap();
        if status == StatusCode::CREATED {
            assert!(winner.replace(body).is_none(), "more than one hold won");
        } else {
            assert_eq!(status, StatusCode::CONFLICT, "{body}");
            assert_eq!(body["code"], "SEAT_CONFLICT");
            assert_eq!(
                body["context"]["conflictingSeatIds"],
                json!([servers[0].seats[0]])
            );
            conflicts += 1;
        }
    }
    assert_eq!(conflicts, REQUESTS - 1);
    let winner = winner.expect("no hold won");
    let authoritative: (String, i64, i64) = sqlx::query_as(
        "SELECT h.public_id::text, (SELECT count(*) FROM seat_holds),
                (SELECT count(*) FROM seat_hold_selections)
         FROM showtime_seats ss JOIN seat_holds h ON h.id = ss.held_hold_id
         JOIN seats s ON s.id = ss.seat_id
         WHERE s.public_id = be02_demo.id('seat_a01') AND ss.status = 'HELD'
           AND h.status = 'ACTIVE' AND h.expires_at > $1",
    )
    .bind(initial_time())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(authoritative, (id(&winner).to_owned(), 1, 1));
    let snapshot = servers[1].map().await;
    assert_eq!(snapshot["layoutVersion"], 1);
    assert_eq!(snapshot["version"], 43);
    assert_eq!(
        snapshot["seats"][0],
        json!({
            "seatId": servers[0].seats[0], "row": 1, "number": 1, "label": "A1",
            "type": "REGULAR", "operationalStatus": "ACTIVE", "state": "HELD", "price": 100000
        })
    );
    assert!(!snapshot.to_string().contains(id(&winner)));
    println!(
        "SC-X-SEAT-RACE: {REQUESTS} HTTP requests, {waiting} waiting concurrently at PostgreSQL, 1 winner, {conflicts} conflicts, 1 persisted allocation"
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_partial(pool: PgPool) {
    let fixture = Fixture::start(&pool, Arc::new(FixedClock::new(initial_time()))).await;
    assert_eq!(
        fixture
            .hold(OTHER, "partial_existing_01", &fixture.seats[..1])
            .await
            .0,
        StatusCode::CREATED
    );
    let (status, body) = fixture
        .hold(OWNER, "partial_conflict_01", &fixture.seats)
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], "SEAT_CONFLICT");
    assert_eq!(
        body["context"]["conflictingSeatIds"],
        json!([fixture.seats[0]])
    );
    let (holds, allocations): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM seat_holds), (SELECT count(*) FROM seat_hold_selections)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((holds, allocations), (1, 1));
    let snapshot = fixture.map().await;
    assert_eq!(snapshot["seats"][1]["state"], "AVAILABLE");
    assert_eq!(snapshot["version"], 43);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_foreign_hold(pool: PgPool) {
    let fixture = Fixture::start(&pool, Arc::new(FixedClock::new(initial_time()))).await;
    let (status, owned) = fixture
        .hold(OWNER, "foreign_owner_0001", &fixture.seats[..1])
        .await;
    assert_eq!(status, StatusCode::CREATED);
    for (status, error) in [
        fixture.read_hold(&owned, OTHER).await,
        fixture.release(&owned, OTHER, "foreign_release_001").await,
    ] {
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(error["code"], "RESOURCE_NOT_FOUND");
    }
    let (status, read) = fixture.read_hold(&owned, OWNER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read, owned);
    assert_eq!(fixture.map().await["seats"][0]["state"], "HELD");
    assert_eq!(
        fixture
            .release(&owned, OWNER, "owner_release_00001")
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(fixture.map().await["seats"][0]["state"], "AVAILABLE");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn expiry_without_worker(pool: PgPool) {
    sqlx::query("UPDATE system_settings SET value = '1'::jsonb WHERE key = 'hold_ttl_seconds'")
        .execute(&pool)
        .await
        .unwrap();
    let fixture = Fixture::start(&pool, Arc::new(ElapsedClock(Instant::now()))).await;
    let (status, hold) = fixture
        .hold(OWNER, "expiry_initial_0001", &fixture.seats[..1])
        .await;
    assert_eq!(status, StatusCode::CREATED, "{hold}");
    let created: DateTime<Utc> = hold["serverTime"].as_str().unwrap().parse().unwrap();
    let expires: DateTime<Utc> = hold["expiresAt"].as_str().unwrap().parse().unwrap();
    // PostgreSQL stores the deadline at microsecond precision.
    assert!((expires - created - TimeDelta::seconds(1)).abs() < TimeDelta::microseconds(1));
    sleep(Duration::from_millis(1100)).await;
    let (status, read) = fixture.read_hold(&hold, OWNER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read["status"], "EXPIRED");
    assert_eq!(read["remainingSeconds"], 0);
    assert_eq!(fixture.map().await["seats"][0]["state"], "AVAILABLE");
    let (status, error) = fixture.release(&hold, OWNER, "expiry_release_0001").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["code"], "HOLD_EXPIRED");
    let persisted: String =
        sqlx::query_scalar("SELECT status FROM seat_holds WHERE public_id::text = $1")
            .bind(id(&hold))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        persisted, "ACTIVE",
        "expiry worker or DELETE unexpectedly changed the old hold"
    );
    let (status, new_hold) = fixture
        .hold(OTHER, "expiry_reclaim_0001", &fixture.seats[..1])
        .await;
    assert_eq!(status, StatusCode::CREATED, "{new_hold}");
    let (status, error) = fixture.release(&hold, OWNER, "expiry_release_0002").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["code"], "HOLD_EXPIRED");
    let allocation: String = sqlx::query_scalar(
        "SELECT h.public_id::text FROM showtime_seats ss JOIN seat_holds h ON h.id = ss.held_hold_id
         JOIN seats s ON s.id = ss.seat_id WHERE s.public_id = be02_demo.id('seat_a01')",
    ).fetch_one(&pool).await.unwrap();
    assert_eq!(allocation, id(&new_hold));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be02", "be05"))]
async fn sc_x_wss_gap(pool: PgPool) {
    let clock = FixedClock::new(initial_time());
    let fixture = Fixture::start(&pool, Arc::new(clock.clone())).await;
    let original = fixture.map().await;
    let mut socket = fixture.socket().await;
    assert_eq!(
        subscribe(&mut socket, &original).await["type"],
        "subscribed"
    );
    socket.close(None).await.unwrap();

    let (status, hold) = fixture
        .hold(OWNER, "replay_create_00001", &fixture.seats[..1])
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let mut socket = fixture.socket().await;
    let ack = subscribe(&mut socket, &original).await;
    assert_eq!(ack["type"], "subscribed");
    assert_eq!(ack["throughVersion"], 43);
    let replayed = receive(&mut socket).await;
    assert_eq!(replayed["type"], "seat_state_changed");
    assert_eq!(replayed["version"], 43);
    assert_eq!(
        replayed["changes"],
        json!([{"seatId": fixture.seats[0], "state": "HELD"}])
    );
    assert_eq!(replayed.as_object().unwrap().len(), 7);
    assert!(!replayed.to_string().contains(id(&hold)));
    assert_eq!(
        fixture.release(&hold, OWNER, "replay_release_0001").await.0,
        StatusCode::NO_CONTENT
    );
    let live = receive(&mut socket).await;
    assert_eq!(live["version"], 44);
    assert_eq!(
        live["changes"],
        json!([{"seatId": fixture.seats[0], "state": "AVAILABLE"}])
    );
    socket.close(None).await.unwrap();

    // Drop the first missed event, leaving a newer retained event. A partial replay would leak v44.
    sqlx::query(
        "DELETE FROM outbox_events WHERE event_type = 'EVT-SEAT' AND payload->>'version' = '43'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let mut socket = fixture.socket().await;
    let gap = subscribe(&mut socket, &original).await;
    assert_eq!(gap["type"], "resync_required");
    assert_eq!(gap["reason"], "VERSION_GAP");
    send(
        &mut socket,
        json!({"type":"ping", "requestId":"req_uc02_ping"}),
    )
    .await;
    assert_eq!(receive(&mut socket).await["type"], "pong");

    let fresh = fixture.map().await;
    assert_eq!(fresh["version"], 44);
    assert_eq!(fresh["seats"][0]["state"], "AVAILABLE");
    let mut stale_epoch = fresh.clone();
    stale_epoch["streamEpoch"] = json!("epoch_previous");
    assert_eq!(
        subscribe(&mut socket, &stale_epoch).await["reason"],
        "EPOCH_CHANGED"
    );
    assert_eq!(subscribe(&mut socket, &fresh).await["type"], "subscribed");
    let (status, worker_hold) = fixture
        .hold(OTHER, "replay_worker_00001", &fixture.seats[1..])
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(receive(&mut socket).await["version"], 45);
    let deadline = worker_hold["expiresAt"].as_str().unwrap().parse().unwrap();
    clock.set(deadline);
    assert!(hold_expiry::run_once(&pool, deadline).await.unwrap());
    assert!(!hold_expiry::run_once(&pool, deadline).await.unwrap());
    let expired = receive(&mut socket).await;
    assert_eq!(expired["version"], 46);
    assert_eq!(
        expired["changes"],
        json!([{"seatId": fixture.seats[1], "state": "AVAILABLE"}])
    );
    assert_eq!(fixture.map().await["version"], 46);
    let persisted: String =
        sqlx::query_scalar("SELECT status FROM seat_holds WHERE public_id::text = $1")
            .bind(id(&worker_hold))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(persisted, "EXPIRED");
    sqlx::query(
        "UPDATE outbox_events SET created_at = now() - interval '11 minutes'
         WHERE event_type = 'EVT-SEAT' AND payload->>'version' = '45'",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        subscribe(&mut socket, &fresh).await["reason"],
        "CURSOR_EXPIRED"
    );
}
