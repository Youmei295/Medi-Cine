use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::{
        notifications::{
            CreateNotificationCommand, NotificationDto, NotificationPage, NotificationType,
            RelatedResourceType, fit_notification_text, format_vnd, is_reminder_eligible,
        },
        tickets::TicketStatus,
    },
    http::{
        auth::{AuthenticatedActor, BoxFuture, CustomerActor},
        extract::{ValidatedQuery, extract_idempotency_key},
        pagination::{CursorToken, parse_page_limit},
        request_id::is_valid_opaque_id,
        v1::pricing::{WriteOutcome, check_idempotency_replay, store_idempotency_record},
        v1_error::ApiError,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationListQuery {
    pub limit: Option<i64>,
    pub cursor: Option<String>,
    pub read: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotificationDispatchResult {
    pub delivered: bool,
    pub deduplicated: bool,
    pub notification_id: Option<String>,
    pub isolated_error: Option<String>,
}

/// Persistence abstraction for UC16 in-app notifications & reminders.
pub trait NotificationStore: Send + Sync {
    fn list_notifications<'a>(
        &'a self,
        owner_user_id: i64,
        read_filter: Option<bool>,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<NotificationPage, ApiError>>;

    fn get_notification<'a>(
        &'a self,
        owner_user_id: i64,
        notification_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<NotificationDto>, ApiError>>;

    fn mark_notification_read<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        notification_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<NotificationDto>, ApiError>>;

    /// `JOB-NOTIFICATION`: creates a deduplicated owner-scoped notification and emits
    /// `EVT-NOTIFICATION-CREATED`. Errors are captured cleanly so callers can isolate
    /// notification failures from core booking/payment/issuance commits (`SC-X-NOTIFICATION-ISOLATION`).
    fn create_notification_dedup<'a>(
        &'a self,
        cmd: &'a CreateNotificationCommand,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, NotificationDispatchResult>;
}

/// PostgreSQL implementation of UC16 backed by `notifications` and `outbox_events`.
#[derive(Clone)]
pub struct PgNotificationStore {
    pool: PgPool,
}

impl PgNotificationStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// `JOB-REMINDER`: schedules deduplicated `SHOWTIME_REMINDER` notifications for eligible
    /// upcoming showtimes/tickets (`SUCCESS` booking, `UNUSED` ticket, `ACTIVE` showtime,
    /// starting within the next 24 hours). Suppresses cancelled/expired/used tickets.
    pub async fn run_reminder_job(&self, now: DateTime<Utc>) -> Result<usize, ApiError> {
        let rows = sqlx::query(
            r#"
            SELECT
                b.user_id,
                t.id AS ticket_id,
                t.public_id AS ticket_public_id,
                b.status AS booking_status,
                t.status AS ticket_status,
                sh.status AS showtime_status,
                sh.start_time,
                m.title AS movie_title,
                r.name AS room_name,
                s.label AS seat_label
            FROM tickets t
            JOIN booking_items bi ON bi.id = t.booking_item_id
            JOIN bookings b ON b.id = bi.booking_id
            JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
            JOIN showtimes sh ON sh.id = ss.showtime_id
            JOIN movies m ON m.id = sh.movie_id
            JOIN rooms r ON r.id = sh.room_id
            JOIN seats s ON s.id = ss.seat_id
            WHERE b.status = 'SUCCESS'
              AND t.status = 'UNUSED'
              AND sh.status = 'ACTIVE'
              AND sh.start_time > $1
              AND sh.start_time <= $1 + interval '24 hours'
            "#,
        )
        .bind(now)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

        let mut scheduled = 0usize;
        for row in rows {
            let booking_status: String = row
                .try_get("booking_status")
                .map_err(|_| ApiError::internal("Failed to read booking_status"))?;
            let ticket_status_str: String = row
                .try_get("ticket_status")
                .map_err(|_| ApiError::internal("Failed to read ticket_status"))?;
            let showtime_status: String = row
                .try_get("showtime_status")
                .map_err(|_| ApiError::internal("Failed to read showtime_status"))?;
            let starts_at: DateTime<Utc> = row
                .try_get("start_time")
                .map_err(|_| ApiError::internal("Failed to read start_time"))?;

            let Some(ticket_status) = TicketStatus::parse_db(&ticket_status_str) else {
                continue;
            };
            if !is_reminder_eligible(
                &booking_status,
                ticket_status,
                &showtime_status,
                starts_at,
                now,
            ) {
                continue;
            }

            let user_id: i64 = row
                .try_get("user_id")
                .map_err(|_| ApiError::internal("Failed to read user_id"))?;
            let ticket_id: i64 = row
                .try_get("ticket_id")
                .map_err(|_| ApiError::internal("Failed to read ticket_id"))?;
            let ticket_public_id: Uuid = row
                .try_get("ticket_public_id")
                .map_err(|_| ApiError::internal("Failed to read ticket_public_id"))?;
            let movie_title: String = row
                .try_get("movie_title")
                .map_err(|_| ApiError::internal("Failed to read movie_title"))?;
            let room_name: String = row
                .try_get("room_name")
                .map_err(|_| ApiError::internal("Failed to read room_name"))?;
            let seat_label: String = row
                .try_get("seat_label")
                .map_err(|_| ApiError::internal("Failed to read seat_label"))?;

            let cmd = CreateNotificationCommand {
                user_id,
                notification_type: NotificationType::ShowtimeReminder,
                title: format!("Nhắc lịch chiếu: {movie_title}"),
                summary: format!("Ghế {seat_label}, {room_name}."),
                details: format!(
                    "Ghế {seat_label}, {room_name}. Cửa soát vé mở 30 phút trước giờ chiếu. Mở vé để xem giờ chiếu và thông tin vào rạp."
                ),
                related_type: RelatedResourceType::Ticket,
                related_internal_id: ticket_id,
                related_public_id: ticket_public_id.to_string(),
            };

            let res = self.create_notification_dedup(&cmd, now).await;
            if res.delivered && !res.deduplicated {
                scheduled += 1;
            }
        }

        Ok(scheduled)
    }

    /// `JOB-NOTIFICATION`: consumes committed payment domain events (`EVT-PAYMENT-CONFIRMED`,
    /// `EVT-PAYMENT-FAILED`) and ticket issuance outbox events (`EVT-TICKETS-ISSUED`) and
    /// persists deduplicated in-app notifications atomically with `EVT-NOTIFICATION-CREATED`.
    pub async fn process_notification_events(
        &self,
        now: DateTime<Utc>,
        batch_limit: i64,
    ) -> Result<usize, ApiError> {
        let mut processed = 0usize;

        // 1. Payment domain events -> BOOKING_CONFIRMED / PAYMENT_UPDATE notifications
        let payment_rows = sqlx::query(
            r#"
            SELECT
                pde.event_type,
                b.id AS booking_id,
                b.public_id AS booking_public_id,
                b.user_id,
                b.total_amount
            FROM payment_domain_events pde
            JOIN payments p ON p.public_id = pde.aggregate_id
            JOIN bookings b ON b.id = p.booking_id
            WHERE pde.event_type IN ('EVT-PAYMENT-CONFIRMED', 'EVT-PAYMENT-FAILED')
              AND NOT EXISTS (
                  SELECT 1
                  FROM notifications n
                  WHERE n.user_id = b.user_id
                    AND n.related_type = 'BOOKING'
                    AND n.related_id = b.id
                    AND n.type = CASE pde.event_type
                        WHEN 'EVT-PAYMENT-CONFIRMED' THEN 'BOOKING_CONFIRMED'
                        ELSE 'PAYMENT_UPDATE'
                    END
              )
            ORDER BY pde.occurred_at ASC, pde.event_id ASC
            LIMIT $1
            "#,
        )
        .bind(batch_limit)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

        for row in payment_rows {
            let event_type: String = row
                .try_get("event_type")
                .map_err(|_| ApiError::internal("Failed to read event_type"))?;
            let booking_id: i64 = row
                .try_get("booking_id")
                .map_err(|_| ApiError::internal("Failed to read booking_id"))?;
            let booking_public_id: Uuid = row
                .try_get("booking_public_id")
                .map_err(|_| ApiError::internal("Failed to read booking_public_id"))?;
            let user_id: i64 = row
                .try_get("user_id")
                .map_err(|_| ApiError::internal("Failed to read user_id"))?;
            let total_amount: i64 = row
                .try_get("total_amount")
                .map_err(|_| ApiError::internal("Failed to read total_amount"))?;

            let cmd = if event_type == "EVT-PAYMENT-CONFIRMED" {
                let total_amount = format_vnd(total_amount);
                CreateNotificationCommand {
                    user_id,
                    notification_type: NotificationType::BookingConfirmed,
                    title: "Đã xác nhận đặt vé".to_owned(),
                    summary: format!("Đã thanh toán {total_amount}. Đơn đặt vé đã được xác nhận."),
                    details: format!(
                        "Đã thanh toán {total_amount}. Đơn đặt vé đã được xác nhận, vé điện tử đang được cấp. Mở đơn để xem tình trạng cấp vé."
                    ),
                    related_type: RelatedResourceType::Booking,
                    related_internal_id: booking_id,
                    related_public_id: booking_public_id.to_string(),
                }
            } else {
                CreateNotificationCommand {
                    user_id,
                    notification_type: NotificationType::PaymentUpdate,
                    title: "Thanh toán chưa hoàn tất".to_owned(),
                    summary: "Thanh toán cho đơn của bạn chưa hoàn tất.".to_owned(),
                    details: "Thanh toán chưa hoàn tất. Ghế giữ cho đơn này đã được trả lại. Mở đơn để xem trạng thái hiện tại.".to_owned(),
                    related_type: RelatedResourceType::Booking,
                    related_internal_id: booking_id,
                    related_public_id: booking_public_id.to_string(),
                }
            };

            let res = self.create_notification_dedup(&cmd, now).await;
            if res.delivered {
                processed += 1;
            }
        }

        // 2. Ticket issuance outbox events -> E_TICKET notifications
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

        let ticket_events = sqlx::query(
            r#"
            SELECT id, aggregate_id
            FROM outbox_events
            WHERE event_type = 'EVT-TICKETS-ISSUED'
              AND status = 'PENDING'
              AND available_at <= $1
            ORDER BY id ASC
            LIMIT $2
            FOR UPDATE SKIP LOCKED
            "#,
        )
        .bind(now)
        .bind(batch_limit)
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

        for evt in ticket_events {
            let outbox_id: i64 = evt
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read outbox id"))?;
            let booking_id: i64 = evt
                .try_get("aggregate_id")
                .map_err(|_| ApiError::internal("Failed to read booking aggregate_id"))?;

            let ticket_rows = sqlx::query(
                r#"
                SELECT
                    b.user_id,
                    t.id AS ticket_id,
                    t.public_id AS ticket_public_id,
                    m.title AS movie_title,
                    r.name AS room_name,
                    showtime_seat_label(sh.id, s.id) AS seat_label
                FROM tickets t
                JOIN booking_items bi ON bi.id = t.booking_item_id
                JOIN bookings b ON b.id = bi.booking_id
                JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                JOIN showtimes sh ON sh.id = ss.showtime_id
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                JOIN seats s ON s.id = ss.seat_id
                WHERE b.id = $1
                ORDER BY t.id ASC
                "#,
            )
            .bind(booking_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            for trow in ticket_rows {
                let user_id: i64 = trow
                    .try_get("user_id")
                    .map_err(|_| ApiError::internal("Failed to read user_id"))?;
                let ticket_id: i64 = trow
                    .try_get("ticket_id")
                    .map_err(|_| ApiError::internal("Failed to read ticket_id"))?;
                let ticket_public_id: Uuid = trow
                    .try_get("ticket_public_id")
                    .map_err(|_| ApiError::internal("Failed to read ticket_public_id"))?;
                let movie_title: String = trow
                    .try_get("movie_title")
                    .map_err(|_| ApiError::internal("Failed to read movie_title"))?;
                let room_name: String = trow
                    .try_get("room_name")
                    .map_err(|_| ApiError::internal("Failed to read room_name"))?;
                let seat_label: String = trow
                    .try_get("seat_label")
                    .map_err(|_| ApiError::internal("Failed to read seat_label"))?;

                let cmd = CreateNotificationCommand {
                    user_id,
                    notification_type: NotificationType::ETicket,
                    title: format!("Vé điện tử đã sẵn sàng: {movie_title}"),
                    summary: format!("Ghế {seat_label}, {room_name}."),
                    details: format!(
                        "Ghế {seat_label}, {room_name}. Mở vé để xem mã QR và thông tin chi tiết."
                    ),
                    related_type: RelatedResourceType::Ticket,
                    related_internal_id: ticket_id,
                    related_public_id: ticket_public_id.to_string(),
                };

                insert_notification_with_outbox_tx(&mut tx, &cmd, now)
                    .await
                    .map_err(|_| {
                        ApiError::service_unavailable("Failed to persist e-ticket notification")
                    })?;
            }

            sqlx::query(
                r#"
                UPDATE outbox_events
                SET status = 'DONE', attempts = attempts + 1
                WHERE id = $1
                "#,
            )
            .bind(outbox_id)
            .execute(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to mark outbox event done"))?;

            processed += 1;
        }

        tx.commit()
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to commit notification events"))?;

        Ok(processed)
    }
}

async fn insert_notification_with_outbox_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    cmd: &CreateNotificationCommand,
    now: DateTime<Utc>,
) -> Result<(bool, Uuid), sqlx::Error> {
    let lock_key = format!(
        "notif:{}:{}:{}:{}",
        cmd.user_id,
        cmd.notification_type.as_str(),
        cmd.related_type.as_str(),
        cmd.related_internal_id
    );
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(&lock_key)
        .execute(&mut **tx)
        .await?;

    let existing: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT public_id
        FROM notifications
        WHERE user_id = $1
          AND type = $2
          AND related_type = $3
          AND related_id = $4
        LIMIT 1
        "#,
    )
    .bind(cmd.user_id)
    .bind(cmd.notification_type.as_str())
    .bind(cmd.related_type.as_str())
    .bind(cmd.related_internal_id)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some(existing_id) = existing {
        return Ok((true, existing_id));
    }

    let public_id = Uuid::new_v4();
    let notif_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO notifications (
            public_id, user_id, type, title, summary, details,
            related_type, related_id, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id
        "#,
    )
    .bind(public_id)
    .bind(cmd.user_id)
    .bind(cmd.notification_type.as_str())
    .bind(fit_notification_text(&cmd.title, 160))
    .bind(fit_notification_text(&cmd.summary, 500))
    .bind(fit_notification_text(&cmd.details, 2000))
    .bind(cmd.related_type.as_str())
    .bind(cmd.related_internal_id)
    .bind(now)
    .fetch_one(&mut **tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, available_at, created_at)
        VALUES ('NOTIFICATION', $1, 'EVT-NOTIFICATION-CREATED', jsonb_build_object('notificationId', $2), $3, $3)
        "#,
    )
    .bind(notif_id)
    .bind(public_id.to_string())
    .bind(now)
    .execute(&mut **tx)
    .await?;

    Ok((false, public_id))
}

