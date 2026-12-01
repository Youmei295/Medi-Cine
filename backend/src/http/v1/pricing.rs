use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::pricing::{
        PriceRuleDto, PriceRuleInput, PriceRuleUpdate, PricingCategory, SeatType,
        validate_price_rule_input, validate_price_rule_update,
    },
    http::{
        auth::{AdminActor, AuthenticatedActor, BoxFuture},
        extract::{StrictJson, ValidatedQuery, extract_idempotency_key},
        pagination::{CursorToken, Page, parse_page_limit},
        request_id::is_valid_opaque_id,
        v1_error::ApiError,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PriceRuleListQuery {
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

#[derive(Debug, Clone)]
pub enum WriteOutcome<T> {
    Committed(T),
    Replayed(T),
}

/// Persistence abstraction for UC10 ticket pricing rules.
pub trait PriceRuleStore: Send + Sync {
    fn list_price_rules<'a>(
        &'a self,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<PriceRuleDto>, ApiError>>;

    fn get_price_rule<'a>(
        &'a self,
        price_rule_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PriceRuleDto>, ApiError>>;

    fn create_price_rule<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PriceRuleInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PriceRuleDto>, ApiError>>;

    fn update_price_rule<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        price_rule_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PriceRuleUpdate,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PriceRuleDto>, ApiError>>;
}

/// PostgreSQL implementation of UC10 backed by `price_rules`, `seat_types`, and `idempotency_keys`.
#[derive(Clone)]
pub struct PgPriceRuleStore {
    pool: PgPool,
}

impl PgPriceRuleStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl PriceRuleStore for PgPriceRuleStore {
    fn list_price_rules<'a>(
        &'a self,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let fetch_limit = i64::from(limit) + 1;
            let cursor_id = cursor.map(|c| c.id);

            let rows = sqlx::query(
                r#"
                SELECT pr.id, pr.public_id, pr.version, st.name AS seat_type, pr.category, pr.price
                FROM price_rules pr
                JOIN seat_types st ON st.id = pr.seat_type_id
                WHERE ($1::bigint IS NULL OR pr.id < $1)
                ORDER BY pr.id DESC
                LIMIT $2
                "#,
            )
            .bind(cursor_id)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let has_more = rows.len() > limit as usize;
            let take = rows.len().min(limit as usize);
            let mut items = Vec::with_capacity(take);
            let mut last_id = None;

            for row in rows.into_iter().take(take) {
                let id: i64 = row
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read price rule id"))?;
                last_id = Some(id);
                items.push(map_price_rule_row(&row)?);
            }

            let next_cursor = if has_more {
                if let Some(id) = last_id {
                    Some(CursorToken::new(scope_parts, DateTime::<Utc>::UNIX_EPOCH, id).encode()?)
                } else {
                    None
                }
            } else {
                None
            };

            Ok(Page::new(items, next_cursor))
        })
    }

    fn get_price_rule<'a>(
        &'a self,
        price_rule_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let Ok(uuid) = Uuid::parse_str(price_rule_id) else {
                return Ok(None);
            };

            let row = sqlx::query(
                r#"
                SELECT pr.public_id, pr.version, st.name AS seat_type, pr.category, pr.price
                FROM price_rules pr
                JOIN seat_types st ON st.id = pr.seat_type_id
                WHERE pr.public_id = $1
                "#,
            )
            .bind(uuid)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            row.as_ref().map(map_price_rule_row).transpose()
        })
    }

    fn create_price_rule<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PriceRuleInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if let Some(replayed) = check_idempotency_replay::<PriceRuleDto>(
                &mut tx,
                &scope,
                "createPriceRule",
                idempotency_key,
                request_hash,
                now,
            )
            .await?
            {
                tx.commit().await.map_err(|_| {
                    ApiError::service_unavailable("Failed to finalize idempotent replay")
                })?;
                return Ok(WriteOutcome::Replayed(replayed));
            }

            let seat_type_id: Option<i64> =
                sqlx::query_scalar("SELECT id FROM seat_types WHERE name = $1")
                    .bind(input.seat_type.as_str())
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|_| ApiError::service_unavailable("Failed to look up seat type"))?;

            let Some(seat_type_id) = seat_type_id else {
                return Err(ApiError::unprocessable(
                    "INVALID_REFERENCE",
                    "Seat type does not exist",
                    vec![],
                ));
            };

            let public_id = Uuid::new_v4();
            let inserted = sqlx::query(
                r#"
                INSERT INTO price_rules (seat_type_id, category, price, public_id, version)
                VALUES ($1, $2, $3, $4, 1)
                RETURNING public_id, version, category, price
                "#,
            )
            .bind(seat_type_id)
            .bind(input.category.as_str())
            .bind(input.amount)
            .bind(public_id)
            .fetch_one(&mut *tx)
            .await;

            let row = match inserted {
                Ok(row) => row,
                Err(sqlx::Error::Database(db_err)) if db_err.code().as_deref() == Some("23505") => {
                    return Err(ApiError::conflict(
                        "PRICE_RULE_DUPLICATE",
                        "A price rule already exists for this seatType and category",
                    ));
                }
                Err(_) => {
                    return Err(ApiError::service_unavailable("Failed to create price rule"));
                }
            };

            let dto = PriceRuleDto {
                id: row
                    .try_get::<Uuid, _>("public_id")
                    .map_err(|_| ApiError::internal("Failed to read public_id"))?
                    .to_string(),
                version: row
                    .try_get("version")
                    .map_err(|_| ApiError::internal("Failed to read version"))?,
                seat_type: input.seat_type,
                category: input.category,
                amount: row
                    .try_get("price")
                    .map_err(|_| ApiError::internal("Failed to read price"))?,
                currency: "VND".to_owned(),
            };

            store_idempotency_record(
                &mut tx,
                &scope,
                "createPriceRule",
                idempotency_key,
                request_hash,
                201,
                &dto,
                "PRICE_RULE",
                now,
            )
            .await?;

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit price rule"))?;

            Ok(WriteOutcome::Committed(dto))
        })
    }

    fn update_price_rule<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        price_rule_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PriceRuleUpdate,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let Ok(uuid) = Uuid::parse_str(price_rule_id) else {
                return Err(ApiError::not_found("Price rule not found"));
            };

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if let Some(replayed) = check_idempotency_replay::<PriceRuleDto>(
                &mut tx,
                &scope,
                "updatePriceRule",
                idempotency_key,
                request_hash,
                now,
            )
            .await?
            {
                tx.commit().await.map_err(|_| {
                    ApiError::service_unavailable("Failed to finalize idempotent replay")
                })?;
                return Ok(WriteOutcome::Replayed(replayed));
            }

            let row = sqlx::query(
                r#"
                SELECT pr.id, pr.public_id, pr.version, st.name AS seat_type, pr.category, pr.price
                FROM price_rules pr
                JOIN seat_types st ON st.id = pr.seat_type_id
                WHERE pr.public_id = $1
                FOR UPDATE OF pr
                "#,
            )
            .bind(uuid)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to lock price rule"))?;

            let Some(row) = row else {
                return Err(ApiError::not_found("Price rule not found"));
            };

            let current_version: i32 = row
                .try_get("version")
                .map_err(|_| ApiError::internal("Failed to read version"))?;
            if current_version != input.expected_version {
                return Err(ApiError::version_conflict(current_version));
            }

            let rule_id: i64 = row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read price rule id"))?;
            let new_version = current_version + 1;

            sqlx::query(
                r#"
                UPDATE price_rules
                SET price = $2, version = $3
                WHERE id = $1
                "#,
            )
            .bind(rule_id)
            .bind(input.amount)
            .bind(new_version)
            .execute(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to update price rule"))?;

            let mut dto = map_price_rule_row(&row)?;
            dto.version = new_version;
            dto.amount = input.amount;

            store_idempotency_record(
                &mut tx,
                &scope,
                "updatePriceRule",
                idempotency_key,
                request_hash,
                200,
                &dto,
                "PRICE_RULE",
                now,
            )
            .await?;

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit price rule update"))?;

            Ok(WriteOutcome::Committed(dto))
        })
    }
}

