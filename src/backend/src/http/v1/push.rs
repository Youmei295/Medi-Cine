use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, post},
};
use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::push::{
        DEFAULT_PUSH_ALLOWED_HOSTS, MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER, PushConfig, PushInput,
        PushSubscriptionDto, validate_push_input,
    },
    http::{
        auth::{AuthenticatedActor, BoxFuture, CustomerActor},
        extract::{StrictJson, extract_idempotency_key},
        request_id::is_valid_opaque_id,
        v1::pricing::{check_idempotency_replay, store_idempotency_record, unwrap_strict_json},
        v1_error::ApiError,
    },
    state::AppState,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CreatePushOutcome {
    Created(PushSubscriptionDto),
    Upserted(PushSubscriptionDto),
    Replayed(PushSubscriptionDto),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeletePushOutcome {
    Deleted,
    Replayed,
}

/// Persistence abstraction for UC20 customer Web Push subscriptions.
pub trait PushSubscriptionStore: Send + Sync {
    fn allowed_hosts(&self) -> &[String];

    fn check_create_availability<'a>(&'a self) -> BoxFuture<'a, Result<(), ApiError>>;

    fn create_subscription<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PushInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<CreatePushOutcome, ApiError>>;

    fn delete_subscription<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        subscription_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<DeletePushOutcome, ApiError>>;
}

/// PostgreSQL implementation of UC20 backed by `push_subscriptions`, `system_settings`, and `idempotency_keys`.
#[derive(Clone)]
pub struct PgPushSubscriptionStore {
    pool: PgPool,
    config: PushConfig,
}

impl PgPushSubscriptionStore {
    pub fn from_env(pool: PgPool) -> Self {
        Self {
            pool,
            config: PushConfig::from_env(),
        }
    }

    pub fn new(pool: PgPool, config: PushConfig) -> Self {
        Self { pool, config }
    }
}

impl PushSubscriptionStore for PgPushSubscriptionStore {
    fn allowed_hosts(&self) -> &[String] {
        &self.config.allowed_hosts
    }

