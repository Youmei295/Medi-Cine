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
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::{
        pricing::SeatType,
        promotions::{
            DiscountType, PromotionConditions, PromotionDto, PromotionInput, PromotionUpdate,
            apply_promotion_patch, validate_promotion_state,
        },
    },
    http::{
        auth::{AdminActor, AuthenticatedActor, BoxFuture},
        extract::{StrictJson, ValidatedQuery, extract_idempotency_key},
        pagination::{CursorToken, Page, parse_page_limit},
        request_id::is_valid_opaque_id,
        v1::pricing::{
            WriteOutcome, check_idempotency_replay, record_audit_log, store_idempotency_record,
            unwrap_strict_json,
        },
        v1_error::{ApiError, ErrorDetail},
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PromotionListQuery {
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

/// Persistence abstraction for UC15 promotions & discount codes.
pub trait PromotionStore: Send + Sync {
    fn list_promotions<'a>(
        &'a self,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<PromotionDto>, ApiError>>;

    fn get_promotion<'a>(
        &'a self,
        promotion_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PromotionDto>, ApiError>>;

    fn create_promotion<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PromotionInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PromotionDto>, ApiError>>;

    fn update_promotion<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        promotion_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        patch: &'a PromotionUpdate,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PromotionDto>, ApiError>>;
}

/// PostgreSQL implementation of UC15 backed by `promotions`, its 3 condition join tables,
/// `audit_logs`, and `idempotency_keys`.
#[derive(Clone)]
pub struct PgPromotionStore {
    pool: PgPool,
}

impl PgPromotionStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

type ConditionLists = (Vec<String>, Vec<String>, Vec<SeatType>);

impl PromotionStore for PgPromotionStore {
    fn list_promotions<'a>(
        &'a self,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let fetch_limit = i64::from(limit) + 1;
            let cursor_id = cursor.map(|c| c.id);

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let rows = sqlx::query(
                r#"
                SELECT
                    id, public_id, version, code, name, start_at, end_at, active,
                    min_order, discount_type, discount_value, max_discount
                FROM promotions
                WHERE ($1::bigint IS NULL OR id < $1)
                ORDER BY id DESC
                LIMIT $2
                "#,
            )
            .bind(cursor_id)
            .bind(fetch_limit)
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let has_more = rows.len() > limit as usize;
            let take = rows.len().min(limit as usize);
            let page_rows = &rows[..take];

            let mut promo_ids = Vec::with_capacity(take);
            for row in page_rows {
                let id: i64 = row
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read promotion id"))?;
                promo_ids.push(id);
            }

            let mut conditions_map = load_pg_conditions_batch(&mut tx, &promo_ids).await?;
            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let mut items = Vec::with_capacity(take);
            for (row, id) in page_rows.iter().zip(promo_ids.iter().copied()) {
                let conditions = conditions_map.remove(&id).unwrap_or_default();
                items.push(map_promotion_row(row, conditions)?);
            }

            let next_cursor = if has_more {
                if let Some(&id) = promo_ids.last() {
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

    fn get_promotion<'a>(
        &'a self,
        promotion_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let Ok(uuid) = Uuid::parse_str(promotion_id) else {
                return Ok(None);
            };

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let row = sqlx::query(
                r#"
                SELECT
                    id, public_id, version, code, name, start_at, end_at, active,
                    min_order, discount_type, discount_value, max_discount
                FROM promotions
                WHERE public_id = $1
                "#,
            )
            .bind(uuid)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let Some(row) = row else {
                return Ok(None);
            };

            let id: i64 = row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read promotion id"))?;
            let conditions = load_pg_conditions_batch(&mut tx, &[id])
                .await?
                .remove(&id)
                .unwrap_or_default();
            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            Ok(Some(map_promotion_row(&row, conditions)?))
        })
    }

    fn create_promotion<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PromotionInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if let Some(replayed) = check_idempotency_replay::<PromotionDto>(
                &mut tx,
                &scope,
                "createPromotion",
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

            let resolved = resolve_pg_condition_refs(&mut tx, &input.conditions).await?;

            let public_id = Uuid::new_v4();
            let inserted = sqlx::query(
                r#"
                INSERT INTO promotions (
                    public_id, version, code, name, discount_type, discount_value,
                    max_discount, min_order, start_at, end_at, active
                )
                VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                RETURNING id
                "#,
            )
            .bind(public_id)
            .bind(&input.code)
            .bind(input.name.trim())
            .bind(input.discount_type.as_str())
            .bind(input.value)
            .bind(input.max_discount)
            .bind(input.conditions.minimum_subtotal)
            .bind(input.starts_at)
            .bind(input.ends_at)
            .bind(input.active)
            .fetch_one(&mut *tx)
            .await;

            let promo_id: i64 = match inserted {
                Ok(row) => row
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read promotion id"))?,
                Err(sqlx::Error::Database(db_err))
                    if db_err.code().as_deref() == Some("23505")
                        && db_err.constraint() == Some("uq_promotions_code") =>
                {
                    return Err(ApiError::conflict(
                        "PROMOTION_CODE_DUPLICATE",
                        "A promotion with this code already exists",
                    ));
                }
                Err(_) => {
                    return Err(ApiError::service_unavailable("Failed to create promotion"));
                }
            };

            replace_pg_conditions(&mut tx, promo_id, &resolved).await?;

            let dto = PromotionDto {
                id: public_id.to_string(),
                version: 1,
                code: input.code.clone(),
                name: input.name.trim().to_owned(),
                starts_at: input.starts_at,
                ends_at: input.ends_at,
                active: input.active,
                conditions: input.conditions.clone(),
                discount_type: input.discount_type,
                value: input.value,
                max_discount: input.max_discount,
            };

            record_audit_log(
                &mut tx,
                actor.user_id,
                "PROMOTION",
                promo_id,
                "createPromotion",
                None,
                &dto,
                now,
            )
            .await?;

            store_idempotency_record(
                &mut tx,
                &scope,
                "createPromotion",
                idempotency_key,
                request_hash,
                201,
                &dto,
                "PROMOTION",
                promo_id,
                now,
            )
            .await?;

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit promotion"))?;

            Ok(WriteOutcome::Committed(dto))
        })
    }

    fn update_promotion<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        promotion_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        patch: &'a PromotionUpdate,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let Ok(uuid) = Uuid::parse_str(promotion_id) else {
                return Err(ApiError::not_found("Promotion not found"));
            };

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if let Some(replayed) = check_idempotency_replay::<PromotionDto>(
                &mut tx,
                &scope,
                "updatePromotion",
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
                SELECT
                    id, public_id, version, code, name, start_at, end_at, active,
                    min_order, discount_type, discount_value, max_discount
                FROM promotions
                WHERE public_id = $1
                FOR UPDATE
                "#,
            )
            .bind(uuid)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to lock promotion"))?;

            let Some(row) = row else {
                return Err(ApiError::not_found("Promotion not found"));
            };

            let promo_id: i64 = row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read promotion id"))?;
            let current_version: i32 = row
                .try_get("version")
                .map_err(|_| ApiError::internal("Failed to read version"))?;

            if current_version != patch.expected_version {
                return Err(ApiError::version_conflict(current_version));
            }

            let existing_conditions = load_pg_conditions_batch(&mut tx, &[promo_id])
                .await?
                .remove(&promo_id)
                .unwrap_or_default();
            let existing = map_promotion_row(&row, existing_conditions)?;
            let merged = apply_promotion_patch(&existing, patch)?;
            let resolved = resolve_pg_condition_refs(&mut tx, &merged.conditions).await?;

            let new_version = current_version + 1;
            let updated = sqlx::query(
                r#"
                UPDATE promotions
                SET version = $2,
                    code = $3,
                    name = $4,
                    discount_type = $5,
                    discount_value = $6,
                    max_discount = $7,
                    min_order = $8,
                    start_at = $9,
                    end_at = $10,
                    active = $11
                WHERE id = $1
                "#,
            )
            .bind(promo_id)
            .bind(new_version)
            .bind(&merged.code)
            .bind(merged.name.trim())
            .bind(merged.discount_type.as_str())
            .bind(merged.value)
            .bind(merged.max_discount)
            .bind(merged.conditions.minimum_subtotal)
            .bind(merged.starts_at)
            .bind(merged.ends_at)
            .bind(merged.active)
            .execute(&mut *tx)
            .await;

            match updated {
                Ok(_) => {}
                Err(sqlx::Error::Database(db_err))
                    if db_err.code().as_deref() == Some("23505")
                        && db_err.constraint() == Some("uq_promotions_code") =>
                {
                    return Err(ApiError::conflict(
                        "PROMOTION_CODE_DUPLICATE",
                        "A promotion with this code already exists",
                    ));
                }
                Err(_) => {
                    return Err(ApiError::service_unavailable("Failed to update promotion"));
                }
            }

            replace_pg_conditions(&mut tx, promo_id, &resolved).await?;

            let dto = PromotionDto {
                id: existing.id.clone(),
                version: new_version,
                code: merged.code,
                name: merged.name.trim().to_owned(),
                starts_at: merged.starts_at,
                ends_at: merged.ends_at,
                active: merged.active,
                conditions: merged.conditions,
                discount_type: merged.discount_type,
                value: merged.value,
                max_discount: merged.max_discount,
            };

            record_audit_log(
                &mut tx,
                actor.user_id,
                "PROMOTION",
                promo_id,
                "updatePromotion",
                Some(&existing),
                &dto,
                now,
            )
            .await?;

            store_idempotency_record(
                &mut tx,
                &scope,
                "updatePromotion",
                idempotency_key,
                request_hash,
                200,
                &dto,
                "PROMOTION",
                promo_id,
                now,
            )
            .await?;

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit promotion update"))?;

            Ok(WriteOutcome::Committed(dto))
        })
    }
}

