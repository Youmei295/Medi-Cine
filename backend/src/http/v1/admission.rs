use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::{
        admission::{
            AdmissionDto, AdmissionPreviewDto, AdmissionPreviewResult, AdmissionReason,
            ShowtimeDto, TicketEligibilityContext, TicketLookupDto, evaluate_admission,
        },
        tickets::TicketStatus,
    },
    http::{
        auth::{AuthenticatedActor, BoxFuture, StaffActor},
        extract::{StrictJson, ValidatedQuery},
        pagination::{CursorToken, Page, parse_page_limit},
        request_id::is_valid_opaque_id,
        v1_error::{ApiError, ErrorDetail},
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ShowtimeListQuery {
    pub limit: Option<i64>,
    pub cursor: Option<String>,
    pub movie_id: Option<String>,
    pub room_id: Option<String>,
    pub date: Option<String>,
    pub format: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ShowtimeListFilter {
    pub limit: u32,
    pub cursor: Option<CursorToken>,
    pub movie_id: Option<String>,
    pub room_id: Option<String>,
    pub date: Option<NaiveDate>,
    pub format: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TicketLookupInput {
    pub ticket_identifier: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AdmissionInput {
    pub showtime_id: String,
    pub ticket_identifier: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AdmissionConfirmInput {
    pub attempt_id: String,
    pub showtime_id: String,
    pub ticket_identifier: String,
}

#[derive(Debug, Clone)]
pub enum ConfirmAdmissionOutcome {
    Created(AdmissionDto),
    Replayed {
        admission: AdmissionDto,
        idempotency_replayed: bool,
    },
}

/// Persistence abstraction for UC19 lookup and UC12 admission workflows.
pub trait AdmissionStore: Send + Sync {
    fn list_admission_showtimes<'a>(
        &'a self,
        filter: &'a ShowtimeListFilter,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<ShowtimeDto>, ApiError>>;

    fn lookup_ticket<'a>(
        &'a self,
        ticket_identifier: &'a str,
    ) -> BoxFuture<'a, Result<Option<TicketLookupDto>, ApiError>>;

    fn load_eligibility_context<'a>(
        &'a self,
        ticket_identifier: &'a str,
    ) -> BoxFuture<'a, Result<Option<TicketEligibilityContext>, ApiError>>;

    fn confirm_admission<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a AdmissionConfirmInput,
        server_time: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<ConfirmAdmissionOutcome, ApiError>>;
}

/// PostgreSQL implementation of UC19 & UC12 with atomic `FOR UPDATE` confirmation and idempotency.
#[derive(Clone)]
pub struct PgAdmissionStore {
    pool: PgPool,
    clock: Option<Arc<dyn crate::clock::Clock>>,
}

impl PgAdmissionStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool, clock: None }
    }
    pub fn with_clock(mut self, clock: Arc<dyn crate::clock::Clock>) -> Self {
        self.clock = Some(clock);
        self
    }
}

