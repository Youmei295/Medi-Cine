//! Restartable cancellation resolution. All local changes and completion commit together.
use crate::domain::notifications::fit_notification_text;
use crate::shared::admin::{Result, audit};
use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::{PgConnection, PgPool, Row};

pub async fn run_once(pool: &PgPool, now: DateTime<Utc>) -> Result<bool> {
    let mut tx = pool.begin().await?;
    let event=sqlx::query("SELECT id,aggregate_id FROM outbox_events WHERE event_type='SHOWTIME_CANCEL' AND status IN ('PENDING','FAILED') AND available_at<=$1 ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1").bind(now).fetch_optional(&mut *tx).await?;
    let Some(event) = event else {
        return Ok(false);
    };
    let sh: i64 = event.get("aggregate_id");
    let show = sqlx::query(
        "SELECT status,cancelled_by,cancellation_reason FROM showtimes WHERE id=$1 FOR UPDATE",
    )
    .bind(sh)
    .fetch_one(&mut *tx)
    .await?;
    if show.get::<String, _>("status") != "CANCELLED" {
        return Ok(false);
    }
    let actor: i64 = show.get("cancelled_by");
    sqlx::query("UPDATE bookings b SET status=CASE WHEN b.status='PENDING' THEN 'EXPIRED' ELSE b.status END,failure_reason=CASE WHEN b.status='PENDING' THEN 'SHOWTIME_CANCELLED' ELSE b.failure_reason END,resolution_status=CASE WHEN b.status='SUCCESS' THEN 'REQUIRED' ELSE b.resolution_status END FROM seat_holds h WHERE b.hold_id=h.id AND h.showtime_id=$1 AND b.status IN ('PENDING','SUCCESS')").bind(sh).execute(&mut *tx).await?;
    sqlx::query("UPDATE payments p SET status=CASE WHEN p.status='PENDING' THEN 'EXPIRED' ELSE p.status END,resolution_reason='SHOWTIME_CANCELLED' FROM bookings b JOIN seat_holds h ON h.id=b.hold_id WHERE p.booking_id=b.id AND h.showtime_id=$1").bind(sh).execute(&mut *tx).await?;
    let payments:Vec<i64>=sqlx::query_scalar("SELECT p.id FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN seat_holds h ON h.id=b.hold_id WHERE h.showtime_id=$1 AND p.provider_outcome='SUCCESS' AND p.verification_status='VERIFIED' ORDER BY p.id").bind(sh).fetch_all(&mut *tx).await?;
    for payment in payments {
        queue_refund(&mut tx, payment, Some(actor), "SHOWTIME_CANCELLED").await?;
    }
    sqlx::query("UPDATE booking_items bi SET status='RELEASED' FROM bookings b JOIN seat_holds h ON h.id=b.hold_id WHERE bi.booking_id=b.id AND h.showtime_id=$1 AND b.status<>'SUCCESS'").bind(sh).execute(&mut *tx).await?;
    let changed: Vec<i64> = sqlx::query_scalar("UPDATE showtime_seats SET status='AVAILABLE',held_hold_id=NULL,held_until=NULL WHERE showtime_id=$1 AND status='HELD' RETURNING id").bind(sh).fetch_all(&mut *tx).await?;
    crate::realtime::inventory::append_changes(&mut tx, sh, now, &changed).await?;
    sqlx::query("UPDATE seat_holds SET status='EXPIRED' WHERE showtime_id=$1 AND status='ACTIVE'")
        .bind(sh)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE tickets t SET status='CANCELLED' FROM booking_items bi JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id WHERE t.booking_item_id=bi.id AND ss.showtime_id=$1 AND t.status='UNUSED'").bind(sh).execute(&mut *tx).await?;
    let reason: Option<String> = show.get("cancellation_reason");
    let summary = "Suất chiếu của bạn đã bị huỷ.";
    let details = match reason.as_deref().map(str::trim) {
        Some(reason) if !reason.is_empty() => format!("{summary} Lý do: {reason}"),
        _ => summary.to_owned(),
    };
    sqlx::query(
        "WITH inserted AS (
            INSERT INTO notifications(user_id,type,title,summary,details,related_type,related_id)
            SELECT DISTINCT h.user_id,'SHOWTIME_CANCELLED',$2,$3,$4,'SHOWTIME',$1
            FROM seat_holds h WHERE h.showtime_id=$1
            ON CONFLICT DO NOTHING RETURNING id,public_id
        )
        INSERT INTO outbox_events(aggregate_type,aggregate_id,event_type,payload,available_at,created_at)
        SELECT 'NOTIFICATION',id,'EVT-NOTIFICATION-CREATED',jsonb_build_object('notificationId',public_id::text),$5,$5
        FROM inserted",
    )
    .bind(sh)
    .bind("Suất chiếu đã huỷ")
    .bind(summary)
    .bind(fit_notification_text(&details, 2000))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE showtimes SET cancellation_status='COMPLETED' WHERE id=$1")
        .bind(sh)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE outbox_events SET status='DONE',attempts=attempts+1,processed_at=$1,last_error=NULL WHERE id=$2").bind(now).bind(event.get::<i64,_>("id")).execute(&mut *tx).await?;
    audit(
        &mut tx,
        actor,
        "SHOWTIME",
        sh,
        "resolveCancellation",
        &json!({"status":"COMPLETED"}),
    )
    .await?;
    tx.commit().await?;
    Ok(true)
}
pub(crate) async fn queue_refund(
    db: &mut PgConnection,
    payment: i64,
    actor: Option<i64>,
    reason: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO refunds(payment_id,amount,reason,status,requested_by) SELECT id,amount-refunded_amount,$3,'AWAITING_APPROVAL',$2 FROM payments WHERE id=$1 AND amount>refunded_amount AND NOT EXISTS(SELECT 1 FROM refunds WHERE payment_id=$1 AND status IN ('AWAITING_APPROVAL','PENDING')) ON CONFLICT DO NOTHING").bind(payment).bind(actor).bind(reason).execute(&mut *db).await?;
    sqlx::query("UPDATE payments SET refund_status=CASE WHEN refunded_amount=amount THEN 'REFUNDED' WHEN EXISTS (SELECT FROM refunds WHERE payment_id=$1 AND status='PENDING') THEN 'PENDING' ELSE 'AWAITING_APPROVAL' END WHERE id=$1").bind(payment).execute(db).await?;
    Ok(())
}
