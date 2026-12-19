//! HTTP acceptance uses the real router and PostgreSQL; financial inputs below are local simulations.
use super::*;
use crate::{
    jobs::cancellation,
    modules::{booking::acquire_hold, payment::apply_verified_success},
};
use argon2::{Argon2, PasswordHasher, password_hash::SaltString};
use chrono::{DateTime, Duration, Utc};
use reqwest::{Client, Method};
use serde_json::{Value, json};
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
};
use uuid::Uuid;
const PASSWORD: &str = "UC0609ExampleOnly123!";
const MOVIE: &str = "04000000-0000-0000-0000-000000000001";

async fn wait_for_showtime_waiter(pool: &PgPool) {
    wait_for_showtime_waiters(pool, 1).await;
}
async fn wait_for_showtime_waiters(pool: &PgPool, count: i64) {
    tokio::time::timeout(std::time::Duration::from_secs(5),async{
        loop{
            let waiting:i64=sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%showtimes%FOR UPDATE%'").fetch_one(pool).await.unwrap();
            if waiting>=count{break;}
            tokio::task::yield_now().await;
        }
    }).await.expect("concurrent command must reach the showtime lock before cancellation commits");
}

struct Server {
    base: String,
    client: Client,
    app: tokio::task::JoinHandle<()>,
    clock: Arc<AtomicI64>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.app.abort();
    }
}
impl Server {
    async fn cancellation_request(&self, admin: &str, show: &Value) -> reqwest::RequestBuilder {
        let id = show["id"].as_str().unwrap();
        let impact = self
            .read(
                &format!("/admin/showtimes/{id}/cancellation-impact"),
                Some(admin),
                200,
            )
            .await;
        self.client.post(format!("{}/admin/showtimes/{id}/cancellations",self.base)).bearer_auth(admin).header("Idempotency-Key",Uuid::new_v4().to_string()).json(&json!({"expectedVersion":impact["version"],"impactToken":impact["impactToken"],"confirm":true,"reason":"HTTP cancellation race"}))
    }
    async fn start(pool: PgPool) -> Self {
        sqlx::query("INSERT INTO system_settings(key,value) VALUES('room_formats','[\"2D\",\"3D\",\"IMAX\"]') ON CONFLICT DO NOTHING").execute(&pool).await.unwrap();
        let clock = Arc::new(AtomicI64::new(
            "2026-11-20T10:00:00Z"
                .parse::<DateTime<Utc>>()
                .unwrap()
                .timestamp(),
        ));
        let state = AppState {
            pool,
            session_ttl: Duration::hours(48),
            now: Arc::new({
                let clock = clock.clone();
                move || DateTime::from_timestamp(clock.load(Ordering::SeqCst), 0).unwrap()
            }),
            login_limits: Arc::default(),
        };
        let router = build(state, Router::new());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let app = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap();
        });
        Self {
            base,
            client: Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .unwrap(),
            app,
            clock,
        }
    }
    fn now(&self) -> DateTime<Utc> {
        DateTime::from_timestamp(self.clock.load(Ordering::SeqCst), 0).unwrap()
    }
    async fn call(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Value,
        key: Option<&str>,
        status: u16,
    ) -> Value {
        let mut req = self.client.request(
            Method::from_bytes(method.as_bytes()).unwrap(),
            format!("{}{path}", self.base),
        );
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        if let Some(key) = key {
            req = req.header("Idempotency-Key", key);
        }
        if !body.is_null() {
            req = req.json(&body);
        }
        let res = req.send().await.unwrap();
        let actual = res.status().as_u16();
        let request_id = res.headers()["x-request-id"].to_str().unwrap().to_owned();
        let bytes = res.bytes().await.unwrap();
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        assert_eq!(actual, status, "{method} {path}: {value}");
        if actual >= 400 {
            assert_eq!(value["requestId"], request_id);
        }
        value
    }
    async fn write(
        &self,
        method: &str,
        path: &str,
        token: &str,
        body: Value,
        status: u16,
    ) -> Value {
        self.call(
            method,
            path,
            Some(token),
            body,
            Some(&Uuid::new_v4().to_string()),
            status,
        )
        .await
    }
    async fn read(&self, path: &str, token: Option<&str>, status: u16) -> Value {
        self.call("GET", path, token, Value::Null, None, status)
            .await
    }
    async fn provision(
        &self,
        pool: &PgPool,
        name: &str,
        role: &str,
        cancel: bool,
    ) -> (i64, String) {
        let hash = Argon2::default()
            .hash_password(
                PASSWORD.as_bytes(),
                &SaltString::encode_b64(b"uc0609 test salt").unwrap(),
            )
            .unwrap()
            .to_string();
        let uid:i64=sqlx::query_scalar("INSERT INTO users(email,password_hash,full_name,role) VALUES($1,$2,$3,$4) RETURNING id").bind(format!("{name}@example.invalid")).bind(hash).bind(name).bind(role).fetch_one(pool).await.unwrap();
        if cancel {
            sqlx::query(
                "INSERT INTO user_permissions(user_id,permission) VALUES($1,'SHOWTIME_CANCEL')",
            )
            .bind(uid)
            .execute(pool)
            .await
            .unwrap();
        }
        let login = self
            .call(
                "POST",
                "/auth/sessions",
                None,
                json!({"email":format!("{name}@example.invalid"),"password":PASSWORD}),
                None,
                200,
            )
            .await;
        (uid, login["accessToken"].as_str().unwrap().into())
    }
    async fn activate_room(&self, admin: &str, room: &Value) -> Value {
        self.write(
            "PATCH",
            &format!("/admin/rooms/{}", room["id"].as_str().unwrap()),
            admin,
            json!({"expectedVersion":room["version"], "operationalStatus":"ACTIVE"}),
            200,
        )
        .await
    }
    async fn room_show(&self, admin: &str, name: &str, start: &str) -> (Value, Value) {
        let room = self
            .write(
                "POST",
                "/admin/rooms",
                admin,
                json!({"name":name,"format":"2D","rows":1,"columns":2}),
                201,
            )
            .await;
        let room = self.activate_room(admin, &room).await;
        let show=self.write("POST","/admin/showtimes",admin,json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":start,"pricingCategory":"WEEKDAY","status":"ACTIVE"}),201).await;
        (room, show)
    }
    async fn cancel(&self, admin: &str, show: &Value) -> Value {
        let id = show["id"].as_str().unwrap();
        let impact = self
            .read(
                &format!("/admin/showtimes/{id}/cancellation-impact"),
                Some(admin),
                200,
            )
            .await;
        self.write("POST",&format!("/admin/showtimes/{id}/cancellations"),admin,json!({"expectedVersion":impact["version"],"impactToken":impact["impactToken"],"confirm":true,"reason":"Cinema test cancellation"}),202).await
    }
}
fn film() -> Value {
    json!({"title":"UC07 Sample","genres":["Drama"],"durationMinutes":120,"supportedFormats":["2D"],"posterUrl":null,"trailerUrl":null,"ageRating":"T13","status":"NOW_SHOWING"})
}