    fn check_create_availability<'a>(&'a self) -> BoxFuture<'a, Result<(), ApiError>> {
        Box::pin(async move {
            let push_enabled: Option<serde_json::Value> =
                sqlx::query_scalar("SELECT value FROM system_settings WHERE key = 'push_enabled'")
                    .fetch_optional(&self.pool)
                    .await
                    .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            if push_enabled != Some(serde_json::Value::Bool(true)) {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "FEATURE_DISABLED",
                    "PWA push notifications are currently disabled",
                ));
            }

            if !self.config.is_configured() {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "PUSH_CONFIGURATION_UNAVAILABLE",
                    "Push notification configuration is unavailable",
                ));
            }

            Ok(())
        })
    }

    fn create_subscription<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PushInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<CreatePushOutcome, ApiError>> {
        Box::pin(async move {
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if let Some(replayed) = check_idempotency_replay::<PushSubscriptionDto>(
                &mut tx,
                &scope,
                "createPushSubscription",
                idempotency_key,
                request_hash,
                now,
            )
            .await?
            {
                tx.commit().await.map_err(|_| {
                    ApiError::service_unavailable("Failed to finalize idempotent replay")
                })?;
                return Ok(CreatePushOutcome::Replayed(replayed));
            }

            let push_enabled: Option<serde_json::Value> =
                sqlx::query_scalar("SELECT value FROM system_settings WHERE key = 'push_enabled'")
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            if push_enabled != Some(serde_json::Value::Bool(true)) {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "FEATURE_DISABLED",
                    "PWA push notifications are currently disabled",
                ));
            }

            if !self.config.is_configured() {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "PUSH_CONFIGURATION_UNAVAILABLE",
                    "Push notification configuration is unavailable",
                ));
            }

            // Lock user first, then endpoint in a strict partial order to avoid deadlocks.
            let user_lock_key = format!("push_user:{}", actor.user_id);
            let endpoint_lock_key = format!("push_ep:{}", input.endpoint);
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 0)), pg_advisory_xact_lock(hashtextextended($2, 0))",
            )
            .bind(&user_lock_key)
            .bind(&endpoint_lock_key)
            .execute(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to acquire push subscription lock"))?;

            if let Some(active_ep_row) = sqlx::query(
                r#"
                SELECT user_id, device_id
                FROM push_subscriptions
                WHERE endpoint = $1 AND active = TRUE
                FOR UPDATE
                "#,
            )
            .bind(&input.endpoint)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to check active push endpoint"))?
            {
                let owner_id: i64 = active_ep_row
                    .try_get("user_id")
                    .map_err(|_| ApiError::internal("Failed to read subscription user_id"))?;
                let device_id: String = active_ep_row
                    .try_get("device_id")
                    .map_err(|_| ApiError::internal("Failed to read subscription device_id"))?;

                if owner_id != actor.user_id {
                    return Err(ApiError::conflict(
                        "PUSH_ENDPOINT_OWNED_BY_OTHER",
                        "This push endpoint is already registered to another account",
                    ));
                }
                if device_id != input.device_id {
                    return Err(ApiError::conflict(
                        "DEVICE_SUBSCRIPTION_CONFLICT",
                        "This push endpoint is already registered to another device on your account",
                    ));
                }
            }

            let existing_device = sqlx::query(
                r#"
                SELECT id, public_id, device_id, endpoint, active, created_at
                FROM push_subscriptions
                WHERE user_id = $1 AND device_id = $2
                FOR UPDATE
                "#,
            )
            .bind(actor.user_id)
            .bind(&input.device_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| {
                ApiError::service_unavailable("Failed to query device push subscription")
            })?;

            let (internal_id, dto, response_status, outcome) = if let Some(row) = existing_device {
                let id: i64 = row
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read subscription id"))?;
                let public_id: Uuid = row
                    .try_get("public_id")
                    .map_err(|_| ApiError::internal("Failed to read subscription public_id"))?;
                let device_id: String = row
                    .try_get("device_id")
                    .map_err(|_| ApiError::internal("Failed to read subscription device_id"))?;
                let current_endpoint: String = row
                    .try_get("endpoint")
                    .map_err(|_| ApiError::internal("Failed to read subscription endpoint"))?;
                let active: bool = row
                    .try_get("active")
                    .map_err(|_| ApiError::internal("Failed to read subscription active flag"))?;
                let created_at: DateTime<Utc> = row
                    .try_get("created_at")
                    .map_err(|_| ApiError::internal("Failed to read subscription created_at"))?;

                if active {
                    if current_endpoint != input.endpoint {
                        return Err(ApiError::conflict(
                            "DEVICE_SUBSCRIPTION_CONFLICT",
                            "This device already has an active subscription for a different endpoint",
                        ));
                    }

                    sqlx::query(
                        r#"
                        UPDATE push_subscriptions
                        SET p256dh = $2, auth = $3
                        WHERE id = $1
                        "#,
                    )
                    .bind(id)
                    .bind(&input.p256dh)
                    .bind(&input.auth)
                    .execute(&mut *tx)
                    .await
                    .map_err(map_pg_push_write_error)?;

                    let dto = PushSubscriptionDto {
                        id: public_id.to_string(),
                        device_id,
                        active: true,
                        created_at,
                    };
                    (id, dto.clone(), 200, CreatePushOutcome::Upserted(dto))
                } else {
                    ensure_active_subscription_quota(&mut tx, actor.user_id).await?;

                    let reactivated = sqlx::query(
                        r#"
                        UPDATE push_subscriptions
                        SET endpoint = $2, p256dh = $3, auth = $4, active = TRUE
                        WHERE id = $1
                        RETURNING id, public_id, device_id, active, created_at
                        "#,
                    )
                    .bind(id)
                    .bind(&input.endpoint)
                    .bind(&input.p256dh)
                    .bind(&input.auth)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(map_pg_push_write_error)?;

                    let dto = map_push_subscription_row(&reactivated)?;
                    (id, dto.clone(), 201, CreatePushOutcome::Created(dto))
                }
            } else {
                ensure_active_subscription_quota(&mut tx, actor.user_id).await?;

                let public_id = Uuid::new_v4();
                let inserted = sqlx::query(
                    r#"
                    INSERT INTO push_subscriptions (
                        public_id, user_id, device_id, endpoint, p256dh, auth, active, created_at
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
                    RETURNING id, public_id, device_id, active, created_at
                    "#,
                )
                .bind(public_id)
                .bind(actor.user_id)
                .bind(&input.device_id)
                .bind(&input.endpoint)
                .bind(&input.p256dh)
                .bind(&input.auth)
                .bind(now)
                .fetch_one(&mut *tx)
                .await
                .map_err(map_pg_push_write_error)?;

                let internal_id: i64 = inserted
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read subscription id"))?;
                let dto = map_push_subscription_row(&inserted)?;
                (
                    internal_id,
                    dto.clone(),
                    201,
                    CreatePushOutcome::Created(dto),
                )
            };

            store_idempotency_record(
                &mut tx,
                &scope,
                "createPushSubscription",
                idempotency_key,
                request_hash,
                response_status,
                &dto,
                "PUSH_SUBSCRIPTION",
                internal_id,
                now,
            )
            .await?;

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit push subscription"))?;

            Ok(outcome)
        })
    }

    fn delete_subscription<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        subscription_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<DeletePushOutcome, ApiError>> {
        Box::pin(async move {
            let Ok(sub_uuid) = Uuid::parse_str(subscription_id) else {
                return Err(ApiError::not_found("Push subscription not found"));
            };

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if check_idempotency_replay::<serde_json::Value>(
                &mut tx,
                &scope,
                "deletePushSubscription",
                idempotency_key,
                request_hash,
                now,
            )
            .await?
            .is_some()
            {
                tx.commit().await.map_err(|_| {
                    ApiError::service_unavailable("Failed to finalize idempotent replay")
                })?;
                return Ok(DeletePushOutcome::Replayed);
            }

            let row = sqlx::query(
                r#"
                SELECT id, active
                FROM push_subscriptions
                WHERE public_id = $1 AND user_id = $2
                FOR UPDATE
                "#,
            )
            .bind(sub_uuid)
            .bind(actor.user_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to query push subscription"))?;

            let Some(row) = row else {
                return Err(ApiError::not_found("Push subscription not found"));
            };

            let internal_id: i64 = row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read subscription id"))?;
            let active: bool = row
                .try_get("active")
                .map_err(|_| ApiError::internal("Failed to read subscription active flag"))?;

            if active {
                sqlx::query("UPDATE push_subscriptions SET active = FALSE WHERE id = $1")
                    .bind(internal_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|_| {
                        ApiError::service_unavailable("Failed to deactivate push subscription")
                    })?;
            }

            store_idempotency_record(
                &mut tx,
                &scope,
                "deletePushSubscription",
                idempotency_key,
                request_hash,
                204,
                &serde_json::json!({}),
                "PUSH_SUBSCRIPTION",
                internal_id,
                now,
            )
            .await?;

            tx.commit().await.map_err(|_| {
                ApiError::service_unavailable("Failed to commit push subscription deactivation")
            })?;

            Ok(DeletePushOutcome::Deleted)
        })
    }
}