impl AdmissionStore for PgAdmissionStore {
    fn list_admission_showtimes<'a>(
        &'a self,
        filter: &'a ShowtimeListFilter,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<ShowtimeDto>, ApiError>> {
        Box::pin(async move {
            let movie_uuid = match &filter.movie_id {
                Some(raw) => match Uuid::parse_str(raw) {
                    Ok(u) => Some(u),
                    Err(_) => return Ok(Page::empty()),
                },
                None => None,
            };
            let room_uuid = match &filter.room_id {
                Some(raw) => match Uuid::parse_str(raw) {
                    Ok(u) => Some(u),
                    Err(_) => return Ok(Page::empty()),
                },
                None => None,
            };

            let fetch_limit = i64::from(filter.limit) + 1;
            let cursor_ts = filter.cursor.as_ref().map(|c| c.ts);
            let cursor_id = filter.cursor.as_ref().map(|c| c.id);

            let rows = sqlx::query(
                r#"
                SELECT
                    sh.id,
                    sh.public_id,
                    sh.version,
                    sh.start_time,
                    sh.end_time,
                    sh.cleaning_minutes,
                    sh.occupied_until,
                    r.format,
                    sh.layout_version,
                    sh.cancellation_status,
                    m.public_id AS movie_public_id,
                    r.public_id AS room_public_id,
                    sh.pricing_category,
                    sh.status
                FROM showtimes sh
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                WHERE ($1::uuid IS NULL OR m.public_id = $1)
                  AND ($2::uuid IS NULL OR r.public_id = $2)
                  AND ($3::date IS NULL OR (sh.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $3)
                  AND ($4::text IS NULL OR r.format = $4)
                  AND (
                    $5::timestamptz IS NULL
                    OR (sh.start_time, sh.id) > ($5, $6)
                  )
                ORDER BY sh.start_time ASC, sh.id ASC
                LIMIT $7
                "#,
            )
            .bind(movie_uuid)
            .bind(room_uuid)
            .bind(filter.date)
            .bind(filter.format.as_deref())
            .bind(cursor_ts)
            .bind(cursor_id)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let has_more = rows.len() > filter.limit as usize;
            let take = rows.len().min(filter.limit as usize);

            let mut items = Vec::with_capacity(take);
            let mut last_sort_key: Option<(DateTime<Utc>, i64)> = None;

            for row in rows.into_iter().take(take) {
                let id: i64 = row
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read showtime id"))?;
                let public_id: Uuid = row
                    .try_get("public_id")
                    .map_err(|_| ApiError::internal("Failed to read showtime public_id"))?;
                let movie_public_id: Uuid = row
                    .try_get("movie_public_id")
                    .map_err(|_| ApiError::internal("Failed to read movie public_id"))?;
                let room_public_id: Uuid = row
                    .try_get("room_public_id")
                    .map_err(|_| ApiError::internal("Failed to read room public_id"))?;
                let starts_at: DateTime<Utc> = row
                    .try_get("start_time")
                    .map_err(|_| ApiError::internal("Failed to read start_time"))?;

                last_sort_key = Some((starts_at, id));

                items.push(ShowtimeDto {
                    id: public_id.to_string(),
                    version: row
                        .try_get("version")
                        .map_err(|_| ApiError::internal("Failed to read version"))?,
                    ends_at: row
                        .try_get("end_time")
                        .map_err(|_| ApiError::internal("Failed to read end_time"))?,
                    cleaning_minutes: row
                        .try_get("cleaning_minutes")
                        .map_err(|_| ApiError::internal("Failed to read cleaning_minutes"))?,
                    occupied_until: row
                        .try_get("occupied_until")
                        .map_err(|_| ApiError::internal("Failed to read occupied_until"))?,
                    format: row
                        .try_get("format")
                        .map_err(|_| ApiError::internal("Failed to read format"))?,
                    layout_version: row
                        .try_get("layout_version")
                        .map_err(|_| ApiError::internal("Failed to read layout_version"))?,
                    cancellation_status: row
                        .try_get("cancellation_status")
                        .map_err(|_| ApiError::internal("Failed to read cancellation_status"))?,
                    movie_id: movie_public_id.to_string(),
                    room_id: room_public_id.to_string(),
                    starts_at,
                    pricing_category: row
                        .try_get("pricing_category")
                        .map_err(|_| ApiError::internal("Failed to read pricing_category"))?,
                    status: row
                        .try_get("status")
                        .map_err(|_| ApiError::internal("Failed to read status"))?,
                });
            }

            let next_cursor = if has_more {
                if let Some((ts, id)) = last_sort_key {
                    Some(CursorToken::new(scope_parts, ts, id).encode()?)
                } else {
                    None
                }
            } else {
                None
            };

            Ok(Page::new(items, next_cursor))
        })
    }