struct ResolvedConditionIds {
    movie_ids: Vec<i64>,
    showtime_ids: Vec<i64>,
    seat_type_ids: Vec<i64>,
}

async fn resolve_pg_condition_refs(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    cond: &PromotionConditions,
) -> Result<ResolvedConditionIds, ApiError> {
    let movie_ids = if cond.movie_ids.is_empty() {
        Vec::new()
    } else {
        let mut uuids = Vec::with_capacity(cond.movie_ids.len());
        for raw in &cond.movie_ids {
            let Ok(u) = Uuid::parse_str(raw) else {
                return Err(ApiError::unprocessable(
                    "INVALID_REFERENCE",
                    "Referenced movie does not exist",
                    vec![ErrorDetail::new("conditions.movieIds", "unknown movieId")],
                ));
            };
            uuids.push(u);
        }
        let found: Vec<i64> =
            sqlx::query_scalar("SELECT id FROM movies WHERE public_id = ANY($1) ORDER BY id ASC")
                .bind(&uuids)
                .fetch_all(&mut **tx)
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to verify movie references"))?;
        if found.len() != uuids.len() {
            return Err(ApiError::unprocessable(
                "INVALID_REFERENCE",
                "Referenced movie does not exist",
                vec![ErrorDetail::new("conditions.movieIds", "unknown movieId")],
            ));
        }
        found
    };

    let showtime_ids = if cond.showtime_ids.is_empty() {
        Vec::new()
    } else {
        let mut uuids = Vec::with_capacity(cond.showtime_ids.len());
        for raw in &cond.showtime_ids {
            let Ok(u) = Uuid::parse_str(raw) else {
                return Err(ApiError::unprocessable(
                    "INVALID_REFERENCE",
                    "Referenced showtime does not exist",
                    vec![ErrorDetail::new(
                        "conditions.showtimeIds",
                        "unknown showtimeId",
                    )],
                ));
            };
            uuids.push(u);
        }
        let found: Vec<i64> = sqlx::query_scalar(
            "SELECT id FROM showtimes WHERE public_id = ANY($1) ORDER BY id ASC",
        )
        .bind(&uuids)
        .fetch_all(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to verify showtime references"))?;
        if found.len() != uuids.len() {
            return Err(ApiError::unprocessable(
                "INVALID_REFERENCE",
                "Referenced showtime does not exist",
                vec![ErrorDetail::new(
                    "conditions.showtimeIds",
                    "unknown showtimeId",
                )],
            ));
        }
        found
    };

    let seat_type_ids = if cond.seat_types.is_empty() {
        Vec::new()
    } else {
        let names: Vec<&str> = cond.seat_types.iter().map(|st| st.as_str()).collect();
        let found: Vec<i64> =
            sqlx::query_scalar("SELECT id FROM seat_types WHERE name = ANY($1) ORDER BY id ASC")
                .bind(&names)
                .fetch_all(&mut **tx)
                .await
                .map_err(|_| {
                    ApiError::service_unavailable("Failed to verify seatType references")
                })?;
        if found.len() != names.len() {
            return Err(ApiError::unprocessable(
                "INVALID_REFERENCE",
                "Referenced seatType does not exist",
                vec![ErrorDetail::new("conditions.seatTypes", "unknown seatType")],
            ));
        }
        found
    };

    Ok(ResolvedConditionIds {
        movie_ids,
        showtime_ids,
        seat_type_ids,
    })
}

async fn replace_pg_conditions(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    promo_id: i64,
    resolved: &ResolvedConditionIds,
) -> Result<(), ApiError> {
    sqlx::query("DELETE FROM promotion_movies WHERE promotion_id = $1")
        .bind(promo_id)
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to clear promotion movies"))?;
    if !resolved.movie_ids.is_empty() {
        sqlx::query(
            "INSERT INTO promotion_movies (promotion_id, movie_id) SELECT $1, unnest($2::bigint[])",
        )
        .bind(promo_id)
        .bind(&resolved.movie_ids)
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to save promotion movies"))?;
    }

    sqlx::query("DELETE FROM promotion_showtimes WHERE promotion_id = $1")
        .bind(promo_id)
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to clear promotion showtimes"))?;
    if !resolved.showtime_ids.is_empty() {
        sqlx::query(
            "INSERT INTO promotion_showtimes (promotion_id, showtime_id) SELECT $1, unnest($2::bigint[])",
        )
        .bind(promo_id)
        .bind(&resolved.showtime_ids)
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to save promotion showtimes"))?;
    }

    sqlx::query("DELETE FROM promotion_seat_types WHERE promotion_id = $1")
        .bind(promo_id)
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to clear promotion seat types"))?;
    if !resolved.seat_type_ids.is_empty() {
        sqlx::query(
            "INSERT INTO promotion_seat_types (promotion_id, seat_type_id) SELECT $1, unnest($2::bigint[])",
        )
        .bind(promo_id)
        .bind(&resolved.seat_type_ids)
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Failed to save promotion seat types"))?;
    }

    Ok(())
}

async fn load_pg_conditions_batch(
    conn: &mut PgConnection,
    promo_ids: &[i64],
) -> Result<HashMap<i64, ConditionLists>, ApiError> {
    let mut map: HashMap<i64, ConditionLists> = HashMap::with_capacity(promo_ids.len());
    if promo_ids.is_empty() {
        return Ok(map);
    }

    let movie_rows: Vec<(i64, Uuid)> = sqlx::query_as(
        r#"
        SELECT pm.promotion_id, m.public_id
        FROM promotion_movies pm
        JOIN movies m ON m.id = pm.movie_id
        WHERE pm.promotion_id = ANY($1)
        ORDER BY pm.promotion_id ASC, m.id ASC
        "#,
    )
    .bind(promo_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

    for (promo_id, public_id) in movie_rows {
        map.entry(promo_id)
            .or_default()
            .0
            .push(public_id.to_string());
    }

    let showtime_rows: Vec<(i64, Uuid)> = sqlx::query_as(
        r#"
        SELECT ps.promotion_id, sh.public_id
        FROM promotion_showtimes ps
        JOIN showtimes sh ON sh.id = ps.showtime_id
        WHERE ps.promotion_id = ANY($1)
        ORDER BY ps.promotion_id ASC, sh.id ASC
        "#,
    )
    .bind(promo_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

    for (promo_id, public_id) in showtime_rows {
        map.entry(promo_id)
            .or_default()
            .1
            .push(public_id.to_string());
    }

    let seat_type_rows: Vec<(i64, String)> = sqlx::query_as(
        r#"
        SELECT pst.promotion_id, st.name
        FROM promotion_seat_types pst
        JOIN seat_types st ON st.id = pst.seat_type_id
        WHERE pst.promotion_id = ANY($1)
        ORDER BY pst.promotion_id ASC, st.id ASC
        "#,
    )
    .bind(promo_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

    for (promo_id, seat_type_name) in seat_type_rows {
        let seat_type = SeatType::parse_db(&seat_type_name)
            .ok_or_else(|| ApiError::internal("Stored promotion seat_type is invalid"))?;
        map.entry(promo_id).or_default().2.push(seat_type);
    }

    Ok(map)
}

fn map_promotion_row(
    row: &sqlx::postgres::PgRow,
    (movie_ids, showtime_ids, seat_types): ConditionLists,
) -> Result<PromotionDto, ApiError> {
    let public_id: Uuid = row
        .try_get("public_id")
        .map_err(|_| ApiError::internal("Failed to read promotion public_id"))?;
    let dtype_str: String = row
        .try_get("discount_type")
        .map_err(|_| ApiError::internal("Failed to read discount_type"))?;
    let discount_type = DiscountType::parse_db(&dtype_str)
        .ok_or_else(|| ApiError::internal("Stored discount_type is invalid"))?;

    Ok(PromotionDto {
        id: public_id.to_string(),
        version: row
            .try_get("version")
            .map_err(|_| ApiError::internal("Failed to read version"))?,
        code: row
            .try_get("code")
            .map_err(|_| ApiError::internal("Failed to read code"))?,
        name: row
            .try_get("name")
            .map_err(|_| ApiError::internal("Failed to read name"))?,
        starts_at: row
            .try_get("start_at")
            .map_err(|_| ApiError::internal("Failed to read start_at"))?,
        ends_at: row
            .try_get("end_at")
            .map_err(|_| ApiError::internal("Failed to read end_at"))?,
        active: row
            .try_get("active")
            .map_err(|_| ApiError::internal("Failed to read active"))?,
        conditions: PromotionConditions {
            minimum_subtotal: row
                .try_get("min_order")
                .map_err(|_| ApiError::internal("Failed to read min_order"))?,
            movie_ids,
            showtime_ids,
            seat_types,
        },
        discount_type,
        value: row
            .try_get("discount_value")
            .map_err(|_| ApiError::internal("Failed to read discount_value"))?,
        max_discount: row
            .try_get("max_discount")
            .map_err(|_| ApiError::internal("Failed to read max_discount"))?,
    })
}

/// In-memory store for deterministic UC15 HTTP tests (`SC-U15-B02`, `SC-U15-A01`, `SC-U15-A02`).
type InMemoryIdempotencyKey = (String, String, String);

#[derive(Debug, Clone)]
struct InMemoryIdempotencyEntry<T> {
    request_hash: String,
    dto: T,
    expires_at: DateTime<Utc>,
}

#[derive(Debug, Default)]
struct InMemoryPromotionState {
    next_id: i64,
    promotions: Vec<(i64, PromotionDto)>,
    idempotency: HashMap<InMemoryIdempotencyKey, InMemoryIdempotencyEntry<PromotionDto>>,
}

#[derive(Debug, Default, Clone)]
pub struct InMemoryPromotionStore {
    inner: Arc<Mutex<InMemoryPromotionState>>,
}

impl InMemoryPromotionStore {
    pub fn new(initial: Vec<PromotionDto>) -> Self {
        let mut promotions = Vec::with_capacity(initial.len());
        let mut next_id = 1i64;
        for promo in initial {
            promotions.push((next_id, promo));
            next_id += 1;
        }
        Self {
            inner: Arc::new(Mutex::new(InMemoryPromotionState {
                next_id,
                promotions,
                idempotency: HashMap::new(),
            })),
        }
    }
}

impl PromotionStore for InMemoryPromotionStore {
    fn list_promotions<'a>(
        &'a self,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let mut ordered: Vec<(i64, PromotionDto)> = guard
                .promotions
                .iter()
                .filter(|(id, _)| cursor.is_none_or(|c| *id < c.id))
                .cloned()
                .collect();
            ordered.sort_by_key(|a| std::cmp::Reverse(a.0));

            let has_more = ordered.len() > limit as usize;
            let take = ordered.len().min(limit as usize);
            let page_rows = &ordered[..take];
            let items = page_rows.iter().map(|(_, p)| p.clone()).collect();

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

    fn get_promotion<'a>(
        &'a self,
        promotion_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;
            Ok(guard
                .promotions
                .iter()
                .find(|(_, p)| p.id == promotion_id)
                .map(|(_, p)| p.clone()))
        })
    }

    fn create_promotion<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a PromotionInput,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let key = (
                actor.public_id.to_string(),
                "createPromotion".to_owned(),
                idempotency_key.to_owned(),
            );
            if let Some(entry) = guard.idempotency.get(&key)
                && entry.expires_at > now
            {
                if entry.request_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(WriteOutcome::Replayed(entry.dto.clone()));
            }

            if guard.promotions.iter().any(|(_, p)| p.code == input.code) {
                return Err(ApiError::conflict(
                    "PROMOTION_CODE_DUPLICATE",
                    "A promotion with this code already exists",
                ));
            }

            let id = guard.next_id;
            guard.next_id += 1;
            let dto = PromotionDto {
                id: format!("prm_{}", Uuid::new_v4().simple()),
                version: 1,
                code: input.code.clone(),
                name: input.name.trim().to_owned(),
                starts_at: input.starts_at,
                ends_at: input.ends_at,
                active: input.active,
                conditions: input.conditions.clone(),
                discount_type: input.discount_type,
                value: input.value,
                max_discount: input.max_discount,
            };
            guard.promotions.push((id, dto.clone()));
            guard.idempotency.insert(
                key,
                InMemoryIdempotencyEntry {
                    request_hash: request_hash.to_owned(),
                    dto: dto.clone(),
                    expires_at: now + Duration::hours(24),
                },
            );

            Ok(WriteOutcome::Committed(dto))
        })
    }

    fn update_promotion<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        promotion_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        patch: &'a PromotionUpdate,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<PromotionDto>, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let key = (
                actor.public_id.to_string(),
                "updatePromotion".to_owned(),
                idempotency_key.to_owned(),
            );
            if let Some(entry) = guard.idempotency.get(&key)
                && entry.expires_at > now
            {
                if entry.request_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(WriteOutcome::Replayed(entry.dto.clone()));
            }

            let Some(pos) = guard
                .promotions
                .iter()
                .position(|(_, p)| p.id == promotion_id)
            else {
                return Err(ApiError::not_found("Promotion not found"));
            };

            let existing = guard.promotions[pos].1.clone();
            if existing.version != patch.expected_version {
                return Err(ApiError::version_conflict(existing.version));
            }

            let merged = apply_promotion_patch(&existing, patch)?;

            if guard
                .promotions
                .iter()
                .enumerate()
                .any(|(idx, (_, p))| idx != pos && p.code == merged.code)
            {
                return Err(ApiError::conflict(
                    "PROMOTION_CODE_DUPLICATE",
                    "A promotion with this code already exists",
                ));
            }

            let updated = PromotionDto {
                id: existing.id,
                version: existing.version + 1,
                code: merged.code,
                name: merged.name.trim().to_owned(),
                starts_at: merged.starts_at,
                ends_at: merged.ends_at,
                active: merged.active,
                conditions: merged.conditions,
                discount_type: merged.discount_type,
                value: merged.value,
                max_discount: merged.max_discount,
            };

            guard.promotions[pos].1 = updated.clone();
            guard.idempotency.insert(
                key,
                InMemoryIdempotencyEntry {
                    request_hash: request_hash.to_owned(),
                    dto: updated.clone(),
                    expires_at: now + Duration::hours(24),
                },
            );

            Ok(WriteOutcome::Committed(updated))
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/admin/promotions",
            get(list_admin_promotions).post(create_promotion),
        )
        .route(
            "/admin/promotions/{promotionId}",
            get(get_admin_promotion).patch(update_promotion),
        )
}