fn map_price_rule_row(row: &sqlx::postgres::PgRow) -> Result<PriceRuleDto, ApiError> {
    let public_id: Uuid = row
        .try_get("public_id")
        .map_err(|_| ApiError::internal("Failed to read public_id"))?;
    let seat_type_str: String = row
        .try_get("seat_type")
        .map_err(|_| ApiError::internal("Failed to read seat_type"))?;
    let category_str: String = row
        .try_get("category")
        .map_err(|_| ApiError::internal("Failed to read category"))?;

    let seat_type = SeatType::parse_db(&seat_type_str)
        .ok_or_else(|| ApiError::internal("Stored seat_type is invalid"))?;
    let category = PricingCategory::parse_db(&category_str)
        .ok_or_else(|| ApiError::internal("Stored category is invalid"))?;

    Ok(PriceRuleDto {
        id: public_id.to_string(),
        version: row
            .try_get("version")
            .map_err(|_| ApiError::internal("Failed to read version"))?,
        seat_type,
        category,
        amount: row
            .try_get("price")
            .map_err(|_| ApiError::internal("Failed to read price"))?,
        currency: "VND".to_owned(),
    })
}

pub(crate) async fn check_idempotency_replay<T: serde::de::DeserializeOwned>(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: &str,
    operation_id: &str,
    idempotency_key: &str,
    request_hash: &str,
    now: DateTime<Utc>,
) -> Result<Option<T>, ApiError> {
    let existing = sqlx::query(
        r#"
        SELECT request_hash, status, response_body
        FROM idempotency_keys
        WHERE scope = $1
          AND operation_id = $2
          AND idempotency_key = $3
          AND expires_at > $4
        FOR UPDATE
        "#,
    )
    .bind(scope)
    .bind(operation_id)
    .bind(idempotency_key)
    .bind(now)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|_| ApiError::service_unavailable("Failed to check idempotency key"))?;

    let Some(row) = existing else {
        return Ok(None);
    };

    let stored_hash: String = row
        .try_get("request_hash")
        .map_err(|_| ApiError::internal("Failed to read idempotency hash"))?;
    if stored_hash != request_hash {
        return Err(ApiError::conflict(
            "IDEMPOTENCY_KEY_REUSED",
            "Idempotency-Key was already used with a different request payload",
        ));
    }

    let status: String = row
        .try_get("status")
        .map_err(|_| ApiError::internal("Failed to read idempotency status"))?;
    if status == "IN_PROGRESS" {
        return Err(ApiError::conflict(
            "IDEMPOTENCY_IN_PROGRESS",
            "A request with this Idempotency-Key is currently in progress",
        )
        .with_retry_after(3));
    }

    if let Ok(Some(body)) = row.try_get::<Option<serde_json::Value>, _>("response_body")
        && let Ok(parsed) = serde_json::from_value::<T>(body)
    {
        return Ok(Some(parsed));
    }

    Ok(None)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn store_idempotency_record<T: serde::Serialize>(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: &str,
    operation_id: &str,
    idempotency_key: &str,
    request_hash: &str,
    response_status: i32,
    body: &T,
    resource_type: &str,
    now: DateTime<Utc>,
) -> Result<(), ApiError> {
    let json = serde_json::to_value(body)
        .map_err(|_| ApiError::internal("Failed to serialize idempotency body"))?;

    sqlx::query(
        r#"
        INSERT INTO idempotency_keys (
            scope, operation_id, idempotency_key, request_hash, status,
            response_status, response_body, resource_type, created_at, expires_at
        )
        VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6, $7, $8, $8 + interval '24 hours')
        ON CONFLICT (scope, operation_id, idempotency_key) DO NOTHING
        "#,
    )
    .bind(scope)
    .bind(operation_id)
    .bind(idempotency_key)
    .bind(request_hash)
    .bind(response_status)
    .bind(json)
    .bind(resource_type)
    .bind(now)
    .execute(&mut **tx)
    .await
    .map_err(|_| ApiError::service_unavailable("Failed to persist idempotency record"))?;

    Ok(())
}