    fn lookup_ticket<'a>(
        &'a self,
        ticket_identifier: &'a str,
    ) -> BoxFuture<'a, Result<Option<TicketLookupDto>, ApiError>> {
        Box::pin(async move {
            let ctx = self.load_eligibility_context(ticket_identifier).await?;
            Ok(ctx.map(|c| c.ticket_lookup))
        })
    }

    fn load_eligibility_context<'a>(
        &'a self,
        ticket_identifier: &'a str,
    ) -> BoxFuture<'a, Result<Option<TicketEligibilityContext>, ApiError>> {
        Box::pin(async move {
            let maybe_uuid = Uuid::parse_str(ticket_identifier).ok();

            let row = sqlx::query(
                r#"
                SELECT
                    t.public_id AS ticket_public_id,
                    t.status AS ticket_status,
                    t.used_at AS ticket_used_at,
                    m.title AS movie_title,
                    r.name AS room_name,
                    sh.public_id AS showtime_public_id,
                    sh.start_time AS starts_at,
                    sh.status AS showtime_status,
                    sh.cancellation_status AS showtime_cancellation_status,
                    showtime_seat_label(sh.id,s.id) AS seat_label,
                    b.status AS booking_status,
                    COALESCE(p.status, 'PENDING') AS payment_status,
                    COALESCE(p.verification_status, 'UNVERIFIED') AS verification_status
                FROM tickets t
                JOIN booking_items bi ON bi.id = t.booking_item_id
                JOIN bookings b ON b.id = bi.booking_id
                LEFT JOIN payments p ON p.booking_id = b.id
                JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                JOIN showtimes sh ON sh.id = ss.showtime_id
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                JOIN seats s ON s.id = ss.seat_id
                WHERE ($1::uuid IS NOT NULL AND t.public_id = $1)
                   OR t.qr_code = $2
                LIMIT 1
                "#,
            )
            .bind(maybe_uuid)
            .bind(ticket_identifier)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let Some(row) = row else {
                return Ok(None);
            };

            Ok(Some(map_eligibility_row(&row)?))
        })
    }

    fn confirm_admission<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a AdmissionConfirmInput,
        server_time: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<ConfirmAdmissionOutcome, ApiError>> {
        Box::pin(async move {
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let idem_scope = actor.public_id.to_string();

            // 1. Check Idempotency-Key record for this actor + confirmAdmission
            let existing_idem = sqlx::query(
                r#"
                SELECT request_hash, status, response_body
                FROM idempotency_keys
                WHERE scope = $1
                  AND operation_id = 'confirmAdmission'
                  AND idempotency_key = $2
                  AND expires_at > $3
                FOR UPDATE
                "#,
            )
            .bind(&idem_scope)
            .bind(idempotency_key)
            .bind(server_time)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to check idempotency key"))?;

            if let Some(idem) = existing_idem {
                let stored_hash: String = idem
                    .try_get("request_hash")
                    .map_err(|_| ApiError::internal("Failed to read idempotency hash"))?;
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                let idem_status: String = idem
                    .try_get("status")
                    .map_err(|_| ApiError::internal("Failed to read idempotency status"))?;
                if idem_status == "IN_PROGRESS" {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_IN_PROGRESS",
                        "A request with this Idempotency-Key is currently in progress",
                    )
                    .with_retry_after(3));
                }
                if let Ok(Some(body)) =
                    idem.try_get::<Option<serde_json::Value>, _>("response_body")
                    && let Ok(admission) = serde_json::from_value::<AdmissionDto>(body)
                {
                    tx.commit().await.map_err(|_| {
                        ApiError::service_unavailable("Failed to finalize idempotent replay")
                    })?;
                    return Ok(ConfirmAdmissionOutcome::Replayed {
                        admission,
                        idempotency_replayed: true,
                    });
                }
            }

            // 2. Check existing attempt replay by (scanned_by, attempt_id)
            let existing_attempt = sqlx::query(
                r#"
                SELECT
                    ts.public_id AS scan_public_id,
                    ts.attempt_id,
                    ts.scanned_at,
                    ts.scanned_code,
                    t.public_id AS ticket_public_id,
                    sh.public_id AS showtime_public_id
                FROM ticket_scans ts
                JOIN tickets t ON t.id = ts.ticket_id
                JOIN showtimes sh ON sh.id = ts.showtime_id
                WHERE ts.scanned_by = $1
                  AND ts.attempt_id = $2
                  AND ts.is_admission = TRUE
                "#,
            )
            .bind(actor.user_id)
            .bind(&input.attempt_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to check admission attempt"))?;

            if let Some(row) = existing_attempt {
                let scan_public_id: Uuid = row
                    .try_get("scan_public_id")
                    .map_err(|_| ApiError::internal("Failed to read admission id"))?;
                let ticket_public_id: Uuid = row
                    .try_get("ticket_public_id")
                    .map_err(|_| ApiError::internal("Failed to read ticket id"))?;
                let showtime_public_id: Uuid = row
                    .try_get("showtime_public_id")
                    .map_err(|_| ApiError::internal("Failed to read showtime id"))?;
                let scanned_code: String = row
                    .try_get("scanned_code")
                    .map_err(|_| ApiError::internal("Failed to read scanned code"))?;
                let scanned_at: DateTime<Utc> = row
                    .try_get("scanned_at")
                    .map_err(|_| ApiError::internal("Failed to read scanned_at"))?;

                let same_ticket = ticket_public_id.to_string() == input.ticket_identifier
                    || scanned_code == input.ticket_identifier;
                if showtime_public_id.to_string() == input.showtime_id && same_ticket {
                    tx.commit().await.map_err(|_| {
                        ApiError::service_unavailable("Failed to finalize attempt replay")
                    })?;
                    return Ok(ConfirmAdmissionOutcome::Replayed {
                        admission: AdmissionDto {
                            id: scan_public_id.to_string(),
                            attempt_id: input.attempt_id.clone(),
                            ticket_id: ticket_public_id.to_string(),
                            showtime_id: showtime_public_id.to_string(),
                            status: "RECORDED".to_owned(),
                            recorded_at: scanned_at,
                            staff_id: actor.public_id.to_string(),
                        },
                        idempotency_replayed: false,
                    });
                }

                return Err(ApiError::conflict(
                    "ADMISSION_ATTEMPT_REUSED",
                    "attemptId was already used for a different ticket or showtime",
                ));
            }

            // Serialize against cancellation before locking the ticket. Resolve its actual
            // showtime (not the untrusted requested ID), then re-read all eligibility data.
            let actual_showtime: Option<i64> = sqlx::query_scalar(
                "SELECT ss.showtime_id FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id
                 JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id
                 WHERE t.public_id=$1 OR t.qr_code=$2",
            ).bind(Uuid::parse_str(&input.ticket_identifier).ok()).bind(&input.ticket_identifier).fetch_optional(&mut *tx).await
                .map_err(|_|ApiError::service_unavailable("Database unavailable"))?;
            if let Some(sh) = actual_showtime {
                sqlx::query("SELECT id FROM showtimes WHERE id=$1 FOR UPDATE")
                    .bind(sh)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;
            }
            // 3. Lock the authoritative ticket row and revalidate every guard
            let maybe_uuid = Uuid::parse_str(&input.ticket_identifier).ok();
            let row = sqlx::query(
                r#"
                SELECT
                    t.id AS ticket_id,
                    t.public_id AS ticket_public_id,
                    t.status AS ticket_status,
                    t.used_at AS ticket_used_at,
                    sh.id AS showtime_id,
                    sh.public_id AS showtime_public_id,
                    sh.start_time AS starts_at,
                    sh.status AS showtime_status,
                    sh.cancellation_status AS showtime_cancellation_status,
                    m.title AS movie_title,
                    r.name AS room_name,
                    showtime_seat_label(sh.id,s.id) AS seat_label,
                    b.status AS booking_status,
                    COALESCE(p.status, 'PENDING') AS payment_status,
                    COALESCE(p.verification_status, 'UNVERIFIED') AS verification_status
                FROM tickets t
                JOIN booking_items bi ON bi.id = t.booking_item_id
                JOIN bookings b ON b.id = bi.booking_id
                LEFT JOIN payments p ON p.booking_id = b.id
                JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                JOIN showtimes sh ON sh.id = ss.showtime_id
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                JOIN seats s ON s.id = ss.seat_id
                WHERE ($1::uuid IS NOT NULL AND t.public_id = $1)
                   OR t.qr_code = $2
                FOR UPDATE OF t
                "#,
            )
            .bind(maybe_uuid)
            .bind(&input.ticket_identifier)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to lock ticket for admission"))?;

            let Some(row) = row else {
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    "TICKET_NOT_FOUND",
                    "Ticket identifier not found",
                ));
            };

            let server_time = self.clock.as_ref().map_or(server_time, |clock| clock.now());
            let ctx = map_eligibility_row(&row)?;
            let preview = evaluate_admission(Some(&ctx), &input.showtime_id, server_time);
            if preview.result != AdmissionPreviewResult::Valid {
                return Err(admission_rejection_error(preview.reason));
            }

            let ticket_id: i64 = row
                .try_get("ticket_id")
                .map_err(|_| ApiError::internal("Failed to read ticket_id"))?;
            let showtime_id: i64 = row
                .try_get("showtime_id")
                .map_err(|_| ApiError::internal("Failed to read showtime_id"))?;

            // 4. Atomically transition UNUSED -> USED
            let updated = sqlx::query(
                r#"
                UPDATE tickets
                SET status = 'USED', used_at = $2
                WHERE id = $1 AND status = 'UNUSED'
                "#,
            )
            .bind(ticket_id)
            .bind(server_time)
            .execute(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to update ticket status"))?;

            if updated.rows_affected() != 1 {
                return Err(ApiError::conflict(
                    "TICKET_ALREADY_USED",
                    "Ticket was already admitted or modified concurrently",
                ));
            }

            // 5. Write authoritative admission audit record
            let admission_public_id = Uuid::new_v4();
            sqlx::query(
                r#"
                INSERT INTO ticket_scans (
                    public_id, ticket_id, showtime_id, scanned_by, scanned_code,
                    attempt_id, result, reason, is_admission, scanned_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, 'VALID', 'NONE', TRUE, $7)
                "#,
            )
            .bind(admission_public_id)
            .bind(ticket_id)
            .bind(showtime_id)
            .bind(actor.user_id)
            .bind(&input.ticket_identifier)
            .bind(&input.attempt_id)
            .bind(server_time)
            .execute(&mut *tx)
            .await
            .map_err(|_| ApiError::conflict("TICKET_ALREADY_USED", "Admission already recorded"))?;

            let admission = AdmissionDto {
                id: admission_public_id.to_string(),
                attempt_id: input.attempt_id.clone(),
                ticket_id: ctx.ticket_lookup.ticket_id,
                showtime_id: ctx.ticket_lookup.showtime_id,
                status: "RECORDED".to_owned(),
                recorded_at: server_time,
                staff_id: actor.public_id.to_string(),
            };

            // 6. Persist completed Idempotency-Key record (24h retention)
            let response_json = serde_json::to_value(&admission)
                .map_err(|_| ApiError::internal("Failed to serialize admission response"))?;
            sqlx::query(
                r#"
                INSERT INTO idempotency_keys (
                    scope, operation_id, idempotency_key, request_hash, status,
                    response_status, response_body, resource_type, created_at, expires_at
                )
                VALUES ($1, 'confirmAdmission', $2, $3, 'COMPLETED', 201, $4, 'ADMISSION', $5, $5 + interval '24 hours')
                ON CONFLICT (scope, operation_id, idempotency_key) DO NOTHING
                "#,
            )
            .bind(&idem_scope)
            .bind(idempotency_key)
            .bind(request_hash)
            .bind(response_json)
            .bind(server_time)
            .execute(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to persist idempotency record"))?;

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit admission"))?;

            Ok(ConfirmAdmissionOutcome::Created(admission))
        })
    }
}