async fn list_admin_promotions(
    AdminActor(_actor): AdminActor,
    State(state): State<AppState>,
    ValidatedQuery(query): ValidatedQuery<PromotionListQuery>,
) -> Result<Json<Page<PromotionDto>>, ApiError> {
    let limit = parse_page_limit(query.limit)?;
    let scope_parts = ["listAdminPromotions"];
    let cursor = match &query.cursor {
        Some(raw) => Some(CursorToken::decode_for_scope(raw, &scope_parts)?),
        None => None,
    };

    let page = state
        .promotions
        .list_promotions(limit, cursor.as_ref(), &scope_parts)
        .await?;
    Ok(Json(page))
}

async fn get_admin_promotion(
    AdminActor(_actor): AdminActor,
    State(state): State<AppState>,
    Path(promotion_id): Path<String>,
) -> Result<Json<PromotionDto>, ApiError> {
    if !is_valid_opaque_id(&promotion_id) {
        return Err(ApiError::not_found("Promotion not found"));
    }

    let Some(promo) = state.promotions.get_promotion(&promotion_id).await? else {
        return Err(ApiError::not_found("Promotion not found"));
    };

    Ok(Json(promo))
}

async fn create_promotion(
    AdminActor(actor): AdminActor,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<StrictJson<PromotionInput>, ApiError>,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    let input = unwrap_strict_json(body)?;
    validate_promotion_state(&input)?;
    let hash = compute_json_fingerprint("POST:/api/v1/admin/promotions", &input)?;
    let now = state.clock.now();

    match state
        .promotions
        .create_promotion(&actor, idempotency_key, &hash, &input, now)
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

async fn update_promotion(
    AdminActor(actor): AdminActor,
    State(state): State<AppState>,
    Path(promotion_id): Path<String>,
    headers: HeaderMap,
    body: Result<StrictJson<PromotionUpdate>, ApiError>,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    let patch = unwrap_strict_json(body)?;
    if !is_valid_opaque_id(&promotion_id) {
        return Err(ApiError::not_found("Promotion not found"));
    }
    if patch.expected_version < 1 {
        return Err(ApiError::validation_error(
            "Promotion update failed validation",
            vec![ErrorDetail::new("expectedVersion", "must be >= 1")],
        ));
    }
    if !patch.has_mutable_field() {
        return Err(ApiError::validation_error(
            "Promotion update requires expectedVersion and at least one mutable field",
            vec![ErrorDetail::new(
                "body",
                "provide at least one field to update",
            )],
        ));
    }

    let prefix = format!("PATCH:/api/v1/admin/promotions/{promotion_id}");
    let hash = compute_json_fingerprint(&prefix, &patch)?;
    let now = state.clock.now();

    match state
        .promotions
        .update_promotion(&actor, &promotion_id, idempotency_key, &hash, &patch, now)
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

fn compute_json_fingerprint<T: serde::Serialize>(
    prefix: &str,
    payload: &T,
) -> Result<String, ApiError> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|_| ApiError::internal("Failed to fingerprint request body"))?;
    let mut hasher = Sha256::new();
    hasher.update(prefix.as_bytes());
    hasher.update([0u8]);
    hasher.update(&bytes);
    Ok(hex::encode(hasher.finalize()))
}