async fn payment_fixture(
    pool: &PgPool,
    app: &Server,
    customer: i64,
    room: &Value,
    show: &Value,
) -> (Uuid, i64, i64) {
    let sh: i64 = sqlx::query_scalar("SELECT id FROM showtimes WHERE public_id::text=$1")
        .bind(show["id"].as_str().unwrap())
        .fetch_one(pool)
        .await
        .unwrap();
    let seats: Vec<Uuid> = room["seats"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| Uuid::parse_str(s["id"].as_str().unwrap()).unwrap())
        .collect();
    let hold = acquire_hold(pool, customer, sh, &seats, app.now())
        .await
        .unwrap();
    let quote:i64=sqlx::query_scalar("INSERT INTO quotes(hold_id,showtime_id,pricing_version,subtotal,total_amount,snapshot,created_at,expires_at) SELECT id,showtime_id,1,200000,200000,'{}',created_at,expires_at FROM seat_holds WHERE id=$1 RETURNING id").bind(hold).fetch_one(pool).await.unwrap();
    let booking:i64=sqlx::query_scalar("INSERT INTO bookings(user_id,subtotal,total_amount,hold_id,quote_id,quote_snapshot,created_at,expires_at) SELECT user_id,200000,200000,id,$2,'{}',created_at,expires_at FROM seat_holds WHERE id=$1 RETURNING id").bind(hold).bind(quote).fetch_one(pool).await.unwrap();
    sqlx::query("INSERT INTO booking_items(booking_id,showtime_seat_id,price,unit_price) SELECT $1,id,100000,100000 FROM showtime_seats WHERE held_hold_id=$2").bind(booking).bind(hold).execute(pool).await.unwrap();
    let payment:Uuid=sqlx::query_scalar("INSERT INTO payments(booking_id,gateway,transaction_ref,amount,expires_at) SELECT id,'MOCK_GATEWAY',$2,total_amount,expires_at FROM bookings WHERE id=$1 RETURNING public_id").bind(booking).bind(Uuid::new_v4().to_string()).fetch_one(pool).await.unwrap();
    (payment, booking, sh)
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_payment_admission_before_cancel_preserves_history(pool: PgPool) {
    use crate::http::v1::tickets::{PgTicketStore, TicketStore};
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let (customer, _) = app.provision(&pool, "customer", "CUSTOMER", false).await;
    let (_, staff) = app.provision(&pool, "staff", "STAFF", false).await;
    let (room, show) = app
        .room_show(&admin, "Paid room", "2026-11-20T10:20:00Z")
        .await;
    let (payment, booking, _) = payment_fixture(&pool, &app, customer, &room, &show).await;
    apply_verified_success(&pool, payment, app.now())
        .await
        .unwrap();
    let store = PgTicketStore::new(pool.clone(), "https://example.invalid".into());
    store.issue_tickets_for_booking(booking).await.unwrap();
    let tickets:Vec<String>=sqlx::query_scalar("SELECT t.public_id::text FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id WHERE bi.booking_id=$1 ORDER BY t.id").bind(booking).fetch_all(&pool).await.unwrap();
    assert_eq!(tickets.len(), 2);
    let input = json!({"showtimeId":show["id"],"ticketIdentifier":tickets[0],"attemptId":"attempt-before-cancel-01"});
    app.write("POST", "/staff/admissions", &staff, input, 201)
        .await;
    app.cancel(&admin, &show).await;
    assert_eq!(app.write("POST","/staff/admissions",&staff,json!({"showtimeId":show["id"],"ticketIdentifier":tickets[1],"attemptId":"attempt-after-cancel-02"}),409).await["code"],"SHOWTIME_CANCELLED");
    assert!(store.issue_tickets_for_booking(booking).await.is_err());
    assert!(cancellation::run_once(&pool, app.now()).await.unwrap());
    assert!(!cancellation::run_once(&pool, app.now()).await.unwrap());
    let statuses:Vec<String>=sqlx::query_scalar("SELECT t.status FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id WHERE bi.booking_id=$1 ORDER BY t.id").bind(booking).fetch_all(&pool).await.unwrap();
    assert_eq!(statuses, vec!["USED", "CANCELLED"]);
    let facts:Value=sqlx::query_scalar("SELECT jsonb_build_object('booking',b.status,'payment',p.status,'refund',p.refund_status,'sold',(SELECT count(*) FROM showtime_seats ss JOIN booking_items bi ON bi.showtime_seat_id=ss.id WHERE bi.booking_id=b.id AND ss.status='SOLD'),'scans',(SELECT count(*) FROM ticket_scans WHERE is_admission),'refunds',(SELECT count(*) FROM refunds WHERE payment_id=p.id)) FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE b.id=$1").bind(booking).fetch_one(&pool).await.unwrap();
    assert_eq!(
        facts,
        json!({"booking":"SUCCESS","payment":"SUCCESS","refund":"AWAITING_APPROVAL","sold":2,"scans":1,"refunds":1})
    );
    apply_verified_success(&pool, payment, app.now())
        .await
        .unwrap();
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_cancel_before_payment_and_worker_retry(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let (customer, _) = app.provision(&pool, "customer", "CUSTOMER", false).await;
    let (room, show) = app
        .room_show(&admin, "Late payment room", "2026-11-21T12:00:00Z")
        .await;
    let (payment, booking, _) = payment_fixture(&pool, &app, customer, &room, &show).await;
    app.cancel(&admin, &show).await;
    // Force a mid-job database failure. Completion, tickets, notifications and financial
    // updates must all roll back; dropping the fault lets the exact same job retry.
    sqlx::raw_sql("CREATE FUNCTION fail_cancel_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test notification outage'; END $$; CREATE TRIGGER test_fail_notification BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fail_cancel_notification();").execute(&pool).await.unwrap();
    assert!(cancellation::run_once(&pool, app.now()).await.is_err());
    assert_eq!(
        app.read(
            &format!("/admin/showtimes/{}", show["id"].as_str().unwrap()),
            Some(&admin),
            200
        )
        .await["cancellationStatus"],
        "PROCESSING"
    );
    sqlx::raw_sql("DROP TRIGGER test_fail_notification ON notifications; DROP FUNCTION fail_cancel_notification();").execute(&pool).await.unwrap();
    assert!(cancellation::run_once(&pool, app.now()).await.unwrap());
    apply_verified_success(&pool, payment, app.now())
        .await
        .unwrap();
    apply_verified_success(&pool, payment, app.now())
        .await
        .unwrap();
    let facts:Value=sqlx::query_scalar("SELECT jsonb_build_object('booking',b.status,'payment',p.status,'provider',p.provider_outcome,'refund',p.refund_status,'tickets',(SELECT count(*) FROM tickets),'refunds',(SELECT count(*) FROM refunds),'notifications',(SELECT count(*) FROM notifications)) FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE b.id=$1").bind(booking).fetch_one(&pool).await.unwrap();
    assert_eq!(
        facts,
        json!({"booking":"EXPIRED","payment":"EXPIRED","provider":"SUCCESS","refund":"AWAITING_APPROVAL","tickets":0,"refunds":1,"notifications":1})
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_concurrent_cancel_payment_and_admission_fences(pool: PgPool) {
    use crate::http::v1::tickets::{PgTicketStore, TicketStore};
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let (customer, _) = app.provision(&pool, "customer", "CUSTOMER", false).await;
    let (_, staff) = app.provision(&pool, "staff", "STAFF", false).await;
    let (room, show) = app
        .room_show(&admin, "Race room", "2026-11-20T10:20:00Z")
        .await;
    let (payment, booking, sh) = payment_fixture(&pool, &app, customer, &room, &show).await;
    // Queue the real HTTP cancellation first, then payment, at the same row fence.
    let cancel_request = app.cancellation_request(&admin, &show).await;
    let mut fence = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM showtimes WHERE id=$1 FOR UPDATE")
        .bind(sh)
        .fetch_one(&mut *fence)
        .await
        .unwrap();
    let cancel_task = tokio::spawn(async move { cancel_request.send().await.unwrap() });
    wait_for_showtime_waiter(&pool).await;
    let other = pool.clone();
    let now = app.now();
    let payment_task =
        tokio::spawn(async move { apply_verified_success(&other, payment, now).await });
    wait_for_showtime_waiters(&pool, 2).await;
    fence.commit().await.unwrap();
    assert_eq!(cancel_task.await.unwrap().status(), 202);
    payment_task.await.unwrap().unwrap();
    let status: String = sqlx::query_scalar("SELECT status FROM bookings WHERE id=$1")
        .bind(booking)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "EXPIRED");
    // Use another paid show to check the PostgreSQL admission path against a held cancellation fence.
    let (room, show) = app
        .room_show(&admin, "Admission race room", "2026-11-20T10:20:00Z")
        .await;
    let (payment, booking, sh) = payment_fixture(&pool, &app, customer, &room, &show).await;
    apply_verified_success(&pool, payment, now).await.unwrap();
    PgTicketStore::new(pool.clone(), "https://example.invalid".into())
        .issue_tickets_for_booking(booking)
        .await
        .unwrap();
    let ticket:String=sqlx::query_scalar("SELECT t.public_id::text FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id WHERE bi.booking_id=$1 LIMIT 1").bind(booking).fetch_one(&pool).await.unwrap();
    let cancel_request = app.cancellation_request(&admin, &show).await;
    let mut fence = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM showtimes WHERE id=$1 FOR UPDATE")
        .bind(sh)
        .fetch_one(&mut *fence)
        .await
        .unwrap();
    let cancel_task = tokio::spawn(async move { cancel_request.send().await.unwrap() });
    wait_for_showtime_waiter(&pool).await;
    let request=app.client.post(format!("{}/staff/admissions",app.base)).bearer_auth(&staff).header("Idempotency-Key",Uuid::new_v4().to_string()).json(&json!({"showtimeId":show["id"],"ticketIdentifier":ticket,"attemptId":"race-admission-attempt"}));
    let scan = tokio::spawn(async move { request.send().await.unwrap() });
    wait_for_showtime_waiters(&pool, 2).await;
    fence.commit().await.unwrap();
    assert_eq!(cancel_task.await.unwrap().status(), 202);
    let res = scan.await.unwrap();
    assert_eq!(res.status(), 409);
    assert_eq!(
        res.json::<Value>().await.unwrap()["code"],
        "SHOWTIME_CANCELLED"
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM ticket_scans WHERE is_admission")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc06_registration_profile_credentials_and_roles(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let body = json!({"displayName":"Customer","email":"NEW@example.invalid","password":PASSWORD});
    let key = "registration-key-000001";
    let created = app
        .call(
            "POST",
            "/auth/registrations",
            None,
            body.clone(),
            Some(key),
            201,
        )
        .await;
    assert_eq!(created["role"], "CUSTOMER");
    assert_eq!(
        created,
        app.call(
            "POST",
            "/auth/registrations",
            None,
            body.clone(),
            Some(key),
            201
        )
        .await
    );
    app.call(
        "POST",
        "/auth/registrations",
        None,
        body.clone(),
        Some("registration-key-000002"),
        409,
    )
    .await;
    let mut injected = body.clone();
    injected["role"] = json!("ADMIN");
    app.call(
        "POST",
        "/auth/registrations",
        None,
        injected,
        Some("registration-key-000003"),
        422,
    )
    .await;
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sessions, 0);
    let login = app
        .call(
            "POST",
            "/auth/sessions",
            None,
            json!({"email":"new@example.invalid","password":PASSWORD}),
            None,
            200,
        )
        .await;
    let token = login["accessToken"].as_str().unwrap();
    assert_eq!(
        app.write(
            "POST",
            "/staff/admissions",
            token,
            json!({"attemptId":"forbidden-admission","showtimeId":MOVIE,"ticketIdentifier":MOVIE}),
            403
        )
        .await["code"],
        "ROLE_FORBIDDEN"
    );
    assert_eq!(app.read("/me/profile", Some(token), 200).await, created);
    let key = "profile-update-key-00001";
    let first = app
        .call(
            "PATCH",
            "/me/profile",
            Some(token),
            json!({"displayName":"First"}),
            Some(key),
            200,
        )
        .await;
    app.write(
        "PATCH",
        "/me/profile",
        token,
        json!({"displayName":"Second"}),
        200,
    )
    .await;
    assert_eq!(
        app.call(
            "PATCH",
            "/me/profile",
            Some(token),
            json!({"displayName":"First"}),
            Some(key),
            200
        )
        .await,
        first
    );
    assert_eq!(
        app.read("/me/profile", Some(token), 200).await["displayName"],
        "Second"
    );
    app.call(
        "PATCH",
        "/me/profile",
        Some(token),
        json!({"displayName":"Changed"}),
        Some(key),
        409,
    )
    .await;
    app.write(
        "PATCH",
        "/me/profile",
        token,
        json!({"displayName":"X","expectedVersion":1}),
        422,
    )
    .await;
    let second = app
        .call(
            "POST",
            "/auth/sessions",
            None,
            json!({"email":"new@example.invalid","password":PASSWORD}),
            None,
            200,
        )
        .await;
    app.write(
        "PUT",
        "/me/credentials",
        token,
        json!({"currentPassword":"wrong","newPassword":"NewExamplePassword123!"}),
        401,
    )
    .await;
    app.write(
        "PUT",
        "/me/credentials",
        token,
        json!({"currentPassword":PASSWORD,"newPassword":"NewExamplePassword123!"}),
        204,
    )
    .await;
    for t in [token, second["accessToken"].as_str().unwrap()] {
        app.read("/auth/session", Some(t), 401).await;
    }
    app.call(
        "POST",
        "/auth/sessions",
        None,
        json!({"email":"new@example.invalid","password":PASSWORD}),
        None,
        401,
    )
    .await;
    app.call(
        "POST",
        "/auth/sessions",
        None,
        json!({"email":"new@example.invalid","password":"NewExamplePassword123!"}),
        None,
        200,
    )
    .await;
    for role in ["STAFF", "ADMIN"] {
        let (_, t) = app.provision(&pool, role, role, false).await;
        assert_eq!(
            app.read("/auth/session", Some(&t), 200).await["user"]["role"],
            role
        );
        assert_eq!(
            app.read("/me/profile", Some(&t), 403).await["code"],
            "ROLE_FORBIDDEN"
        );
        app.call("DELETE", "/auth/session", Some(&t), Value::Null, None, 204)
            .await;
        app.read("/auth/session", Some(&t), 401).await;
    }
    app.read("/me/profile", None, 401).await;
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc07_movie_admin_and_regression(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let key = "movie-create-key-000001";
    let movie = app
        .call(
            "POST",
            "/admin/movies",
            Some(&admin),
            film(),
            Some(key),
            201,
        )
        .await;
    assert_eq!(
        app.call(
            "POST",
            "/admin/movies",
            Some(&admin),
            film(),
            Some(key),
            201
        )
        .await,
        movie
    );
    app.write("POST", "/admin/movies", &admin, film(), 409)
        .await;
    let mut title_only = film();
    title_only["durationMinutes"] = json!(100);
    let other = app
        .write("POST", "/admin/movies", &admin, title_only, 201)
        .await;
    assert_eq!(other["titleReviewRequired"], true);
    let path = format!("/admin/movies/{}", movie["id"].as_str().unwrap());
    let v2 = app
        .write(
            "PATCH",
            &path,
            &admin,
            json!({"expectedVersion":1,"status":"INACTIVE"}),
            200,
        )
        .await;
    assert_eq!(v2["version"], 2);
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":1,"title":"Lost update"}),
        409,
    )
    .await;
    app.read(
        &format!("/movies/{}", movie["id"].as_str().unwrap()),
        None,
        404,
    )
    .await;
    assert!(
        app.read("/admin/movies", Some(&admin), 200).await["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == movie["id"])
    );
    let mut bad = film();
    bad["posterUrl"] = json!("http://example.invalid");
    app.write("POST", "/admin/movies", &admin, bad, 422).await;
    let (_, staff) = app.provision(&pool, "staff", "STAFF", false).await;
    app.write("POST", "/admin/movies", &staff, film(), 403)
        .await;
    assert_eq!(
        app.read("/admin/movies", None, 401).await["code"],
        "AUTH_REQUIRED"
    );
    assert!(
        app.read("/movies", None, 200).await["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["status"] != "INACTIVE")
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc07_credits_and_unannounced_length(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let mut soon = film();
    soon["durationMinutes"] = Value::Null;
    app.write("POST", "/admin/movies", &admin, soon.clone(), 422)
        .await; // NOW_SHOWING needs a length
    soon["status"] = json!("COMING_SOON");
    soon["directors"] = json!([" Đạo Diễn Một ", "Đạo Diễn Một", "Đạo Diễn Hai"]);
    soon["cast"] = json!(["Diễn Viên"]);
    let movie = app
        .write("POST", "/admin/movies", &admin, soon.clone(), 201)
        .await;
    assert_eq!(movie["durationMinutes"], Value::Null);
    assert_eq!(
        app.write("POST", "/admin/movies", &admin, soon, 409).await["code"],
        "MOVIE_DUPLICATE"
    );
    let id = movie["id"].as_str().unwrap();
    let public = app.read(&format!("/movies/{id}"), None, 200).await;
    assert_eq!(public["directors"], json!(["Đạo Diễn Một", "Đạo Diễn Hai"]));
    assert_eq!(public["cast"], json!(["Diễn Viên"]));

    let room = app
        .write(
            "POST",
            "/admin/rooms",
            &admin,
            json!({"name":"Credits room","format":"2D","rows":1,"columns":2}),
            201,
        )
        .await;
    let room = app.activate_room(&admin, &room).await;
    let show = json!({"movieId":id,"roomId":room["id"],"startsAt":"2026-11-21T12:00:00Z","pricingCategory":"WEEKDAY","status":"ACTIVE"});
    app.write("POST", "/admin/showtimes", &admin, show.clone(), 422)
        .await;

    let path = format!("/admin/movies/{id}");
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":1,"status":"NOW_SHOWING"}),
        422,
    )
    .await;
    let known = app
        .write(
            "PATCH",
            &path,
            &admin,
            json!({"expectedVersion":1,"durationMinutes":95,"cast":[]}),
            200,
        )
        .await;
    assert_eq!(known["durationMinutes"], 95);
    assert_eq!(known["directors"], json!(["Đạo Diễn Một", "Đạo Diễn Hai"]));
    assert_eq!(known["cast"], json!([]));
    app.write("POST", "/admin/showtimes", &admin, show, 201)
        .await;
    // Its showtime has an end time computed from 95 minutes.
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":2,"durationMinutes":null}),
        422,
    )
    .await;
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn movie_release_date_in_lists_and_details(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let movie = app
        .write("POST", "/admin/movies", &admin, film(), 201)
        .await;
    assert_eq!(movie.get("releaseDate"), Some(&Value::Null));
    let id = movie["id"].as_str().unwrap();
    sqlx::query("UPDATE movies SET release_date = DATE '2026-12-01' WHERE public_id::text = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    for list in ["/movies", "/admin/movies"] {
        let page = app.read(list, Some(&admin), 200).await;
        let listed = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == id)
            .unwrap();
        let detail = app.read(&format!("{list}/{id}"), Some(&admin), 200).await;
        assert_eq!(listed["releaseDate"], "2026-12-01");
        assert_eq!(detail["releaseDate"], listed["releaseDate"]);
    }
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn coming_soon_movie_opens_on_its_vietnam_release_day(pool: PgPool) {
    let run = async |at: &str| {
        crate::jobs::movie_release::run_once(&pool, at.parse().unwrap())
            .await
            .unwrap()
    };
    // The only scheduled movie (active showtimes up to 2026-11-20T18:00Z) opens on 21/11, Vietnam time.
    sqlx::query("UPDATE movies SET status='COMING_SOON', release_date='2026-11-21' WHERE title='BE04 Example Film'")
        .execute(&pool)
        .await
        .unwrap();
    // Released, but nothing scheduled: left to the administrator.
    sqlx::query("UPDATE movies SET release_date='2026-11-01' WHERE title='BE04 Coming Soon'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(run("2026-11-20T16:59:00Z").await, 0);
    assert_eq!(run("2026-11-20T17:00:00Z").await, 1);
    assert_eq!(run("2026-11-20T17:01:00Z").await, 0);
    let movies: Vec<(String, String, i32)> =
        sqlx::query_as("SELECT title,status,version FROM movies ORDER BY title")
            .fetch_all(&pool)
            .await
            .unwrap();
    let state = |title: &str| {
        let movie = movies.iter().find(|m| m.0 == title).unwrap();
        (movie.1.as_str(), movie.2)
    };
    assert_eq!(state("BE04 Example Film"), ("NOW_SHOWING", 2));
    assert_eq!(state("BE04 Coming Soon"), ("COMING_SOON", 1));
    assert_eq!(state("BE04 Hidden"), ("INACTIVE", 1));
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc07_movie_backdrop_round_trip(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let mut input = film();
    input["backdropUrl"] = json!("/backdrops/night-runner.jpg");
    let movie = app
        .write("POST", "/admin/movies", &admin, input.clone(), 201)
        .await;
    let id = movie["id"].as_str().unwrap();
    let admin_path = format!("/admin/movies/{id}");
    let public_path = format!("/movies/{id}");
    assert_eq!(movie["backdropUrl"], input["backdropUrl"]);
    for list in ["/movies", "/admin/movies"] {
        let page = app.read(list, Some(&admin), 200).await;
        let listed = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .expect("created movie should appear in the list");
        assert_eq!(listed["backdropUrl"], input["backdropUrl"]);
    }

    let updated = app
        .write(
            "PATCH",
            &admin_path,
            &admin,
            json!({"expectedVersion":1,"backdropUrl":"https://example.invalid/scene.webp"}),
            200,
        )
        .await;
    assert_eq!(
        app.read(&public_path, None, 200).await["backdropUrl"],
        updated["backdropUrl"]
    );
    let unchanged = app
        .write(
            "PATCH",
            &admin_path,
            &admin,
            json!({"expectedVersion":2,"title":"Updated UC07 Sample"}),
            200,
        )
        .await;
    assert_eq!(unchanged["backdropUrl"], updated["backdropUrl"]);

    for invalid in [
        "http://example.invalid/scene.jpg",
        "/backdrops/../scene.jpg",
    ] {
        app.write(
            "PATCH",
            &admin_path,
            &admin,
            json!({"expectedVersion":3,"backdropUrl":invalid}),
            422,
        )
        .await;
    }
    let cleared = app
        .write(
            "PATCH",
            &admin_path,
            &admin,
            json!({"expectedVersion":3,"backdropUrl":null}),
            200,
        )
        .await;
    assert_eq!(cleared["backdropUrl"], Value::Null);
    assert_eq!(
        app.read(&public_path, None, 200).await["backdropUrl"],
        Value::Null
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc07_movie_synopsis_round_trip(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let mut input = film();
    input["synopsis"] = json!("  Mở đầu câu chuyện.  ");
    let movie = app.write("POST", "/admin/movies", &admin, input, 201).await;
    let id = movie["id"].as_str().unwrap();
    let admin_path = format!("/admin/movies/{id}");
    let public_path = format!("/movies/{id}");

    assert_eq!(movie["synopsis"], "Mở đầu câu chuyện.");
    assert_eq!(
        app.read(&admin_path, Some(&admin), 200).await["synopsis"],
        movie["synopsis"]
    );

    let update = app
        .write(
            "PATCH",
            &admin_path,
            &admin,
            json!({
                "expectedVersion": movie["version"], "synopsis": "Chuyến đi mới."
            }),
            200,
        )
        .await;
    assert_eq!(
        app.read(&public_path, None, 200).await["synopsis"],
        "Chuyến đi mới."
    );

    let preserved = app
        .write(
            "PATCH",
            &admin_path,
            &admin,
            json!({
                "expectedVersion": update["version"], "title": "UC07 synopsis test"
            }),
            200,
        )
        .await;
    assert_eq!(preserved["synopsis"], "Chuyến đi mới.");
    app.write(
        "PATCH",
        &admin_path,
        &admin,
        json!({
            "expectedVersion": preserved["version"], "synopsis": 123
        }),
        422,
    )
    .await;
    app.write(
        "PATCH",
        &admin_path,
        &admin,
        json!({
            "expectedVersion": preserved["version"], "synopsis": null
        }),
        200,
    )
    .await;
    assert_eq!(
        app.read(&public_path, None, 200).await["synopsis"],
        Value::Null
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc08_layout_ids_versions_and_guards(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let room = app
        .write(
            "POST",
            "/admin/rooms",
            &admin,
            json!({"name":"Layout room","format":"2D","rows":1,"columns":2}),
            201,
        )
        .await;
    let path = format!("/admin/rooms/{}", room["id"].as_str().unwrap());
    let mut seats = room["seats"].clone();
    assert_eq!(seats[0]["label"], "A1");
    assert_eq!(seats[1]["label"], "A2");
    seats[0]["label"] = json!("Blue");
    seats[1]["number"] = json!(3);
    seats[1]["operationalStatus"] = json!("OUT_OF_SERVICE");
    let updated = app
        .write(
            "PUT",
            &format!("{path}/layout"),
            &admin,
            json!({"expectedVersion":1,"rows":1,"columns":3,"seats":seats}),
            200,
        )
        .await;
    assert_eq!(updated["seats"][0]["id"], room["seats"][0]["id"]);
    assert_eq!(updated["version"], 2);
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM room_layout_versions WHERE room_id=(SELECT id FROM rooms WHERE public_id::text=$1)").bind(room["id"].as_str().unwrap()).fetch_one(&pool).await.unwrap();
    assert_eq!(count, 2);
    let mut bad = seats.clone();
    bad[1]["label"] = bad[0]["label"].clone();
    assert_eq!(
        app.write(
            "PUT",
            &format!("{path}/layout"),
            &admin,
            json!({"expectedVersion":2,"rows":1,"columns":3,"seats":bad}),
            422
        )
        .await["code"],
        "DUPLICATE_SEAT_LABEL"
    );
    assert_eq!(app.read(&path, Some(&admin), 200).await, updated);
    assert_eq!(updated["operationalStatus"], "DRAFT");
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":2,"operationalStatus":"MAINTENANCE"}),
        409,
    )
    .await;
    let active = app.activate_room(&admin, &updated).await;
    assert_eq!(active["version"], 3);
    assert_eq!(active["hasActiveShowtimes"], false);
    let mut changed = seats.clone();
    changed[0]["type"] = json!("VIP");
    assert_eq!(
        app.write(
            "PUT",
            &format!("{path}/layout"),
            &admin,
            json!({"expectedVersion":3,"rows":1,"columns":3,"seats":changed}),
            409
        )
        .await["code"],
        "ROOM_STATE_CONFLICT"
    );
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":3,"format":"IMAX"}),
        409,
    )
    .await;
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":3,"operationalStatus":"DRAFT"}),
        409,
    )
    .await;
    seats[1]["operationalStatus"] = json!("ACTIVE");
    app.write(
        "PUT",
        &format!("{path}/layout"),
        &admin,
        json!({"expectedVersion":3,"rows":1,"columns":3,"seats":seats}),
        200,
    )
    .await;
    let show=app.write("POST","/admin/showtimes",&admin,json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":"2026-11-21T12:00:00Z","pricingCategory":"WEEKDAY","status":"ACTIVE"}),201).await;
    assert_eq!(
        app.read(&path, Some(&admin), 200).await["hasActiveShowtimes"],
        true
    );
    seats[0]["label"] = json!("Moon");
    assert_eq!(
        app.write(
            "PUT",
            &format!("{path}/layout"),
            &admin,
            json!({"expectedVersion":4,"rows":1,"columns":3,"seats":seats}),
            409
        )
        .await["code"],
        "LAYOUT_IN_USE"
    );
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":4,"operationalStatus":"MAINTENANCE"}),
        409,
    )
    .await;
    app.cancel(&admin, &show).await;
    assert!(cancellation::run_once(&pool, app.now()).await.unwrap());
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":4,"operationalStatus":"MAINTENANCE"}),
        200,
    )
    .await;
    app.write("POST","/admin/showtimes",&admin,json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":"2026-11-21T12:00:00Z","pricingCategory":"WEEKDAY","status":"ACTIVE"}),422).await;
    let final_room = app
        .write(
            "PUT",
            &format!("{path}/layout"),
            &admin,
            json!({"expectedVersion":5,"rows":1,"columns":3,"seats":seats}),
            200,
        )
        .await;
    assert_eq!(final_room["version"], 6);
    let reopened = app.activate_room(&admin, &final_room).await;
    assert_eq!(reopened["operationalStatus"], "ACTIVE");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc08_seat_service_changes_reach_upcoming_showtimes_but_spare_reserved_seats(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let (customer, _) = app.provision(&pool, "customer", "CUSTOMER", false).await;
    let (room, first) = app
        .room_show(&admin, "Service room", "2026-11-21T12:00:00Z")
        .await;
    let second = app.write("POST","/admin/showtimes",&admin,json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":"2026-11-22T12:00:00Z","pricingCategory":"WEEKDAY","status":"ACTIVE"}),201).await;
    let path = format!("/admin/rooms/{}", room["id"].as_str().unwrap());
    let layout = format!("{path}/layout");
    let seat =
        |index: usize| Uuid::parse_str(room["seats"][index]["id"].as_str().unwrap()).unwrap();
    let mut b =
        json!({"expectedVersion":room["version"],"rows":1,"columns":2,"seats":room["seats"]});
    let shows: Vec<String> = [&first, &second]
        .iter()
        .map(|show| format!("/showtimes/{}", show["id"].as_str().unwrap()))
        .collect();
    let mut ids = vec![];
    for show in [&first, &second] {
        let id: i64 = sqlx::query_scalar("SELECT id FROM showtimes WHERE public_id::text=$1")
            .bind(show["id"].as_str().unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
        ids.push(id);
    }

    // Someone holds A2 for the second showtime: A2 stays, and nothing changes.
    let held = acquire_hold(&pool, customer, ids[1], &[seat(1)], app.now())
        .await
        .unwrap();
    b["seats"][1]["operationalStatus"] = json!("OUT_OF_SERVICE");
    let refused = app.write("PUT", &layout, &admin, b.clone(), 409).await;
    assert_eq!(refused["code"], "LAYOUT_IN_USE");
    assert_eq!(
        refused["context"],
        json!({"conflictingSeatIds":[room["seats"][1]["id"]],"conflictingShowtimeIds":[second["id"]]})
    );
    assert_eq!(
        app.read(&path, Some(&admin), 200).await["version"],
        room["version"]
    );

    // A1 is free everywhere: it leaves service and both showtimes stop selling it at once.
    b["seats"][1]["operationalStatus"] = json!("ACTIVE");
    b["seats"][0]["operationalStatus"] = json!("OUT_OF_SERVICE");
    let paused = app.write("PUT", &layout, &admin, b.clone(), 200).await;
    assert_eq!(paused["seats"][0]["operationalStatus"], "OUT_OF_SERVICE");
    for (path, id) in shows.iter().zip(&ids) {
        let map = app.read(&format!("{path}/seats"), None, 200).await;
        assert_eq!(map["layoutVersion"], 2);
        assert_eq!(map["seats"][0]["operationalStatus"], "OUT_OF_SERVICE");
        assert_eq!(map["seats"][0]["state"], Value::Null);
        assert!(
            acquire_hold(&pool, customer, *id, &[seat(0)], app.now())
                .await
                .is_err()
        );
        let (capacity, events): (i32, i64) = sqlx::query_as("SELECT capacity_snapshot,(SELECT count(*) FROM outbox_events WHERE aggregate_type='SHOWTIME' AND aggregate_id=$1 AND payload->>'type'='layout_changed') FROM showtimes WHERE id=$1")
            .bind(id).fetch_one(&pool).await.unwrap();
        assert_eq!((capacity, events), (1, 1));
    }
    assert_eq!(app.read(&shows[0], None, 200).await["availableSeats"], 1);
    // The customer's hold survived the change.
    let state: String = sqlx::query_scalar("SELECT ss.status FROM showtime_seats ss JOIN seats s ON s.id=ss.seat_id WHERE ss.held_hold_id=$1 AND s.public_id=$2")
        .bind(held).bind(seat(1)).fetch_one(&pool).await.unwrap();
    assert_eq!(state, "HELD");

    // A showtime created meanwhile has no inventory for A1; reopening the seat adds it everywhere.
    let third = app.write("POST","/admin/showtimes",&admin,json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":"2026-11-23T12:00:00Z","pricingCategory":"WEEKDAY","status":"ACTIVE"}),201).await;
    b["expectedVersion"] = paused["version"].clone();
    b["seats"][0]["operationalStatus"] = json!("ACTIVE");
    app.write("PUT", &layout, &admin, b.clone(), 200).await;
    for show in [&first, &second, &third] {
        let map = app
            .read(
                &format!("/showtimes/{}/seats", show["id"].as_str().unwrap()),
                None,
                200,
            )
            .await;
        assert_eq!(map["seats"][0]["state"], "AVAILABLE");
    }
    acquire_hold(&pool, customer, ids[0], &[seat(0)], app.now())
        .await
        .unwrap();

    // Anything beyond the service status still waits for the schedule to end.
    b["expectedVersion"] = json!(paused["version"].as_i64().unwrap() + 1);
    b["seats"][0]["type"] = json!("VIP");
    let refused = app.write("PUT", &layout, &admin, b, 409).await;
    assert_eq!(refused["code"], "LAYOUT_IN_USE");
    assert_eq!(refused["context"], Value::Null);
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_schedule_transitions_overlap_permissions_and_stale_impact(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let (_, limited) = app.provision(&pool, "limited", "ADMIN", false).await;
    let (room, show) = app
        .room_show(&admin, "Schedule room", "2026-11-21T12:00:00Z")
        .await;
    let sh = show["id"].as_str().unwrap();
    let mut b = json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":"2026-11-21T14:10:00Z","pricingCategory":"WEEKDAY","status":"ACTIVE"});
    assert_eq!(
        app.write("POST", "/admin/showtimes", &admin, b.clone(), 409)
            .await["code"],
        "SCHEDULE_OVERLAP"
    );
    b["startsAt"] = json!("2026-11-21T14:15:00Z");
    app.write("POST", "/admin/showtimes", &admin, b, 201).await;
    let mp = format!("/admin/movies/{MOVIE}");
    assert_eq!(
        app.write(
            "PATCH",
            &mp,
            &admin,
            json!({"expectedVersion":1,"durationMinutes":130}),
            409
        )
        .await["code"],
        "DURATION_SCHEDULE_CONFLICT"
    );
    let path = format!("/admin/showtimes/{sh}");
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":1,"status":"DRAFT"}),
        422,
    )
    .await;
    assert_eq!(
        app.read(&format!("{path}/cancellation-impact"), Some(&limited), 403)
            .await["code"],
        "PERMISSION_REQUIRED"
    );
    let impact = app
        .read(&format!("{path}/cancellation-impact"), Some(&admin), 200)
        .await;
    let (customer, _) = app.provision(&pool, "customer", "CUSTOMER", false).await;
    let sid: i64 = sqlx::query_scalar("SELECT id FROM showtimes WHERE public_id::text=$1")
        .bind(sh)
        .fetch_one(&pool)
        .await
        .unwrap();
    let seat = Uuid::parse_str(room["seats"][0]["id"].as_str().unwrap()).unwrap();
    acquire_hold(&pool, customer, sid, &[seat], app.now())
        .await
        .unwrap();
    assert_eq!(app.write("POST",&format!("{path}/cancellations"),&admin,json!({"expectedVersion":1,"impactToken":impact["impactToken"],"confirm":true,"reason":"old impact"}),409).await["code"],"CANCELLATION_IMPACT_STALE");
    for change in [
        json!({"movieId":"04000000-0000-0000-0000-000000000002"}),
        json!({"pricingCategory":"WEEKEND"}),
        json!({"startsAt":"2026-11-22T12:00:00Z"}),
    ] {
        let mut b = change;
        b["expectedVersion"] = json!(1);
        assert_eq!(
            app.write("PATCH", &path, &admin, b, 409).await["code"],
            "SHOWTIME_HAS_RESERVATIONS"
        );
    }
    app.cancel(&admin, &show).await;
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":2,"status":"ACTIVE"}),
        409,
    )
    .await;
    assert!(cancellation::run_once(&pool, app.now()).await.unwrap());
    assert!(!cancellation::run_once(&pool, app.now()).await.unwrap());
    assert_eq!(
        app.read(&path, Some(&admin), 200).await["cancellationStatus"],
        "COMPLETED"
    );
    assert!(
        acquire_hold(&pool, customer, sid, &[seat], app.now())
            .await
            .is_err()
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_week_includes_previous_night_cleaning(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    // The film ends at 23:55 local time, but the room is occupied until 00:10.
    let (room, show) = app
        .room_show(&admin, "Midnight", "2026-11-21T14:55:00Z")
        .await;
    let url = format!(
        "/admin/showtimes?roomId={}&date=2026-11-22",
        room["id"].as_str().unwrap()
    );
    assert_eq!(app.read(&url, Some(&admin), 200).await["items"], json!([]));
    sqlx::query("UPDATE system_settings SET value='20' WHERE key='cleaning_minutes'")
        .execute(&pool)
        .await
        .unwrap();
    let week = app
        .read(&format!("{url}&windowDays=7"), Some(&admin), 200)
        .await;
    assert_eq!(week["items"][0]["id"], show["id"]);
    assert_eq!(week["items"][0]["cleaningMinutes"], 15);
    assert_eq!(week["cleaningMinutes"], 20);
    assert!(week["serverTime"].is_string());
    app.read(&format!("{url}&windowDays=9"), Some(&admin), 400)
        .await;
    app.read("/showtimes?date=2026-11-22&windowDays=7", None, 400)
        .await;
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn uc0609_dev_seed_repeatability_and_historical_layout(pool: PgPool) {
    const SEED: &str = concat!(
        include_str!("../../../../sql/seed/003_uc0609.sql"),
        include_str!("../../../../sql/fixtures/003_uc0609_catalogue.sql"),
    );
    sqlx::raw_sql(SEED).execute(&pool).await.unwrap();
    let snapshot = seed_snapshot(&pool).await;
    sqlx::raw_sql(SEED).execute(&pool).await.unwrap();
    assert_eq!(seed_snapshot(&pool).await, snapshot);
    let app = Server::start(pool.clone()).await;
    let mut admin = String::new();
    let mut customer = String::new();
    for (name, role) in [
        ("customer", "CUSTOMER"),
        ("staff", "STAFF"),
        ("admin", "ADMIN"),
        ("admin-limited", "ADMIN"),
    ] {
        let session = app
            .call(
                "POST",
                "/auth/sessions",
                None,
                json!({"email":format!("{name}@uc0609.example.invalid"),"password":PASSWORD}),
                None,
                200,
            )
            .await;
        assert_eq!(session["user"]["role"], role);
        if name == "customer" {
            customer = session["accessToken"].as_str().unwrap().into();
        }
        if name == "admin" {
            admin = session["accessToken"].as_str().unwrap().into();
        }
    }
    let show:Value=sqlx::query_scalar("SELECT jsonb_build_object('id',public_id) FROM showtimes WHERE public_id=md5('uc0609/show/upcoming')::uuid").fetch_one(&pool).await.unwrap();
    app.cancel(&admin, &show).await;
    assert!(cancellation::run_once(&pool, app.now()).await.unwrap());
    let rid: String = sqlx::query_scalar(
        "SELECT public_id::text FROM rooms WHERE public_id=md5('uc0609/room/aisle')::uuid",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let path = format!("/admin/rooms/{rid}");
    let room = app.read(&path, Some(&admin), 200).await;
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":room["version"],"operationalStatus":"MAINTENANCE"}),
        200,
    )
    .await;
    let mut seats = room["seats"].clone();
    seats[0]["label"] = json!("Renamed");
    seats.as_array_mut().unwrap().remove(2);
    app.write(
        "PUT",
        &format!("{path}/layout"),
        &admin,
        json!({"expectedVersion":2,"rows":2,"columns":3,"seats":seats}),
        200,
    )
    .await;
    let history:Value=sqlx::query_scalar("SELECT jsonb_build_object('capacity',sh.capacity_snapshot,'layout',sh.layout_version,'ticket',t.status,'snapshot',lv.seats_snapshot) FROM showtimes sh JOIN room_layout_versions lv ON lv.room_id=sh.room_id AND lv.layout_version=sh.layout_version CROSS JOIN tickets t WHERE sh.public_id=md5('uc0609/show/past')::uuid AND t.public_id=md5('uc0609/ticket/history')::uuid").fetch_one(&pool).await.unwrap();
    assert_eq!(history["capacity"], 3);
    assert_eq!(history["layout"], 1);
    assert_eq!(history["ticket"], "USED");
    assert_eq!(history["snapshot"][0]["label"], "Blue");
    let ticket: String = sqlx::query_scalar(
        "SELECT public_id::text FROM tickets WHERE public_id=md5('uc0609/ticket/history')::uuid",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        app.read(&format!("/tickets/{ticket}"), Some(&customer), 200)
            .await["seatLabel"],
        "Blue"
    );
    let after = seed_snapshot(&pool).await;
    sqlx::raw_sql(SEED).execute(&pool).await.unwrap();
    assert_eq!(seed_snapshot(&pool).await, after);
}
async fn seed_snapshot(pool: &PgPool) -> Value {
    sqlx::query_scalar("SELECT jsonb_build_object('movies',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM movies m),'rooms',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM rooms r),'seats',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM seats s),'shows',(SELECT jsonb_agg(to_jsonb(sh) ORDER BY id) FROM showtimes sh),'layouts',(SELECT jsonb_agg(to_jsonb(lv) ORDER BY room_id,layout_version) FROM room_layout_versions lv),'bookings',(SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM bookings b),'payments',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM payments p),'tickets',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM tickets t))").fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "../../sql/migrations")]
async fn uc06_concurrent_registration_and_login_credential_change(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let body =
        json!({"displayName":"Concurrent","email":" Same@example.invalid ","password":PASSWORD});
    let a = app
        .client
        .post(format!("{}/auth/registrations", app.base))
        .header("Idempotency-Key", Uuid::new_v4().to_string())
        .json(&body);
    let b = app
        .client
        .post(format!("{}/auth/registrations", app.base))
        .header("Idempotency-Key", Uuid::new_v4().to_string())
        .json(&body);
    let (a, b) = tokio::join!(a.send(), b.send());
    let mut statuses = [a.unwrap().status().as_u16(), b.unwrap().status().as_u16()];
    statuses.sort();
    assert_eq!(statuses, [201, 409]);
    let (uid, token) = app
        .provision(&pool, "race-customer", "CUSTOMER", false)
        .await;
    let mut fence = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(uid)
        .fetch_one(&mut *fence)
        .await
        .unwrap();
    let change = app
        .client
        .put(format!("{}/me/credentials", app.base))
        .bearer_auth(token)
        .header("Idempotency-Key", Uuid::new_v4().to_string())
        .json(&json!({"currentPassword":PASSWORD,"newPassword":"ChangedDuringLogin123!"}));
    let change = tokio::spawn(async move { change.send().await.unwrap() });
    wait_for_account_waiter(&pool, "%FOR UPDATE%").await;
    let login = app
        .client
        .post(format!("{}/auth/sessions", app.base))
        .json(&json!({"email":"race-customer@example.invalid","password":PASSWORD}));
    let login = tokio::spawn(async move { login.send().await.unwrap() });
    wait_for_account_waiter(&pool, "%FOR SHARE%").await;
    fence.commit().await.unwrap();
    assert_eq!(change.await.unwrap().status(), 204);
    assert_eq!(login.await.unwrap().status(), 401);
    let active: i64 =
        sqlx::query_scalar("SELECT count(*) FROM sessions WHERE user_id=$1 AND revoked_at IS NULL")
            .bind(uid)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(active, 0);
    app.call(
        "POST",
        "/auth/sessions",
        None,
        json!({"email":"race-customer@example.invalid","password":"ChangedDuringLogin123!"}),
        None,
        200,
    )
    .await;
}
async fn wait_for_account_waiter(pool: &PgPool, pattern: &str) {
    tokio::time::timeout(std::time::Duration::from_secs(10),async{
        loop{
            let found:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM users%' AND query LIKE $1)").bind(pattern).fetch_one(pool).await.unwrap();
            if found{break;}tokio::task::yield_now().await;
        }
    }).await.expect("account operation must be waiting at the authoritative lock");
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_draft_activation_validation_and_concurrent_schedule(pool: PgPool) {
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let room = app
        .write(
            "POST",
            "/admin/rooms",
            &admin,
            json!({"name":"Draft room","format":"2D","rows":1,"columns":2}),
            201,
        )
        .await;
    let mut input = json!({"movieId":MOVIE,"roomId":room["id"],"startsAt":"2026-11-21T12:00:00Z","pricingCategory":"WEEKDAY","status":"DRAFT"});
    app.write("POST", "/admin/showtimes", &admin, input.clone(), 422)
        .await;
    app.activate_room(&admin, &room).await;
    let draft = app
        .write("POST", "/admin/showtimes", &admin, input.clone(), 201)
        .await;
    let path = format!("/admin/showtimes/{}", draft["id"].as_str().unwrap());
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM showtime_seats WHERE showtime_id=(SELECT id FROM showtimes WHERE public_id::text=$1)").bind(draft["id"].as_str().unwrap()).fetch_one(&pool).await.unwrap();
    assert_eq!(count, 0);
    app.read(
        &format!("/showtimes/{}", draft["id"].as_str().unwrap()),
        None,
        404,
    )
    .await;
    let active = app
        .write(
            "PATCH",
            &path,
            &admin,
            json!({"expectedVersion":1,"status":"ACTIVE"}),
            200,
        )
        .await;
    assert_eq!(active["version"], 2);
    let no_op = app
        .write(
            "PATCH",
            &path,
            &admin,
            json!({"expectedVersion":2,"startsAt":"2026-11-21T19:00:00+07:00","status":"ACTIVE"}),
            200,
        )
        .await;
    assert_eq!(no_op, active);
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM showtime_seats WHERE showtime_id=(SELECT id FROM showtimes WHERE public_id::text=$1)").bind(draft["id"].as_str().unwrap()).fetch_one(&pool).await.unwrap();
    assert_eq!(count, 2);
    app.write(
        "PATCH",
        &path,
        &admin,
        json!({"expectedVersion":1,"startsAt":"2026-11-21T18:00:00Z"}),
        409,
    )
    .await;
    input["startsAt"] = json!("2026-11-22T12:00:00Z");
    input["status"] = json!("ACTIVE");
    let a = app
        .client
        .post(format!("{}/admin/showtimes", app.base))
        .bearer_auth(&admin)
        .header("Idempotency-Key", Uuid::new_v4().to_string())
        .json(&input);
    let b = app
        .client
        .post(format!("{}/admin/showtimes", app.base))
        .bearer_auth(&admin)
        .header("Idempotency-Key", Uuid::new_v4().to_string())
        .json(&input);
    let (a, b) = tokio::join!(a.send(), b.send());
    let mut status = [a.unwrap().status().as_u16(), b.unwrap().status().as_u16()];
    status.sort();
    assert_eq!(status, [201, 409]);
    input["startsAt"] = json!("2026-11-19T12:00:00Z");
    app.write("POST", "/admin/showtimes", &admin, input.clone(), 422)
        .await;
    input["startsAt"] = json!("2026-11-23T12:00:00Z");
    input["movieId"] = json!("04000000-0000-0000-0000-000000000003");
    app.write("POST", "/admin/showtimes", &admin, input.clone(), 422)
        .await;
    input["movieId"] = json!(MOVIE);
    sqlx::query("DELETE FROM system_settings WHERE key='cleaning_minutes'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        app.write("POST", "/admin/showtimes", &admin, input, 422)
            .await["code"],
        "CLEANING_INTERVAL_UNCONFIGURED"
    );
    sqlx::query("UPDATE showtimes SET status='COMPLETED' WHERE public_id::text=$1")
        .bind(draft["id"].as_str().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        app.write(
            "PATCH",
            &path,
            &admin,
            json!({"expectedVersion":2,"status":"ACTIVE"}),
            409
        )
        .await["code"],
        "SHOWTIME_TERMINAL"
    );
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("be04"))]
async fn uc09_admission_rechecks_clock_after_waiting_for_lock(pool: PgPool) {
    use crate::http::v1::tickets::{PgTicketStore, TicketStore};
    let app = Server::start(pool.clone()).await;
    let (_, admin) = app.provision(&pool, "admin", "ADMIN", true).await;
    let (customer, _) = app.provision(&pool, "customer", "CUSTOMER", false).await;
    let (_, staff) = app.provision(&pool, "staff", "STAFF", false).await;
    let (room, show) = app
        .room_show(&admin, "Clock race room", "2026-11-20T10:20:00Z")
        .await;
    let (payment, booking, sh) = payment_fixture(&pool, &app, customer, &room, &show).await;
    apply_verified_success(&pool, payment, app.now())
        .await
        .unwrap();
    PgTicketStore::new(pool.clone(), "https://example.invalid".into())
        .issue_tickets_for_booking(booking)
        .await
        .unwrap();
    let ticket:String=sqlx::query_scalar("SELECT t.public_id::text FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id WHERE bi.booking_id=$1 LIMIT 1").bind(booking).fetch_one(&pool).await.unwrap();
    let mut fence = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM showtimes WHERE id=$1 FOR UPDATE")
        .bind(sh)
        .fetch_one(&mut *fence)
        .await
        .unwrap();
    let req=app.client.post(format!("{}/staff/admissions",app.base)).bearer_auth(&staff).header("Idempotency-Key",Uuid::new_v4().to_string()).json(&json!({"showtimeId":show["id"],"ticketIdentifier":ticket.to_uppercase(),"attemptId":"clock-boundary-attempt"}));
    let scan = tokio::spawn(async move { req.send().await.unwrap() });
    wait_for_showtime_waiter(&pool).await;
    app.clock.store(
        "2026-11-20T10:35:00Z"
            .parse::<DateTime<Utc>>()
            .unwrap()
            .timestamp(),
        Ordering::SeqCst,
    );
    fence.commit().await.unwrap();
    let res = scan.await.unwrap();
    assert_eq!(res.status(), 409);
    assert_eq!(
        res.json::<Value>().await.unwrap()["code"],
        "OUTSIDE_ADMISSION_WINDOW"
    );
}