impl NotificationStore for PgNotificationStore {
    fn list_notifications<'a>(
        &'a self,
        owner_user_id: i64,
        read_filter: Option<bool>,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<NotificationPage, ApiError>> {
        Box::pin(async move {
            let fetch_limit = i64::from(limit) + 1;
            let cursor_ts = cursor.map(|c| c.ts);
            let cursor_id = cursor.map(|c| c.id);

            // One statement keeps the page and total on the same snapshot. An empty
            // filtered page still returns the owner's count in a single null-item row.
            let rows = sqlx::query(
                r#"
                WITH page AS (
                SELECT
                    n.id,
                    n.public_id,
                    n.type,
                    n.title,
                    n.summary,
                    n.details,
                    n.related_type,
                    n.related_id,
                    n.created_at,
                    n.read_at,
                    CASE n.related_type
                        WHEN 'BOOKING'   THEN (SELECT public_id::text FROM bookings   WHERE id = n.related_id)
                        WHEN 'TICKET'    THEN (SELECT public_id::text FROM tickets    WHERE id = n.related_id)
                        WHEN 'MOVIE'     THEN (SELECT public_id::text FROM movies     WHERE id = n.related_id)
                        WHEN 'SHOWTIME'  THEN (SELECT public_id::text FROM showtimes  WHERE id = n.related_id)
                        WHEN 'PROMOTION' THEN (SELECT public_id::text FROM promotions WHERE id = n.related_id)
                    END AS related_public_id,
                    CASE n.related_type
                        WHEN 'BOOKING' THEN (SELECT status FROM bookings WHERE id = n.related_id)
                        WHEN 'TICKET'  THEN (
                            SELECT b.status
                            FROM tickets t
                            JOIN booking_items bi ON bi.id = t.booking_item_id
                            JOIN bookings b ON b.id = bi.booking_id
                            WHERE t.id = n.related_id
                        )
                    END AS current_booking_status,
                    CASE n.related_type
                        WHEN 'TICKET' THEN (SELECT status FROM tickets WHERE id = n.related_id)
                    END AS current_ticket_status,
                    CASE n.related_type
                        WHEN 'SHOWTIME' THEN (
                            SELECT CASE WHEN status IN ('ACTIVE', 'CANCELLED', 'COMPLETED') THEN status END
                            FROM showtimes WHERE id = n.related_id
                        )
                        WHEN 'TICKET' THEN (
                            SELECT CASE WHEN sh.status IN ('ACTIVE', 'CANCELLED', 'COMPLETED') THEN sh.status END
                            FROM tickets t
                            JOIN booking_items bi ON bi.id = t.booking_item_id
                            JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                            JOIN showtimes sh ON sh.id = ss.showtime_id
                            WHERE t.id = n.related_id
                        )
                    END AS current_showtime_status
                FROM notifications n
                WHERE n.user_id = $1
                  AND ($2::boolean IS NULL OR ($2 = TRUE AND n.read_at IS NOT NULL) OR ($2 = FALSE AND n.read_at IS NULL))
                  AND ($3::timestamptz IS NULL OR (n.created_at, n.id) < ($3, $4))
                ORDER BY n.created_at DESC, n.id DESC
                LIMIT $5
                ), unread AS (
                    SELECT count(*) AS unread_count
                    FROM notifications
                    WHERE user_id = $1 AND read_at IS NULL
                )
                SELECT page.*, unread.unread_count
                FROM unread LEFT JOIN page ON TRUE
                ORDER BY page.created_at DESC, page.id DESC
                "#,
            )
            .bind(owner_user_id)
            .bind(read_filter)
            .bind(cursor_ts)
            .bind(cursor_id)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let unread_count = rows
                .first()
                .ok_or_else(|| ApiError::internal("Missing notification count"))?
                .try_get("unread_count")
                .map_err(|_| ApiError::internal("Failed to read notification count"))?;
            let has_more = rows.len() > limit as usize;
            let take = rows.len().min(limit as usize);
            let mut items = Vec::with_capacity(take);
            let mut last_key = None;

            for row in rows.into_iter().take(take) {
                let id: Option<i64> = row
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read notification id"))?;
                let Some(id) = id else {
                    break;
                };
                let created_at: DateTime<Utc> = row
                    .try_get("created_at")
                    .map_err(|_| ApiError::internal("Failed to read created_at"))?;
                last_key = Some((created_at, id));
                items.push(map_notification_row(&row)?);
            }

            let next_cursor = if has_more {
                if let Some((ts, id)) = last_key {
                    Some(CursorToken::new(scope_parts, ts, id).encode()?)
                } else {
                    None
                }
            } else {
                None
            };

            Ok(NotificationPage {
                items,
                next_cursor,
                unread_count,
            })
        })
    }