fn map_eligibility_row(row: &sqlx::postgres::PgRow) -> Result<TicketEligibilityContext, ApiError> {
    let ticket_uuid: Uuid = row
        .try_get("ticket_public_id")
        .map_err(|_| ApiError::internal("Failed to read ticket public_id"))?;
    let showtime_uuid: Uuid = row
        .try_get("showtime_public_id")
        .map_err(|_| ApiError::internal("Failed to read showtime public_id"))?;
    let status_str: String = row
        .try_get("ticket_status")
        .map_err(|_| ApiError::internal("Failed to read ticket status"))?;
    let status = TicketStatus::parse_db(&status_str)
        .ok_or_else(|| ApiError::internal("Stored ticket status is invalid"))?;
    let booking_status: String = row
        .try_get("booking_status")
        .map_err(|_| ApiError::internal("Failed to read booking status"))?;
    let payment_status: String = row
        .try_get("payment_status")
        .map_err(|_| ApiError::internal("Failed to read payment status"))?;
    let verification_status: String = row
        .try_get("verification_status")
        .map_err(|_| ApiError::internal("Failed to read verification status"))?;

    Ok(TicketEligibilityContext {
        ticket_lookup: TicketLookupDto {
            ticket_id: ticket_uuid.to_string(),
            movie_title: row
                .try_get("movie_title")
                .map_err(|_| ApiError::internal("Failed to read movie title"))?,
            room_name: row
                .try_get("room_name")
                .map_err(|_| ApiError::internal("Failed to read room name"))?,
            showtime_id: showtime_uuid.to_string(),
            starts_at: row
                .try_get("starts_at")
                .map_err(|_| ApiError::internal("Failed to read starts_at"))?,
            seat_label: row
                .try_get("seat_label")
                .map_err(|_| ApiError::internal("Failed to read seat_label"))?,
            status,
        },
        used_at: row
            .try_get("ticket_used_at")
            .map_err(|_| ApiError::internal("Failed to read used_at"))?,
        booking_paid_verified: booking_status == "SUCCESS"
            && payment_status == "SUCCESS"
            && verification_status == "VERIFIED",
        showtime_status: row
            .try_get("showtime_status")
            .map_err(|_| ApiError::internal("Failed to read showtime status"))?,
        showtime_cancellation_status: row
            .try_get("showtime_cancellation_status")
            .map_err(|_| ApiError::internal("Failed to read showtime cancellation_status"))?,
    })
}