/// In-memory store for deterministic UC10 HTTP tests (`SC-U10-B02`, `SC-U10-A01`, `SC-U10-A02`).
#[derive(Debug, Default)]
struct InMemoryPriceRuleState {
    next_id: i64,
    rules: Vec<(i64, PriceRuleDto)>,
    idempotency: HashMap<(String, String, String), (String, PriceRuleDto)>,
}

#[derive(Debug, Default, Clone)]
pub struct InMemoryPriceRuleStore {
    inner: Arc<Mutex<InMemoryPriceRuleState>>,
}

impl InMemoryPriceRuleStore {
    pub fn new(initial: Vec<PriceRuleDto>) -> Self {
        let mut rules = Vec::with_capacity(initial.len());
        let mut next_id = 1i64;
        for rule in initial {
            rules.push((next_id, rule));
            next_id += 1;
        }
        Self {
            inner: Arc::new(Mutex::new(InMemoryPriceRuleState {
                next_id,
                rules,
                idempotency: HashMap::new(),
            })),
        }
    }
}

impl PriceRuleStore for InMemoryPriceRuleStore {
    fn list_price_rules<'a>(
        &'a self,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let mut ordered: Vec<(i64, PriceRuleDto)> = guard
                .rules
                .iter()
                .filter(|(id, _)| cursor.is_none_or(|c| *id < c.id))
                .cloned()
                .collect();
            ordered.sort_by_key(|a| std::cmp::Reverse(a.0));

