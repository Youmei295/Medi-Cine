//! One discovery matrix shared with the executable integration runner.
use super::*;
use chrono::{DateTime, Duration, Utc};
use std::{net::SocketAddr, path::PathBuf, process::Command, sync::Arc};

async fn verify(pool: PgPool, group: &'static str) {
    let now: DateTime<Utc> = "2026-11-20T10:00:00Z".parse().unwrap();
    let snapshot = snapshot(&pool).await;
    let router = build(
        AppState {
            pool: pool.clone(),
            session_ttl: Duration::hours(8),
            now: Arc::new(move || now),
            login_limits: Arc::default(),
        },
        Router::new(),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    if group == "outage" {
        pool.close().await;
    }
    let result = tokio::task::spawn_blocking(move || {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_owned();
        Command::new(std::env::var("PYTHON").unwrap_or_else(|_| "python".into()))
            .arg(root.join("scripts/verify_uc01.py"))
            .args(["--base-url", &base, "--group", group, "--manifest"])
            .arg(root.join("src/backend/src/http/fixtures/uc01_manifest.json"))
            .output()
            .expect("Python with PyYAML and jsonschema is required, as for the contract validator")
    })
    .await
    .unwrap();
    server.abort();
    assert!(
        result.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
    if group != "outage" {
        assert_eq!(
            self::snapshot(&pool).await,
            snapshot,
            "public reads changed stored data"
        );
    }
}

async fn snapshot(pool: &PgPool) -> Value {
    sqlx::query_scalar("SELECT jsonb_build_object('movies',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM movies x),'shows',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM showtimes x),'inventory',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM showtime_seats x),'holds',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM seat_holds x),'bookings',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM bookings x),'payments',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM payments x),'tickets',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM tickets x),'reviews',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM reviews x))")
        .fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc01"))]
async fn uc01_catalogue_filters_and_pagination(pool: PgPool) {
    verify(pool, "catalogue").await;
}
#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc01"))]
async fn uc01_details_and_empty_showtimes(pool: PgPool) {
    verify(pool, "details").await;
}
#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc01"))]
async fn uc01_public_showtimes_and_vietnam_midnight(pool: PgPool) {
    verify(pool, "showtimes").await;
}
#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc01"))]
async fn uc01_invalid_queries_and_foreign_cursors(pool: PgPool) {
    verify(pool, "errors").await;
}
#[sqlx::test(migrations = "../../sql/migrations", fixtures("uc01"))]
async fn uc01_database_outage(pool: PgPool) {
    verify(pool, "outage").await;
}