async fn ensure_active_subscription_quota(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: i64,
) -> Result<(), ApiError> {
    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM push_subscriptions WHERE user_id = $1 AND active = TRUE",
    )
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|_| ApiError::service_unavailable("Failed to check push subscription quota"))?;

    if active_count >= MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER as i64 {
        return Err(ApiError::unprocessable(
            "LIMIT_EXCEEDED",
            "Maximum number of active push subscriptions reached",
            vec![],
        ));
    }

    Ok(())
}

fn map_push_subscription_row(row: &sqlx::postgres::PgRow) -> Result<PushSubscriptionDto, ApiError> {
    let public_id: Uuid = row
        .try_get("public_id")
        .map_err(|_| ApiError::internal("Failed to read subscription public_id"))?;
    Ok(PushSubscriptionDto {
        id: public_id.to_string(),
        device_id: row
            .try_get("device_id")
            .map_err(|_| ApiError::internal("Failed to read subscription device_id"))?,
        active: row
            .try_get("active")
            .map_err(|_| ApiError::internal("Failed to read subscription active"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| ApiError::internal("Failed to read subscription created_at"))?,
    })
}

fn map_pg_push_write_error(err: sqlx::Error) -> ApiError {
    if let Some(db_err) = err.as_database_error()
        && db_err.code().as_deref() == Some("23505")
    {
        return match db_err.constraint() {
            Some("uq_push_subscriptions_active_endpoint") => ApiError::conflict(
                "PUSH_ENDPOINT_OWNED_BY_OTHER",
                "This push endpoint is already registered to another account",
            ),
            Some("uq_push_subscriptions_user_device") => ApiError::conflict(
                "DEVICE_SUBSCRIPTION_CONFLICT",
                "This device already has a push subscription",
            ),
            _ => ApiError::conflict(
                "DEVICE_SUBSCRIPTION_CONFLICT",
                "Push subscription conflicts with an existing registration",
            ),
        };
    }
    ApiError::service_unavailable("Failed to persist push subscription")
}

/// In-memory store for deterministic UC20 HTTP tests.
#[derive(Debug, Clone)]
pub struct InMemoryPushRecord {
    pub internal_id: i64,
    pub owner_user_id: i64,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub dto: PushSubscriptionDto,
}

#[derive(Debug)]
struct InMemoryPushState {
    push_enabled: bool,
    configured: bool,
    next_id: i64,
    items: Vec<InMemoryPushRecord>,
    create_idempotency: HashMap<(String, String), (String, PushSubscriptionDto)>,
    delete_idempotency: HashMap<(String, String), String>,
}

#[derive(Debug, Clone)]
pub struct InMemoryPushSubscriptionStore {
    allowed_hosts: Vec<String>,
    inner: Arc<Mutex<InMemoryPushState>>,
}

impl Default for InMemoryPushSubscriptionStore {
    fn default() -> Self {
        Self::new(
            true,
            true,
            DEFAULT_PUSH_ALLOWED_HOSTS
                .iter()
                .map(|s| (*s).to_owned())
                .collect(),
        )
    }
}

impl InMemoryPushSubscriptionStore {
    pub fn new(push_enabled: bool, configured: bool, allowed_hosts: Vec<String>) -> Self {
        Self {
            allowed_hosts,
            inner: Arc::new(Mutex::new(InMemoryPushState {
                push_enabled,
                configured,
                next_id: 1,
                items: Vec::new(),
                create_idempotency: HashMap::new(),
                delete_idempotency: HashMap::new(),
            })),
        }
    }

    pub fn set_push_enabled(&self, enabled: bool) {
        self.inner
            .lock()
            .expect("InMemoryPushSubscriptionStore lock poisoned")
            .push_enabled = enabled;
    }

    pub fn set_configured(&self, configured: bool) {
        self.inner
            .lock()
            .expect("InMemoryPushSubscriptionStore lock poisoned")
            .configured = configured;
    }

    pub fn subscriptions_for_user(&self, user_id: i64) -> Vec<PushSubscriptionDto> {
        self.inner
            .lock()
            .expect("InMemoryPushSubscriptionStore lock poisoned")
            .items
            .iter()
            .filter(|r| r.owner_user_id == user_id)
            .map(|r| r.dto.clone())
            .collect()
    }
}

impl PushSubscriptionStore for InMemoryPushSubscriptionStore {
    fn allowed_hosts(&self) -> &[String] {
        &self.allowed_hosts
    }

    fn check_create_availability<'a>(&'a self) -> BoxFuture<'a, Result<(), ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;
            if !guard.push_enabled {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "FEATURE_DISABLED",
                    "PWA push notifications are currently disabled",
                ));
            }
            if !guard.configured {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "PUSH_CONFIGURATION_UNAVAILABLE",
                    "Push notification configuration is unavailable",
                ));
            }
            Ok(())
        })
    }

    fn create_subscription<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PushInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<CreatePushOutcome, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let idem_key = (actor.public_id.to_string(), idempotency_key.to_owned());
            if let Some((stored_hash, stored_dto)) = guard.create_idempotency.get(&idem_key) {
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(CreatePushOutcome::Replayed(stored_dto.clone()));
            }

            if !guard.push_enabled {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "FEATURE_DISABLED",
                    "PWA push notifications are currently disabled",
                ));
            }
            if !guard.configured {
                return Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "PUSH_CONFIGURATION_UNAVAILABLE",
                    "Push notification configuration is unavailable",
                ));
            }

            if let Some(active_ep) = guard
                .items
                .iter()
                .find(|r| r.dto.active && r.endpoint == input.endpoint)
            {
                if active_ep.owner_user_id != actor.user_id {
                    return Err(ApiError::conflict(
                        "PUSH_ENDPOINT_OWNED_BY_OTHER",
                        "This push endpoint is already registered to another account",
                    ));
                }
                if active_ep.dto.device_id != input.device_id {
                    return Err(ApiError::conflict(
                        "DEVICE_SUBSCRIPTION_CONFLICT",
                        "This push endpoint is already registered to another device on your account",
                    ));
                }
            }

            let active_count = guard
                .items
                .iter()
                .filter(|r| r.owner_user_id == actor.user_id && r.dto.active)
                .count();

            let (dto, outcome) = if let Some(existing) = guard
                .items
                .iter_mut()
                .find(|r| r.owner_user_id == actor.user_id && r.dto.device_id == input.device_id)
            {
                if existing.dto.active {
                    if existing.endpoint != input.endpoint {
                        return Err(ApiError::conflict(
                            "DEVICE_SUBSCRIPTION_CONFLICT",
                            "This device already has an active subscription for a different endpoint",
                        ));
                    }
                    existing.p256dh = input.p256dh.clone();
                    existing.auth = input.auth.clone();
                    let dto = existing.dto.clone();
                    (dto.clone(), CreatePushOutcome::Upserted(dto))
                } else {
                    if active_count >= MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER {
                        return Err(ApiError::unprocessable(
                            "LIMIT_EXCEEDED",
                            "Maximum number of active push subscriptions reached",
                            vec![],
                        ));
                    }
                    existing.endpoint = input.endpoint.clone();
                    existing.p256dh = input.p256dh.clone();
                    existing.auth = input.auth.clone();
                    existing.dto.active = true;
                    let dto = existing.dto.clone();
                    (dto.clone(), CreatePushOutcome::Created(dto))
                }
            } else {
                if active_count >= MAX_ACTIVE_PUSH_SUBSCRIPTIONS_PER_USER {
                    return Err(ApiError::unprocessable(
                        "LIMIT_EXCEEDED",
                        "Maximum number of active push subscriptions reached",
                        vec![],
                    ));
                }

                let internal_id = guard.next_id;
                guard.next_id += 1;
                let dto = PushSubscriptionDto {
                    id: Uuid::new_v4().to_string(),
                    device_id: input.device_id.clone(),
                    active: true,
                    created_at: now,
                };
                guard.items.push(InMemoryPushRecord {
                    internal_id,
                    owner_user_id: actor.user_id,
                    endpoint: input.endpoint.clone(),
                    p256dh: input.p256dh.clone(),
                    auth: input.auth.clone(),
                    dto: dto.clone(),
                });
                (dto.clone(), CreatePushOutcome::Created(dto))
            };

            guard
                .create_idempotency
                .insert(idem_key, (request_hash.to_owned(), dto));

            Ok(outcome)
        })
    }

    fn delete_subscription<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        subscription_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        _now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<DeletePushOutcome, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let idem_key = (actor.public_id.to_string(), idempotency_key.to_owned());
            if let Some(stored_hash) = guard.delete_idempotency.get(&idem_key) {
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(DeletePushOutcome::Replayed);
            }

            let Some(rec) = guard
                .items
                .iter_mut()
                .find(|r| r.owner_user_id == actor.user_id && r.dto.id == subscription_id)
            else {
                return Err(ApiError::not_found("Push subscription not found"));
            };

            rec.dto.active = false;
            guard
                .delete_idempotency
                .insert(idem_key, request_hash.to_owned());

            Ok(DeletePushOutcome::Deleted)
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/me/push-subscriptions", post(create_push_subscription))
        .route(
            "/me/push-subscriptions/{subscriptionId}",
            delete(delete_push_subscription),
        )
}