            let has_more = ordered.len() > limit as usize;
            let take = ordered.len().min(limit as usize);
            let page_rows = &ordered[..take];
            let items: Vec<PriceRuleDto> = page_rows.iter().map(|(_, r)| r.clone()).collect();

            let next_cursor = if has_more {
                page_rows.last().map(|(id, _)| {
                    CursorToken::new(scope_parts, DateTime::<Utc>::UNIX_EPOCH, *id).encode()
                })
            } else {
                None
            }
            .transpose()?;

            Ok(Page::new(items, next_cursor))
        })
    }

    fn get_price_rule<'a>(
        &'a self,
        price_rule_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;
            Ok(guard
                .rules
                .iter()
                .find(|(_, r)| r.id == price_rule_id)
                .map(|(_, r)| r.clone()))
        })
    }

    fn create_price_rule<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PriceRuleInput,
        _now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let key = (
                actor.public_id.to_string(),
                "createPriceRule".to_owned(),
                idempotency_key.to_owned(),
            );
            if let Some((stored_hash, stored_dto)) = guard.idempotency.get(&key) {
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(WriteOutcome::Replayed(stored_dto.clone()));
            }

            if guard
                .rules
                .iter()
                .any(|(_, r)| r.seat_type == input.seat_type && r.category == input.category)
            {
                return Err(ApiError::conflict(
                    "PRICE_RULE_DUPLICATE",
                    "A price rule already exists for this seatType and category",
                ));
            }

            let id = guard.next_id;
            guard.next_id += 1;
            let dto = PriceRuleDto {
                id: format!("pr_{}", Uuid::new_v4().simple()),
                version: 1,
                seat_type: input.seat_type,
                category: input.category,
                amount: input.amount,
                currency: "VND".to_owned(),
            };
            guard.rules.push((id, dto.clone()));
            guard
                .idempotency
                .insert(key, (request_hash.to_owned(), dto.clone()));

            Ok(WriteOutcome::Committed(dto))
        })
    }

    fn update_price_rule<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        price_rule_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PriceRuleUpdate,
        _now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PriceRuleDto>, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let key = (
                actor.public_id.to_string(),
                "updatePriceRule".to_owned(),
                idempotency_key.to_owned(),
            );
            if let Some((stored_hash, stored_dto)) = guard.idempotency.get(&key) {
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(WriteOutcome::Replayed(stored_dto.clone()));
            }

            let Some((_, rule)) = guard.rules.iter_mut().find(|(_, r)| r.id == price_rule_id)
            else {
                return Err(ApiError::not_found("Price rule not found"));
            };

            if rule.version != input.expected_version {
                return Err(ApiError::version_conflict(rule.version));
            }

            rule.amount = input.amount;
            rule.version += 1;
            let updated = rule.clone();

            guard
                .idempotency
                .insert(key, (request_hash.to_owned(), updated.clone()));

            Ok(WriteOutcome::Committed(updated))
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/admin/price-rules",
            get(list_admin_price_rules).post(create_price_rule),
        )
        .route(
            "/admin/price-rules/{priceRuleId}",
            get(get_admin_price_rule).patch(update_price_rule),
        )
}