fn admission_rejection_error(reason: AdmissionReason) -> ApiError {
    match reason {
        AdmissionReason::NotFound => ApiError::new(
            StatusCode::NOT_FOUND,
            "TICKET_NOT_FOUND",
            "Ticket identifier not found",
        ),
        AdmissionReason::AlreadyUsed => ApiError::conflict(
            "TICKET_ALREADY_USED",
            "This ticket has already been admitted",
        ),
        AdmissionReason::TicketCancelled => {
            ApiError::conflict("TICKET_CANCELLED", "This ticket has been cancelled")
        }
        AdmissionReason::Unpaid => ApiError::conflict(
            "UNPAID_TICKET",
            "Ticket payment is not verified as complete",
        ),
        AdmissionReason::WrongShowtime => ApiError::conflict(
            "WRONG_SHOWTIME",
            "Ticket does not belong to the selected showtime",
        ),
        AdmissionReason::ShowtimeCancelled => ApiError::conflict(
            "SHOWTIME_CANCELLED",
            "Admission is blocked because the showtime was cancelled",
        ),
        AdmissionReason::OutsideWindow => ApiError::conflict(
            "OUTSIDE_ADMISSION_WINDOW",
            "Admission is only allowed from 30 minutes before until 15 minutes after showtime start",
        ),
        AdmissionReason::None => ApiError::internal("Unexpected rejection for valid admission"),
    }
}

