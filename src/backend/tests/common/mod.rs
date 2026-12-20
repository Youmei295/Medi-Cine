#![allow(dead_code)]

use std::{env, sync::Arc};

use axum::{body::Body, response::Response};
use http_body_util::BodyExt;
use medi_cine_backend::{
    db,
    http::auth::{AuthenticatedActor, Role, StaticAuthVerifier, hash_session_token},
    state::AppState,
};
use serde::de::DeserializeOwned;
use sqlx::PgPool;
use uuid::Uuid;

pub const CUSTOMER_TOKEN: &str = "test-customer-token";
pub const STAFF_TOKEN: &str = "test-staff-token";
pub const ADMIN_TOKEN: &str = "test-admin-token";

/// Builds a lazy `PgPool` pointing at an unreachable local port for pure HTTP unit tests.
pub fn dummy_pool() -> PgPool {
    db::connect_lazy("postgresql://medi_cine:test@127.0.0.1:1/medi_cine")
        .expect("dummy postgres url should parse")
}

/// Builds an `AppState` backed by deterministic static tokens for CUSTOMER, STAFF, and ADMIN.
pub fn state_with_static_auth() -> AppState {
    let verifier = StaticAuthVerifier::new()
        .with_token(
            CUSTOMER_TOKEN,
            AuthenticatedActor {
                user_id: 1,
                public_id: Uuid::from_u128(1),
                role: Role::Customer,
                session_id: 101,
            },
        )
        .with_token(
            STAFF_TOKEN,
            AuthenticatedActor {
                user_id: 2,
                public_id: Uuid::from_u128(2),
                role: Role::Staff,
                session_id: 102,
            },
        )
        .with_token(
            ADMIN_TOKEN,
            AuthenticatedActor {
                user_id: 3,
                public_id: Uuid::from_u128(3),
                role: Role::Admin,
                session_id: 103,
            },
        );

    AppState::with_auth(dummy_pool(), Arc::new(verifier))
}

/// Connects to a real PostgreSQL test database configured via `TEST_DATABASE_URL` or `DATABASE_URL`.
pub async fn connect_test_db() -> PgPool {
    let url = env::var("TEST_DATABASE_URL")
        .or_else(|_| env::var("DATABASE_URL"))
        .expect("Set TEST_DATABASE_URL or DATABASE_URL to run PostgreSQL integration tests");

    PgPool::connect(&url)
        .await
        .expect("Failed to connect to PostgreSQL test database")
}

/// Inserts an active session for an existing user ID and returns the raw bearer token.
pub async fn insert_test_session(pool: &PgPool, user_id: i64) -> String {
    let raw_token = format!("sess_{}", Uuid::new_v4().simple());
    let token_hash = hash_session_token(&raw_token);

    sqlx::query(
        r#"
        INSERT INTO sessions (user_id, token_hash, expires_at)
        VALUES ($1, $2, now() + interval '8 hours')
        "#,
    )
    .bind(user_id)
    .bind(token_hash)
    .execute(pool)
    .await
    .expect("Failed to insert test session");

    raw_token
}

/// Reads and deserializes a JSON HTTP response body.
pub async fn read_json<T: DeserializeOwned>(response: Response<Body>) -> T {
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("Failed to collect response body")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("Response body is not valid JSON")
}