async fn create_push_subscription(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<StrictJson<PushInput>, ApiError>,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    let input = unwrap_strict_json(body)?;
    state.push.check_create_availability().await?;

    let details = validate_push_input(&input, state.push.allowed_hosts());
    if !details.is_empty() {
        return Err(ApiError::validation_error(
            "Push subscription input failed validation",
            details,
        ));
    }

    let hash = compute_create_fingerprint(&input)?;
    let now = state.clock.now();

    match state
        .push
        .create_subscription(&actor, idempotency_key, &hash, &input, now)
        .await?
    {
        CreatePushOutcome::Created(dto) => Ok((StatusCode::CREATED, Json(dto)).into_response()),
        CreatePushOutcome::Upserted(dto) => Ok((StatusCode::OK, Json(dto)).into_response()),
        CreatePushOutcome::Replayed(dto) => {
            let mut resp = (StatusCode::OK, Json(dto)).into_response();
            resp.headers_mut()
                .insert("idempotency-replayed", HeaderValue::from_static("true"));
            Ok(resp)
        }
    }
}

async fn delete_push_subscription(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(subscription_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    if !is_valid_opaque_id(&subscription_id) {
        return Err(ApiError::not_found("Push subscription not found"));
    }

    let hash = compute_delete_fingerprint(&subscription_id);
    let now = state.clock.now();

    match state
        .push
        .delete_subscription(&actor, &subscription_id, idempotency_key, &hash, now)
        .await?
    {
        DeletePushOutcome::Deleted => Ok(StatusCode::NO_CONTENT.into_response()),
        DeletePushOutcome::Replayed => {
            let mut resp = StatusCode::NO_CONTENT.into_response();
            resp.headers_mut()
                .insert("idempotency-replayed", HeaderValue::from_static("true"));
            Ok(resp)
        }
    }
}

fn compute_create_fingerprint(input: &PushInput) -> Result<String, ApiError> {
    let canonical = serde_json::to_vec(input)
        .map_err(|_| ApiError::internal("Failed to serialize push subscription input"))?;
    let mut hasher = Sha256::new();
    hasher.update(b"POST\0/api/v1/me/push-subscriptions\0");
    hasher.update(&canonical);
    Ok(hex::encode(hasher.finalize()))
}

fn compute_delete_fingerprint(subscription_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"DELETE\0/api/v1/me/push-subscriptions/");
    hasher.update(subscription_id.as_bytes());
    hex::encode(hasher.finalize())
}