/// In-memory admission store for deterministic HTTP, boundary, concurrency & cancellation-race tests
/// (`SC-X-LOOKUP-NO-ADMISSION`, `SC-X-WINDOW`, `SC-X-PREVIEW-RACE`, `SC-X-CHECKIN-RETRY`, `SC-X-CANCEL-RACE`).
#[derive(Debug, Clone)]
pub struct InMemoryTicketRecord {
    pub qr_code: String,
    pub ctx: TicketEligibilityContext,
}

#[derive(Debug, Default)]
struct InMemoryAdmissionState {
    showtimes: Vec<ShowtimeDto>,
    tickets: Vec<InMemoryTicketRecord>,
    admissions: Vec<AdmissionDto>,
    idempotency: HashMap<(String, String), (String, AdmissionDto)>,
}

#[derive(Debug, Default, Clone)]
pub struct InMemoryAdmissionStore {
    inner: Arc<Mutex<InMemoryAdmissionState>>,
}

impl InMemoryAdmissionStore {
    pub fn new(showtimes: Vec<ShowtimeDto>, tickets: Vec<InMemoryTicketRecord>) -> Self {
        Self {
            inner: Arc::new(Mutex::new(InMemoryAdmissionState {
                showtimes,
                tickets,
                admissions: Vec::new(),
                idempotency: HashMap::new(),
            })),
        }
    }

    /// Simulates a concurrent showtime/ticket cancellation winning the race (`SC-X-CANCEL-RACE`).
    pub fn cancel_showtime(&self, showtime_id: &str) {
        let mut guard = self
            .inner
            .lock()
            .expect("InMemoryAdmissionStore lock poisoned");
        for st in &mut guard.showtimes {
            if st.id == showtime_id {
                st.status = "CANCELLED".to_owned();
                st.cancellation_status = "COMPLETED".to_owned();
            }
        }
        for rec in &mut guard.tickets {
            if rec.ctx.ticket_lookup.showtime_id == showtime_id {
                rec.ctx.showtime_status = "CANCELLED".to_owned();
                rec.ctx.showtime_cancellation_status = "COMPLETED".to_owned();
                if rec.ctx.ticket_lookup.status == TicketStatus::Unused {
                    rec.ctx.ticket_lookup.status = TicketStatus::Cancelled;
                }
            }
        }
    }

    pub fn admission_count(&self) -> usize {
        self.inner
            .lock()
            .expect("InMemoryAdmissionStore lock poisoned")
            .admissions
            .len()
    }
}

impl AdmissionStore for InMemoryAdmissionStore {
    fn list_admission_showtimes<'a>(
        &'a self,
        filter: &'a ShowtimeListFilter,
        _scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<Page<ShowtimeDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let mut filtered: Vec<ShowtimeDto> = guard
                .showtimes
                .iter()
                .filter(|s| filter.movie_id.as_ref().is_none_or(|m| &s.movie_id == m))
                .filter(|s| filter.room_id.as_ref().is_none_or(|r| &s.room_id == r))
                .filter(|s| filter.format.as_ref().is_none_or(|f| &s.format == f))
                .cloned()
                .collect();

            filtered.sort_by(|a, b| a.starts_at.cmp(&b.starts_at).then(a.id.cmp(&b.id)));
            filtered.truncate(filter.limit as usize);

