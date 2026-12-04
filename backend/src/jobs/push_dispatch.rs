//! Durable Web Push fan-out (`EVT-NOTIFICATION-CREATED`) and per-device delivery (`JOB-PUSH-DISPATCH`).

use std::error::Error;

use chrono::{DateTime, Duration, Utc};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::{
        notifications::{NotificationType, RelatedResourceType},
        push::{
            MAX_PUSH_DISPATCH_ATTEMPTS, PushPayload, compute_retry_backoff_seconds,
            validate_push_endpoint,
        },
    },
    infrastructure::messaging::push::{PushDeliveryOutcome, PushTransport},
};

pub async fn run_once(
    pool: &PgPool,
    transport: Option<&dyn PushTransport>,
    allowed_hosts: &[String],
    now: DateTime<Utc>,
) -> Result<bool, Box<dyn Error + Send + Sync>> {
    if fanout_one_event(pool, now).await? {
        return Ok(true);
    }
    deliver_one_dispatch(pool, transport, allowed_hosts, now).await
}

async fn fanout_one_event(
    pool: &PgPool,
    now: DateTime<Utc>,
) -> Result<bool, Box<dyn Error + Send + Sync>> {
    let mut tx = pool.begin().await?;
    let event = sqlx::query(
        r#"
        SELECT id, aggregate_id
        FROM outbox_events
        WHERE event_type = 'EVT-NOTIFICATION-CREATED'
          AND status IN ('PENDING', 'FAILED')
          AND available_at <= $1
        ORDER BY id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
        "#,
    )
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(event) = event else {
        return Ok(false);
    };

    let outbox_id: i64 = event.try_get("id")?;
    let notification_id: i64 = event.try_get("aggregate_id")?;

    if !is_push_enabled(&mut tx).await? {
        mark_outbox_done(&mut tx, outbox_id, now).await?;
        tx.commit().await?;
        return Ok(true);
    }

    let notification = sqlx::query(
        r#"
        SELECT id, user_id, type, related_type, related_id
        FROM notifications
        WHERE id = $1
        "#,
    )
    .bind(notification_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(notification) = notification else {
        mark_outbox_done(&mut tx, outbox_id, now).await?;
        tx.commit().await?;
        return Ok(true);
    };

    let user_id: i64 = notification.try_get("user_id")?;
    let notif_type: String = notification.try_get("type")?;
    let related_type: String = notification.try_get("related_type")?;
    let related_id: i64 = notification.try_get("related_id")?;

    let eligible = if notif_type == "SHOWTIME_REMINDER" && related_type == "TICKET" {
        is_ticket_reminder_eligible(&mut tx, related_id, now).await?
    } else {
        true
    };

    if eligible {
        sqlx::query(
            r#"
            INSERT INTO push_dispatches (
                notification_id, subscription_id, status, max_attempts,
                next_attempt_at, created_at, updated_at
            )
            SELECT $1, ps.id, 'QUEUED', $2, $3, $3, $3
            FROM push_subscriptions ps
            WHERE ps.user_id = $4
              AND ps.active = TRUE
            ON CONFLICT (notification_id, subscription_id) DO NOTHING
            "#,
        )
        .bind(notification_id)
        .bind(MAX_PUSH_DISPATCH_ATTEMPTS)
        .bind(now)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    }

    mark_outbox_done(&mut tx, outbox_id, now).await?;
    tx.commit().await?;
    Ok(true)
}

async fn deliver_one_dispatch(
    pool: &PgPool,
    transport: Option<&dyn PushTransport>,
    allowed_hosts: &[String],
    now: DateTime<Utc>,
) -> Result<bool, Box<dyn Error + Send + Sync>> {
    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        r#"
        SELECT
            pd.id AS dispatch_id,
            pd.subscription_id,
            pd.attempts,
            pd.max_attempts,
            ps.endpoint,
            ps.p256dh,
            ps.auth,
            ps.active AS subscription_active,
            n.public_id AS notification_public_id,
            n.type AS notification_type,
            n.title,
            n.summary,
            n.related_type,
            n.related_id AS related_internal_id,
            CASE n.related_type
                WHEN 'BOOKING'   THEN (SELECT public_id::text FROM bookings   WHERE id = n.related_id)
                WHEN 'TICKET'    THEN (SELECT public_id::text FROM tickets    WHERE id = n.related_id)
                WHEN 'MOVIE'     THEN (SELECT public_id::text FROM movies     WHERE id = n.related_id)
                WHEN 'SHOWTIME'  THEN (SELECT public_id::text FROM showtimes  WHERE id = n.related_id)
                WHEN 'PROMOTION' THEN (SELECT public_id::text FROM promotions WHERE id = n.related_id)
            END AS related_public_id
        FROM push_dispatches pd
        JOIN push_subscriptions ps ON ps.id = pd.subscription_id
        JOIN notifications n ON n.id = pd.notification_id
        WHERE pd.status IN ('QUEUED', 'RETRYING')
          AND pd.next_attempt_at <= $1
        ORDER BY pd.next_attempt_at ASC, pd.id ASC
        FOR UPDATE OF pd SKIP LOCKED
        LIMIT 1
        "#,
    )
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(row) = row else {
        return Ok(false);
    };

    let dispatch_id: i64 = row.try_get("dispatch_id")?;
    let subscription_id: i64 = row.try_get("subscription_id")?;
    let attempts: i32 = row.try_get("attempts")?;
    let max_attempts: i32 = row.try_get("max_attempts")?;
    let endpoint: String = row.try_get("endpoint")?;
    let p256dh: String = row.try_get("p256dh")?;
    let auth: String = row.try_get("auth")?;
    let subscription_active: bool = row.try_get("subscription_active")?;
    let notification_public_id: Uuid = row.try_get("notification_public_id")?;
    let notification_type_raw: String = row.try_get("notification_type")?;
    let title: String = row.try_get("title")?;
    let summary: String = row.try_get("summary")?;
    let related_type_raw: String = row.try_get("related_type")?;
    let related_internal_id: i64 = row.try_get("related_internal_id")?;
    let related_public_id: Option<String> = row.try_get("related_public_id")?;

    if !is_push_enabled(&mut tx).await? || !subscription_active {
        sqlx::query(
            r#"
            UPDATE push_dispatches
            SET status = 'SKIPPED', updated_at = $2
            WHERE id = $1
            "#,
        )
        .bind(dispatch_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(true);
    }

    let Some(transport) = transport else {
        let next_attempts = attempts + 1;
        let (status, next_attempt_at) = if next_attempts >= max_attempts {
            ("FAILED", now)
        } else {
            (
                "RETRYING",
                now + Duration::seconds(compute_retry_backoff_seconds(next_attempts)),
            )
        };
        sqlx::query(
            r#"
            UPDATE push_dispatches
            SET attempts = $2,
                status = $3,
                next_attempt_at = $4,
                last_error = 'PUSH_CONFIGURATION_UNAVAILABLE',
                updated_at = $5
            WHERE id = $1
            "#,
        )
        .bind(dispatch_id)
        .bind(next_attempts)
        .bind(status)
        .bind(next_attempt_at)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(true);
    };

    if validate_push_endpoint(&endpoint, allowed_hosts).is_err() {
        sqlx::query(
            r#"
            UPDATE push_dispatches
            SET status = 'FAILED',
                attempts = attempts + 1,
                last_error = 'Endpoint rejected by egress allowlist',
                updated_at = $2
            WHERE id = $1
            "#,
        )
        .bind(dispatch_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(true);
    }

    let (Some(notification_type), Some(related_type)) = (
        NotificationType::parse_db(&notification_type_raw),
        RelatedResourceType::parse_db(&related_type_raw),
    ) else {
        sqlx::query(
            r#"
            UPDATE push_dispatches
            SET status = 'FAILED',
                attempts = attempts + 1,
                last_error = 'Invalid notification metadata',
                updated_at = $2
            WHERE id = $1
            "#,
        )
        .bind(dispatch_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(true);
    };

    let leased_attempts = attempts + 1;
    let lease_until = now + Duration::seconds(30);
    sqlx::query(
        r#"
        UPDATE push_dispatches
        SET attempts = $2,
            next_attempt_at = $3,
            updated_at = $4
        WHERE id = $1
        "#,
    )
    .bind(dispatch_id)
    .bind(leased_attempts)
    .bind(lease_until)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let payload = PushPayload {
        notification_id: notification_public_id.to_string(),
        notification_type,
        title,
        summary,
        related_type,
        related_id: related_public_id.unwrap_or_else(|| format!("ref_{related_internal_id}")),
    };

    let outcome = transport.send(&endpoint, &p256dh, &auth, &payload).await;

    let mut finish_tx = pool.begin().await?;
    match outcome {
        PushDeliveryOutcome::Submitted { status_code } => {
            sqlx::query(
                r#"
                UPDATE push_dispatches
                SET status = 'SUBMITTED',
                    submitted_at = $2,
                    last_http_status = $3,
                    last_error = NULL,
                    updated_at = $2
                WHERE id = $1
                "#,
            )
            .bind(dispatch_id)
            .bind(now)
            .bind(i32::from(status_code))
            .execute(&mut *finish_tx)
            .await?;
        }
        PushDeliveryOutcome::StaleEndpoint { status_code } => {
            let reason = format!("Push endpoint returned HTTP {status_code} and was deactivated");
            sqlx::query(
                "UPDATE push_subscriptions SET active = FALSE WHERE id = $1 AND endpoint = $2",
            )
            .bind(subscription_id)
            .bind(&endpoint)
            .execute(&mut *finish_tx)
            .await?;
            sqlx::query(
                r#"
                UPDATE push_dispatches
                SET status = 'STALE_DEACTIVATED',
                    last_http_status = $2,
                    last_error = $3,
                    updated_at = $4
                WHERE id = $1
                "#,
            )
            .bind(dispatch_id)
            .bind(i32::from(status_code))
            .bind(truncate_error(&reason))
            .bind(now)
            .execute(&mut *finish_tx)
            .await?;
        }
        PushDeliveryOutcome::TransientFailure {
            status_code,
            reason,
        } => {
            let (status, next_attempt_at) = if leased_attempts >= max_attempts {
                ("FAILED", now)
            } else {
                (
                    "RETRYING",
                    now + Duration::seconds(compute_retry_backoff_seconds(leased_attempts)),
                )
            };
            sqlx::query(
                r#"
                UPDATE push_dispatches
                SET status = $2,
                    next_attempt_at = $3,
                    last_http_status = $4,
                    last_error = $5,
                    updated_at = $6
                WHERE id = $1
                "#,
            )
            .bind(dispatch_id)
            .bind(status)
            .bind(next_attempt_at)
            .bind(status_code.map(i32::from))
            .bind(truncate_error(&reason))
            .bind(now)
            .execute(&mut *finish_tx)
            .await?;
        }
        PushDeliveryOutcome::PermanentFailure {
            status_code,
            reason,
        } => {
            sqlx::query(
                r#"
                UPDATE push_dispatches
                SET status = 'FAILED',
                    last_http_status = $2,
                    last_error = $3,
                    updated_at = $4
                WHERE id = $1
                "#,
            )
            .bind(dispatch_id)
            .bind(i32::from(status_code))
            .bind(truncate_error(&reason))
            .bind(now)
            .execute(&mut *finish_tx)
            .await?;
        }
    }
    finish_tx.commit().await?;

    Ok(true)
}

async fn is_push_enabled(db: &mut PgConnection) -> Result<bool, sqlx::Error> {
    let val: Option<serde_json::Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key = 'push_enabled'")
            .fetch_optional(&mut *db)
            .await?;
    Ok(val == Some(serde_json::Value::Bool(true)))
}

async fn mark_outbox_done(
    db: &mut PgConnection,
    outbox_id: i64,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        UPDATE outbox_events
        SET status = 'DONE',
            attempts = attempts + 1,
            processed_at = $2,
            last_error = NULL
        WHERE id = $1
        "#,
    )
    .bind(outbox_id)
    .bind(now)
    .execute(&mut *db)
    .await?;
    Ok(())
}

async fn is_ticket_reminder_eligible(
    db: &mut PgConnection,
    ticket_id: i64,
    now: DateTime<Utc>,
) -> Result<bool, sqlx::Error> {
    let eligible: Option<bool> = sqlx::query_scalar(
        r#"
        SELECT (
            b.status = 'SUCCESS'
            AND t.status = 'UNUSED'
            AND sh.status = 'ACTIVE'
            AND sh.start_time > $2
        )
        FROM tickets t
        JOIN booking_items bi ON bi.id = t.booking_item_id
        JOIN bookings b ON b.id = bi.booking_id
        JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
        JOIN showtimes sh ON sh.id = ss.showtime_id
        WHERE t.id = $1
        "#,
    )
    .bind(ticket_id)
    .bind(now)
    .fetch_optional(&mut *db)
    .await?;
    Ok(eligible.unwrap_or(false))
}

fn truncate_error(raw: &str) -> String {
    raw.chars().take(300).collect()
}