async fn list_admin_price_rules(
    AdminActor(_actor): AdminActor,
    State(state): State<AppState>,
    ValidatedQuery(query): ValidatedQuery<PriceRuleListQuery>,
) -> Result<Json<Page<PriceRuleDto>>, ApiError> {
    let limit = parse_page_limit(query.limit)?;
    let scope_parts = ["listAdminPriceRules"];
    let cursor = match &query.cursor {
        Some(raw) => Some(CursorToken::decode_for_scope(raw, &scope_parts)?),
        None => None,
    };

    let page = state
        .pricing
        .list_price_rules(limit, cursor.as_ref(), &scope_parts)
        .await?;
    Ok(Json(page))
}

async fn get_admin_price_rule(
    AdminActor(_actor): AdminActor,
    State(state): State<AppState>,
    Path(price_rule_id): Path<String>,
) -> Result<Json<PriceRuleDto>, ApiError> {
    if !is_valid_opaque_id(&price_rule_id) {
        return Err(ApiError::not_found("Price rule not found"));
    }

    let Some(rule) = state.pricing.get_price_rule(&price_rule_id).await? else {
        return Err(ApiError::not_found("Price rule not found"));
    };

    Ok(Json(rule))
}

async fn create_price_rule(
    AdminActor(actor): AdminActor,
    State(state): State<AppState>,
    headers: HeaderMap,
    StrictJson(input): StrictJson<PriceRuleInput>,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    validate_price_rule_input(&input)?;
    let hash = compute_create_fingerprint(&input);
    let now = state.clock.now();

    match state
        .pricing
        .create_price_rule(&actor, idempotency_key, &hash, &input, now)
        .await?
    {
        WriteOutcome::Committed(dto) => Ok((StatusCode::CREATED, Json(dto)).into_response()),
        WriteOutcome::Replayed(dto) => {
            let mut resp = (StatusCode::CREATED, Json(dto)).into_response();
            resp.headers_mut()
                .insert("idempotency-replayed", HeaderValue::from_static("true"));
            Ok(resp)
        }
    }
}

async fn update_price_rule(
    AdminActor(actor): AdminActor,
    State(state): State<AppState>,
    Path(price_rule_id): Path<String>,
    headers: HeaderMap,
    StrictJson(input): StrictJson<PriceRuleUpdate>,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    if !is_valid_opaque_id(&price_rule_id) {
        return Err(ApiError::not_found("Price rule not found"));
    }
    validate_price_rule_update(&input)?;
    let hash = compute_update_fingerprint(&price_rule_id, &input);
    let now = state.clock.now();

    match state
        .pricing
        .update_price_rule(&actor, &price_rule_id, idempotency_key, &hash, &input, now)
        .await?
    {
        WriteOutcome::Committed(dto) => Ok((StatusCode::OK, Json(dto)).into_response()),
        WriteOutcome::Replayed(dto) => {
            let mut resp = (StatusCode::OK, Json(dto)).into_response();
            resp.headers_mut()
                .insert("idempotency-replayed", HeaderValue::from_static("true"));
            Ok(resp)
        }
    }
}

fn compute_create_fingerprint(input: &PriceRuleInput) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"POST:/api/v1/admin/price-rules:");
    hasher.update(input.seat_type.as_str().as_bytes());
    hasher.update([0u8]);
    hasher.update(input.category.as_str().as_bytes());
    hasher.update([0u8]);
    hasher.update(input.amount.to_be_bytes());
    hasher.update([0u8]);
    hasher.update(input.currency.as_bytes());
    hex::encode(hasher.finalize())
}

fn compute_update_fingerprint(price_rule_id: &str, input: &PriceRuleUpdate) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"PATCH:/api/v1/admin/price-rules:");
    hasher.update(price_rule_id.as_bytes());
    hasher.update([0u8]);
    hasher.update(input.expected_version.to_be_bytes());
    hasher.update([0u8]);
    hasher.update(input.amount.to_be_bytes());
    hex::encode(hasher.finalize())
}