            Ok(Page::new(filtered, None))
        })
    }

    fn lookup_ticket<'a>(
        &'a self,
        ticket_identifier: &'a str,
    ) -> BoxFuture<'a, Result<Option<TicketLookupDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let found = guard
                .tickets
                .iter()
                .find(|r| {
                    r.ctx.ticket_lookup.ticket_id == ticket_identifier
                        || r.qr_code == ticket_identifier
                })
                .map(|r| r.ctx.ticket_lookup.clone());

            Ok(found)
        })
    }

    fn load_eligibility_context<'a>(
        &'a self,
        ticket_identifier: &'a str,
    ) -> BoxFuture<'a, Result<Option<TicketEligibilityContext>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let found = guard
                .tickets
                .iter()
                .find(|r| {
                    r.ctx.ticket_lookup.ticket_id == ticket_identifier
                        || r.qr_code == ticket_identifier
                })
                .map(|r| r.ctx.clone());

            Ok(found)
        })
    }

    fn confirm_admission<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        idempotency_key: &'a str,
        request_hash: &'a str,
        input: &'a AdmissionConfirmInput,
        server_time: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<ConfirmAdmissionOutcome, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let actor_id = actor.public_id.to_string();
            let idem_key = (actor_id.clone(), idempotency_key.to_owned());

            if let Some((stored_hash, stored_adm)) = guard.idempotency.get(&idem_key) {
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    ));
                }
                return Ok(ConfirmAdmissionOutcome::Replayed {
                    admission: stored_adm.clone(),
                    idempotency_replayed: true,
                });
            }

            if let Some(existing) = guard
                .admissions
                .iter()
                .find(|a| a.staff_id == actor_id && a.attempt_id == input.attempt_id)
            {
                let matching_ticket = guard.tickets.iter().any(|r| {
                    r.ctx.ticket_lookup.ticket_id == existing.ticket_id
                        && (r.ctx.ticket_lookup.ticket_id == input.ticket_identifier
                            || r.qr_code == input.ticket_identifier)
                });
                if existing.showtime_id == input.showtime_id && matching_ticket {
                    return Ok(ConfirmAdmissionOutcome::Replayed {
                        admission: existing.clone(),
                        idempotency_replayed: false,
                    });
                }
                return Err(ApiError::conflict(
                    "ADMISSION_ATTEMPT_REUSED",
                    "attemptId was already used for a different ticket or showtime",
                ));
            }

            let Some(rec) = guard.tickets.iter_mut().find(|r| {
                r.ctx.ticket_lookup.ticket_id == input.ticket_identifier
                    || r.qr_code == input.ticket_identifier
            }) else {
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    "TICKET_NOT_FOUND",
                    "Ticket identifier not found",
                ));
            };

            let preview = evaluate_admission(Some(&rec.ctx), &input.showtime_id, server_time);
            if preview.result != AdmissionPreviewResult::Valid {
                return Err(admission_rejection_error(preview.reason));
            }

            rec.ctx.ticket_lookup.status = TicketStatus::Used;
            rec.ctx.used_at = Some(server_time);

            let admission = AdmissionDto {
                id: format!("adm_{}", Uuid::new_v4().simple()),
                attempt_id: input.attempt_id.clone(),
                ticket_id: rec.ctx.ticket_lookup.ticket_id.clone(),
                showtime_id: rec.ctx.ticket_lookup.showtime_id.clone(),
                status: "RECORDED".to_owned(),
                recorded_at: server_time,
                staff_id: actor_id,
            };

            guard.admissions.push(admission.clone());
            guard
                .idempotency
                .insert(idem_key, (request_hash.to_owned(), admission.clone()));

            Ok(ConfirmAdmissionOutcome::Created(admission))
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/staff/showtimes", get(list_admission_showtimes))
        .route("/staff/ticket-lookups", post(lookup_ticket))
        .route("/staff/admission-validations", post(preview_admission))
        .route("/staff/admissions", post(confirm_admission))
}

async fn list_admission_showtimes(
    StaffActor(_actor): StaffActor,
    State(state): State<AppState>,
    ValidatedQuery(query): ValidatedQuery<ShowtimeListQuery>,
) -> Result<Json<Page<ShowtimeDto>>, ApiError> {
    let limit = parse_page_limit(query.limit)?;

    if let Some(ref m) = query.movie_id
        && !is_valid_opaque_id(m)
    {
        return Err(ApiError::invalid_query("Invalid movieId format"));
    }
    if let Some(ref r) = query.room_id
        && !is_valid_opaque_id(r)
    {
        return Err(ApiError::invalid_query("Invalid roomId format"));
    }
    let parsed_date = match &query.date {
        Some(raw) => Some(
            NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                .map_err(|_| ApiError::invalid_query("date must follow YYYY-MM-DD"))?,
        ),
        None => None,
    };
    if let Some(ref fmt) = query.format
        && !matches!(fmt.as_str(), "2D" | "3D" | "IMAX")
    {
        return Err(ApiError::invalid_query("format must be 2D, 3D, or IMAX"));
    }

    let movie_scope = format!("movie={}", query.movie_id.as_deref().unwrap_or(""));
    let room_scope = format!("room={}", query.room_id.as_deref().unwrap_or(""));
    let date_scope = format!("date={}", query.date.as_deref().unwrap_or(""));
    let fmt_scope = format!("format={}", query.format.as_deref().unwrap_or(""));
    let scope_parts = [
        "listAdmissionShowtimes",
        movie_scope.as_str(),
        room_scope.as_str(),
        date_scope.as_str(),
        fmt_scope.as_str(),
    ];

    let cursor = match &query.cursor {
        Some(raw) => Some(CursorToken::decode_for_scope(raw, &scope_parts)?),
        None => None,
    };

    let filter = ShowtimeListFilter {
        limit,
        cursor,
        movie_id: query.movie_id,
        room_id: query.room_id,
        date: parsed_date,
        format: query.format,
    };

    let page = state
        .admission
        .list_admission_showtimes(&filter, &scope_parts)
        .await?;
    Ok(Json(page))
}