    fn get_notification<'a>(
        &'a self,
        owner_user_id: i64,
        notification_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<NotificationDto>, ApiError>> {
        Box::pin(async move {
            let Ok(uuid) = Uuid::parse_str(notification_id) else {
                return Ok(None);
            };

            let row = sqlx::query(
                r#"
                SELECT
                    n.id,
                    n.public_id,
                    n.type,
                    n.title,
                    n.summary,
                    n.details,
                    n.related_type,
                    n.related_id,
                    n.created_at,
                    n.read_at,
                    CASE n.related_type
                        WHEN 'BOOKING'   THEN (SELECT public_id::text FROM bookings   WHERE id = n.related_id)
                        WHEN 'TICKET'    THEN (SELECT public_id::text FROM tickets    WHERE id = n.related_id)
                        WHEN 'MOVIE'     THEN (SELECT public_id::text FROM movies     WHERE id = n.related_id)
                        WHEN 'SHOWTIME'  THEN (SELECT public_id::text FROM showtimes  WHERE id = n.related_id)
                        WHEN 'PROMOTION' THEN (SELECT public_id::text FROM promotions WHERE id = n.related_id)
                    END AS related_public_id,
                    CASE n.related_type
                        WHEN 'BOOKING' THEN (SELECT status FROM bookings WHERE id = n.related_id)
                        WHEN 'TICKET'  THEN (
                            SELECT b.status
                            FROM tickets t
                            JOIN booking_items bi ON bi.id = t.booking_item_id
                            JOIN bookings b ON b.id = bi.booking_id
                            WHERE t.id = n.related_id
                        )
                    END AS current_booking_status,
                    CASE n.related_type
                        WHEN 'TICKET' THEN (SELECT status FROM tickets WHERE id = n.related_id)
                    END AS current_ticket_status,
                    CASE n.related_type
                        WHEN 'SHOWTIME' THEN (
                            SELECT CASE WHEN status IN ('ACTIVE', 'CANCELLED', 'COMPLETED') THEN status END
                            FROM showtimes WHERE id = n.related_id
                        )
                        WHEN 'TICKET' THEN (
                            SELECT CASE WHEN sh.status IN ('ACTIVE', 'CANCELLED', 'COMPLETED') THEN sh.status END
                            FROM tickets t
                            JOIN booking_items bi ON bi.id = t.booking_item_id
                            JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                            JOIN showtimes sh ON sh.id = ss.showtime_id
                            WHERE t.id = n.related_id
                        )
                    END AS current_showtime_status
                FROM notifications n
                WHERE n.public_id = $1
                  AND n.user_id = $2
                "#,
            )
            .bind(uuid)
            .bind(owner_user_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            row.as_ref().map(map_notification_row).transpose()
        })
    }

    fn mark_notification_read<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        notification_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<NotificationDto>, ApiError>> {
        Box::pin(async move {
            let Ok(uuid) = Uuid::parse_str(notification_id) else {
                return Err(ApiError::not_found("Notification not found"));
            };

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let scope = actor.public_id.to_string();
            if let Some(replayed) = check_idempotency_replay::<NotificationDto>(
                &mut tx,
                &scope,
                "markNotificationRead",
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

            // Idempotent first readAt: COALESCE preserves the first read timestamp.
            let updated = sqlx::query(
                r#"
                UPDATE notifications
                SET read_at = COALESCE(read_at, $3)
                WHERE public_id = $1 AND user_id = $2
                RETURNING id
                "#,
            )
            .bind(uuid)
            .bind(actor.user_id)
            .bind(now)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to mark notification read"))?;

            let Some(updated_row) = updated else {
                return Err(ApiError::not_found("Notification not found"));
            };
            let notification_id: i64 = updated_row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read notification id"))?;

            let row = sqlx::query(
                r#"
                SELECT
                    n.id,
                    n.public_id,
                    n.type,
                    n.title,
                    n.summary,
                    n.details,
                    n.related_type,
                    n.related_id,
                    n.created_at,
                    n.read_at,
                    CASE n.related_type
                        WHEN 'BOOKING'   THEN (SELECT public_id::text FROM bookings   WHERE id = n.related_id)
                        WHEN 'TICKET'    THEN (SELECT public_id::text FROM tickets    WHERE id = n.related_id)
                        WHEN 'MOVIE'     THEN (SELECT public_id::text FROM movies     WHERE id = n.related_id)
                        WHEN 'SHOWTIME'  THEN (SELECT public_id::text FROM showtimes  WHERE id = n.related_id)
                        WHEN 'PROMOTION' THEN (SELECT public_id::text FROM promotions WHERE id = n.related_id)
                    END AS related_public_id,
                    CASE n.related_type
                        WHEN 'BOOKING' THEN (SELECT status FROM bookings WHERE id = n.related_id)
                        WHEN 'TICKET'  THEN (
                            SELECT b.status
                            FROM tickets t
                            JOIN booking_items bi ON bi.id = t.booking_item_id
                            JOIN bookings b ON b.id = bi.booking_id
                            WHERE t.id = n.related_id
                        )
                    END AS current_booking_status,
                    CASE n.related_type
                        WHEN 'TICKET' THEN (SELECT status FROM tickets WHERE id = n.related_id)
                    END AS current_ticket_status,
                    CASE n.related_type
                        WHEN 'SHOWTIME' THEN (
                            SELECT CASE WHEN status IN ('ACTIVE', 'CANCELLED', 'COMPLETED') THEN status END
                            FROM showtimes WHERE id = n.related_id
                        )
                        WHEN 'TICKET' THEN (
                            SELECT CASE WHEN sh.status IN ('ACTIVE', 'CANCELLED', 'COMPLETED') THEN sh.status END
                            FROM tickets t
                            JOIN booking_items bi ON bi.id = t.booking_item_id
                            JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                            JOIN showtimes sh ON sh.id = ss.showtime_id
                            WHERE t.id = n.related_id
                        )
                    END AS current_showtime_status
                FROM notifications n
                WHERE n.public_id = $1 AND n.user_id = $2
                "#,
            )
            .bind(uuid)
            .bind(actor.user_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to reload notification"))?;

            let dto = map_notification_row(&row)?;

            store_idempotency_record(
                &mut tx,
                &scope,
                "markNotificationRead",
                idempotency_key,
                request_hash,
                200,
                &dto,
                "NOTIFICATION",
                notification_id,
                now,
            )
            .await?;

            tx.commit().await.map_err(|_| {
                ApiError::service_unavailable("Failed to commit markNotificationRead")
            })?;

            Ok(WriteOutcome::Committed(dto))
        })
    }

    fn create_notification_dedup<'a>(
        &'a self,
        cmd: &'a CreateNotificationCommand,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, NotificationDispatchResult> {
        Box::pin(async move {
            let result: Result<NotificationDispatchResult, sqlx::Error> = async {
                let mut tx = self.pool.begin().await?;
                let (deduplicated, public_id) =
                    insert_notification_with_outbox_tx(&mut tx, cmd, now).await?;
                tx.commit().await?;

                Ok(NotificationDispatchResult {
                    delivered: true,
                    deduplicated,
                    notification_id: Some(public_id.to_string()),
                    isolated_error: None,
                })
            }
            .await;

            match result {
                Ok(ok) => ok,
                Err(_) => NotificationDispatchResult {
                    delivered: false,
                    deduplicated: false,
                    notification_id: None,
                    isolated_error: Some(
                        "Notification storage failed; core transaction isolated".to_owned(),
                    ),
                },
            }
        })
    }
}

fn map_notification_row(row: &sqlx::postgres::PgRow) -> Result<NotificationDto, ApiError> {
    let public_id: Uuid = row
        .try_get("public_id")
        .map_err(|_| ApiError::internal("Failed to read notification public_id"))?;
    let type_str: String = row
        .try_get("type")
        .map_err(|_| ApiError::internal("Failed to read notification type"))?;
    let related_type_str: String = row
        .try_get("related_type")
        .map_err(|_| ApiError::internal("Failed to read related_type"))?;
    let related_internal_id: i64 = row
        .try_get("related_id")
        .map_err(|_| ApiError::internal("Failed to read related_id"))?;
    let related_public_id: Option<String> = row
        .try_get("related_public_id")
        .map_err(|_| ApiError::internal("Failed to read related_public_id"))?;

    let notification_type = NotificationType::parse_db(&type_str)
        .ok_or_else(|| ApiError::internal("Stored notification type is invalid"))?;
    let related_type = RelatedResourceType::parse_db(&related_type_str)
        .ok_or_else(|| ApiError::internal("Stored related_type is invalid"))?;

    let ticket_status_opt: Option<String> = row
        .try_get("current_ticket_status")
        .map_err(|_| ApiError::internal("Failed to read current_ticket_status"))?;
    let current_ticket_status = ticket_status_opt
        .as_deref()
        .and_then(TicketStatus::parse_db);

    Ok(NotificationDto {
        id: public_id.to_string(),
        notification_type,
        title: row
            .try_get("title")
            .map_err(|_| ApiError::internal("Failed to read title"))?,
        summary: row
            .try_get("summary")
            .map_err(|_| ApiError::internal("Failed to read summary"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| ApiError::internal("Failed to read created_at"))?,
        read_at: row
            .try_get("read_at")
            .map_err(|_| ApiError::internal("Failed to read read_at"))?,
        related_type,
        // Graceful fallback if linked resource is unavailable so detail/read stays consistent.
        related_id: related_public_id.unwrap_or_else(|| format!("ref_{related_internal_id}")),
        current_booking_status: row
            .try_get("current_booking_status")
            .map_err(|_| ApiError::internal("Failed to read current_booking_status"))?,
        current_ticket_status,
        current_showtime_status: row
            .try_get("current_showtime_status")
            .map_err(|_| ApiError::internal("Failed to read current_showtime_status"))?,
        details: row
            .try_get("details")
            .map_err(|_| ApiError::internal("Failed to read details"))?,
    })
}

/// In-memory store for deterministic UC16 tests (`SC-U16-B01/B02/A02`, `SC-X-NOTIFICATION-ISOLATION`).
#[derive(Debug, Clone)]
pub struct InMemoryNotificationRecord {
    pub internal_id: i64,
    pub owner_user_id: i64,
    pub related_internal_id: i64,
    pub dto: NotificationDto,
}

#[derive(Debug, Default)]
struct InMemoryNotificationState {
    next_id: i64,
    items: Vec<InMemoryNotificationRecord>,
    idempotency: HashMap<(String, String), (String, NotificationDto)>,
    fail_delivery: bool,
}

#[derive(Debug, Default, Clone)]
pub struct InMemoryNotificationStore {
    inner: Arc<Mutex<InMemoryNotificationState>>,
}

impl InMemoryNotificationStore {
    pub fn new(initial: Vec<InMemoryNotificationRecord>) -> Self {
        let next_id = initial.iter().map(|r| r.internal_id).max().unwrap_or(0) + 1;
        Self {
            inner: Arc::new(Mutex::new(InMemoryNotificationState {
                next_id,
                items: initial,
                idempotency: HashMap::new(),
                fail_delivery: false,
            })),
        }
    }

    pub fn set_fail_delivery(&self, fail: bool) {
        self.inner
            .lock()
            .expect("InMemoryNotificationStore lock poisoned")
            .fail_delivery = fail;
    }

    pub fn count(&self) -> usize {
        self.inner
            .lock()
            .expect("InMemoryNotificationStore lock poisoned")
            .items
            .len()
    }
}

impl NotificationStore for InMemoryNotificationStore {
    fn list_notifications<'a>(
        &'a self,
        owner_user_id: i64,
        read_filter: Option<bool>,
        limit: u32,
        cursor: Option<&'a CursorToken>,
        scope_parts: &'a [&'a str],
    ) -> BoxFuture<'a, Result<NotificationPage, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let owned = guard
                .items
                .iter()
                .filter(|r| r.owner_user_id == owner_user_id);
            let unread_count = owned.clone().filter(|r| r.dto.read_at.is_none()).count() as i64;
            let mut filtered: Vec<InMemoryNotificationRecord> = owned
                .filter(|r| match read_filter {
                    None => true,
                    Some(true) => r.dto.read_at.is_some(),
                    Some(false) => r.dto.read_at.is_none(),
                })
                .filter(|r| cursor.is_none_or(|c| (r.dto.created_at, r.internal_id) < (c.ts, c.id)))
                .cloned()
                .collect();

            filtered.sort_by_key(|r| std::cmp::Reverse((r.dto.created_at, r.internal_id)));

            let has_more = filtered.len() > limit as usize;
            let take = filtered.len().min(limit as usize);
            let page_rows = &filtered[..take];
            let items = page_rows.iter().map(|r| r.dto.clone()).collect();

            let next_cursor = if has_more {
                page_rows.last().map(|r| {
                    CursorToken::new(scope_parts, r.dto.created_at, r.internal_id).encode()
                })
            } else {
                None
            }
            .transpose()?;

            Ok(NotificationPage {
                items,
                next_cursor,
                unread_count,
            })
        })
    }

    fn get_notification<'a>(
        &'a self,
        owner_user_id: i64,
        notification_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<NotificationDto>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            Ok(guard
                .items
                .iter()
                .find(|r| r.owner_user_id == owner_user_id && r.dto.id == notification_id)
                .map(|r| r.dto.clone()))
        })
    }

    fn mark_notification_read<'a>(
        &'a self,
        actor: &'a AuthenticatedActor,
        notification_id: &'a str,
        idempotency_key: &'a str,
        request_hash: &'a str,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<WriteOutcome<NotificationDto>, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let idem_key = (actor.public_id.to_string(), idempotency_key.to_owned());
            if let Some((stored_hash, stored_dto)) = guard.idempotency.get(&idem_key) {
                if stored_hash != request_hash {
                    return Err(ApiError::conflict(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request",
                    ));
                }
                return Ok(WriteOutcome::Replayed(stored_dto.clone()));
            }

            let Some(rec) = guard
                .items
                .iter_mut()
                .find(|r| r.owner_user_id == actor.user_id && r.dto.id == notification_id)
            else {
                return Err(ApiError::not_found("Notification not found"));
            };

            // Preserve first readAt on repeat mark-read calls.
            if rec.dto.read_at.is_none() {
                rec.dto.read_at = Some(now);
            }
            let dto = rec.dto.clone();

            guard
                .idempotency
                .insert(idem_key, (request_hash.to_owned(), dto.clone()));

            Ok(WriteOutcome::Committed(dto))
        })
    }

    fn create_notification_dedup<'a>(
        &'a self,
        cmd: &'a CreateNotificationCommand,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, NotificationDispatchResult> {
        Box::pin(async move {
            let mut guard = match self.inner.lock() {
                Ok(g) => g,
                Err(_) => {
                    return NotificationDispatchResult {
                        delivered: false,
                        deduplicated: false,
                        notification_id: None,
                        isolated_error: Some("Store lock poisoned".to_owned()),
                    };
                }
            };

            if guard.fail_delivery {
                return NotificationDispatchResult {
                    delivered: false,
                    deduplicated: false,
                    notification_id: None,
                    isolated_error: Some("Simulated notification delivery outage".to_owned()),
                };
            }

            if let Some(existing) = guard.items.iter().find(|r| {
                r.owner_user_id == cmd.user_id
                    && r.dto.notification_type == cmd.notification_type
                    && r.dto.related_type == cmd.related_type
                    && r.related_internal_id == cmd.related_internal_id
            }) {
                return NotificationDispatchResult {
                    delivered: true,
                    deduplicated: true,
                    notification_id: Some(existing.dto.id.clone()),
                    isolated_error: None,
                };
            }

            let internal_id = guard.next_id;
            guard.next_id += 1;
            let id = format!("ntf_{}", Uuid::new_v4().simple());
            let dto = NotificationDto {
                id: id.clone(),
                notification_type: cmd.notification_type,
                title: cmd.title.clone(),
                summary: cmd.summary.clone(),
                created_at: now,
                read_at: None,
                related_type: cmd.related_type,
                related_id: cmd.related_public_id.clone(),
                current_booking_status: None,
                current_ticket_status: None,
                current_showtime_status: None,
                details: cmd.details.clone(),
            };

            guard.items.push(InMemoryNotificationRecord {
                internal_id,
                owner_user_id: cmd.user_id,
                related_internal_id: cmd.related_internal_id,
                dto,
            });

            NotificationDispatchResult {
                delivered: true,
                deduplicated: false,
                notification_id: Some(id),
                isolated_error: None,
            }
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/me/notifications", get(list_notifications))
        .route("/me/notifications/{notificationId}", get(get_notification))
        .route(
            "/me/notifications/{notificationId}/read",
            put(mark_notification_read),
        )
}

async fn list_notifications(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    ValidatedQuery(query): ValidatedQuery<NotificationListQuery>,
) -> Result<Json<NotificationPage>, ApiError> {
    let limit = parse_page_limit(query.limit)?;
    let user_scope = format!("user={}", actor.user_id);
    let read_scope = format!(
        "read={}",
        query.read.map(|b| b.to_string()).unwrap_or_default()
    );
    let scope_parts = [
        "listNotifications",
        user_scope.as_str(),
        read_scope.as_str(),
    ];

    let cursor = match &query.cursor {
        Some(raw) => Some(CursorToken::decode_for_scope(raw, &scope_parts)?),
        None => None,
    };

    let page = state
        .notifications
        .list_notifications(
            actor.user_id,
            query.read,
            limit,
            cursor.as_ref(),
            &scope_parts,
        )
        .await?;
    Ok(Json(page))
}

async fn get_notification(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(notification_id): Path<String>,
) -> Result<Json<NotificationDto>, ApiError> {
    if !is_valid_opaque_id(&notification_id) {
        return Err(ApiError::not_found("Notification not found"));
    }

    let Some(notif) = state
        .notifications
        .get_notification(actor.user_id, &notification_id)
        .await?
    else {
        return Err(ApiError::not_found("Notification not found"));
    };

    Ok(Json(notif))
}

async fn mark_notification_read(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(notification_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let idempotency_key = extract_idempotency_key(&headers)?;
    if !is_valid_opaque_id(&notification_id) {
        return Err(ApiError::not_found("Notification not found"));
    }

    let mut hasher = Sha256::new();
    hasher.update(b"PUT:/api/v1/me/notifications/");
    hasher.update(notification_id.as_bytes());
    hasher.update(b"/read");
    let hash = hex::encode(hasher.finalize());
    let now = state.clock.now();

    match state
        .notifications
        .mark_notification_read(&actor, &notification_id, idempotency_key, &hash, now)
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