async fn lookup_ticket(
    StaffActor(_actor): StaffActor,
    State(state): State<AppState>,
    StrictJson(input): StrictJson<TicketLookupInput>,
) -> Result<Json<TicketLookupDto>, ApiError> {
    if !is_valid_opaque_id(&input.ticket_identifier) {
        return Err(ApiError::validation_error(
            "ticketIdentifier has an invalid format",
            vec![ErrorDetail::new(
                "ticketIdentifier",
                "must be an opaque ID matching ^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$",
            )],
        ));
    }

    let Some(ticket) = state
        .admission
        .lookup_ticket(&input.ticket_identifier)
        .await?
    else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "TICKET_NOT_FOUND",
            "Ticket identifier not found",
        ));
    };

    Ok(Json(ticket))
}

async fn preview_admission(
    StaffActor(_actor): StaffActor,
    State(state): State<AppState>,
    StrictJson(input): StrictJson<AdmissionInput>,
) -> Result<Json<AdmissionPreviewDto>, ApiError> {
    validate_admission_fields(&input.showtime_id, &input.ticket_identifier)?;

    let ctx = state
        .admission
        .load_eligibility_context(&input.ticket_identifier)
        .await?;
    let server_time = state.clock.now();
    let preview = evaluate_admission(ctx.as_ref(), &input.showtime_id, server_time);
    Ok(Json(preview))
}

async fn confirm_admission(
    StaffActor(actor): StaffActor,
    State(state): State<AppState>,
    headers: HeaderMap,
    StrictJson(input): StrictJson<AdmissionConfirmInput>,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;

    if !is_valid_opaque_id(&input.attempt_id) {
        return Err(ApiError::validation_error(
            "attemptId has an invalid format",
            vec![ErrorDetail::new(
                "attemptId",
                "must match opaque ID pattern",
            )],
        ));
    }
    validate_admission_fields(&input.showtime_id, &input.ticket_identifier)?;

    let request_hash = compute_confirm_fingerprint(&input);
    let server_time = state.clock.now();

    match state
        .admission
        .confirm_admission(&actor, idempotency_key, &request_hash, &input, server_time)
        .await?
    {
        ConfirmAdmissionOutcome::Created(admission) => {
            Ok((StatusCode::CREATED, Json(admission)).into_response())
        }
        ConfirmAdmissionOutcome::Replayed {
            admission,
            idempotency_replayed,
        } => {
            let mut resp = (StatusCode::OK, Json(admission)).into_response();
            if idempotency_replayed {
                resp.headers_mut()
                    .insert("idempotency-replayed", HeaderValue::from_static("true"));
            }
            Ok(resp)
        }
    }
}

fn validate_admission_fields(showtime_id: &str, ticket_identifier: &str) -> Result<(), ApiError> {
    let mut details = Vec::new();
    if !is_valid_opaque_id(showtime_id) {
        details.push(ErrorDetail::new(
            "showtimeId",
            "must match opaque ID pattern",
        ));
    }
    if ticket_identifier.len() < 3 || ticket_identifier.len() > 2048 {
        details.push(ErrorDetail::new(
            "ticketIdentifier",
            "length must be between 3 and 2048 characters",
        ));
    }
    if !details.is_empty() {
        return Err(ApiError::validation_error(
            "Admission request failed validation",
            details,
        ));
    }
    Ok(())
}

fn extract_idempotency_key(headers: &HeaderMap) -> Result<&str, ApiError> {
    let raw = headers
        .get("idempotency-key")
        .ok_or_else(|| ApiError::bad_request("INVALID_HEADER", "Missing Idempotency-Key header"))?
        .to_str()
        .map_err(|_| ApiError::bad_request("INVALID_HEADER", "Malformed Idempotency-Key header"))?
        .trim();

    let valid = raw.len() >= 16
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');

    if !valid {
        return Err(ApiError::bad_request(
            "INVALID_HEADER",
            "Idempotency-Key must be 16 to 128 characters matching ^[A-Za-z0-9_-]+$",
        ));
    }

    Ok(raw)
}

fn compute_confirm_fingerprint(input: &AdmissionConfirmInput) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"POST:/api/v1/staff/admissions:");
    hasher.update(input.attempt_id.as_bytes());
    hasher.update([0u8]);
    hasher.update(input.showtime_id.as_bytes());
    hasher.update([0u8]);
    hasher.update(input.ticket_identifier.as_bytes());
    hex::encode(hasher.finalize())
}
