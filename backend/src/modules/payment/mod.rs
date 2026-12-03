//! Payment workflows.
use crate::{
    jobs::cancellation::queue_refund,
    shared::admin::{Result, conflict},
};
use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::{PgPool, Row};
use uuid::Uuid;

/// Local fulfillment boundary for a collection already authenticated and correlated by
/// the provider adapter. Never call from a browser return or unverified payload.
/// No network/payment authenticity claim is made by this database coordinator.
pub async fn apply_verified_success(pool: &PgPool, public: Uuid, now: DateTime<Utc>) -> Result<()> {
    let mut tx = pool.begin().await?;
    let sh:i64=sqlx::query_scalar("SELECT h.showtime_id FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN seat_holds h ON h.id=b.hold_id WHERE p.public_id=$1").bind(public).fetch_one(&mut *tx).await?;
    let show = sqlx::query("SELECT status,cancelled_by FROM showtimes WHERE id=$1 FOR UPDATE")
        .bind(sh)
        .fetch_one(&mut *tx)
        .await?;
    let row=sqlx::query("SELECT p.id,p.status,p.provider_outcome,p.expires_at,b.id AS booking,b.status AS booking_status,h.id AS hold,h.expires_at AS hold_expiry FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN seat_holds h ON h.id=b.hold_id WHERE p.public_id=$1 FOR UPDATE OF p,b,h").bind(public).fetch_one(&mut *tx).await?;
    let pid: i64 = row.get("id");
    let booking: i64 = row.get("booking");
    let hold: i64 = row.get("hold");
    if row.get::<String, _>("provider_outcome") == "SUCCESS" {
        tx.commit().await?;
        return Ok(());
    }
    let live = show.get::<String, _>("status") == "ACTIVE"
        && row.get::<String, _>("status") == "PENDING"
        && row.get::<String, _>("booking_status") == "PENDING"
        && now < row.get::<DateTime<Utc>, _>("expires_at")
        && now < row.get::<DateTime<Utc>, _>("hold_expiry");
    let all_held:bool=sqlx::query_scalar("SELECT count(*)>0 AND bool_and(ss.status='HELD' AND ss.held_hold_id=$2 AND ss.held_until>$3) FROM booking_items bi JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id WHERE bi.booking_id=$1 AND bi.status='ACTIVE'").bind(booking).bind(hold).bind(now).fetch_one(&mut *tx).await?;
    let success = live && all_held;
    let cancelled = show.get::<String, _>("status") == "CANCELLED";
    let reason = if cancelled {
        "SHOWTIME_CANCELLED"
    } else {
        "PAYMENT_EXPIRED"
    };
    if success {
        sqlx::query("UPDATE showtime_seats SET status='SOLD',held_hold_id=NULL,held_until=NULL WHERE showtime_id=$1 AND held_hold_id=$2 AND status='HELD'").bind(sh).bind(hold).execute(&mut *tx).await?;
        sqlx::query("UPDATE seat_holds SET status='CONSUMED' WHERE id=$1")
            .bind(hold)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE bookings SET status='SUCCESS',ticket_issuance_status='PENDING' WHERE id=$1",
        )
        .bind(booking)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE payments SET status='SUCCESS',provider_outcome='SUCCESS',verification_status='VERIFIED',paid_at=$1 WHERE id=$2").bind(now).bind(pid).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO outbox_events(aggregate_type,aggregate_id,event_type,available_at,created_at) VALUES('BOOKING',$1,'ISSUE_TICKETS',$2,$2)").bind(booking).bind(now).execute(&mut *tx).await?;
    } else {
        sqlx::query("UPDATE showtime_seats SET status='AVAILABLE',held_hold_id=NULL,held_until=NULL WHERE showtime_id=$1 AND status='HELD' AND held_hold_id=$2").bind(sh).bind(hold).execute(&mut *tx).await?;
        sqlx::query("UPDATE seat_holds SET status='EXPIRED' WHERE id=$1 AND status='ACTIVE'")
            .bind(hold)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE booking_items SET status='RELEASED' WHERE booking_id=$1 AND NOT EXISTS(SELECT 1 FROM bookings WHERE id=$1 AND status='SUCCESS')").bind(booking).execute(&mut *tx).await?;
        sqlx::query("UPDATE bookings SET status=CASE WHEN status='PENDING' THEN 'EXPIRED' ELSE status END,resolution_status='REQUIRED',failure_reason=CASE WHEN status='PENDING' THEN $2 ELSE failure_reason END WHERE id=$1").bind(booking).bind(reason).execute(&mut *tx).await?;
        sqlx::query("UPDATE payments SET status=CASE WHEN status='PENDING' THEN 'EXPIRED' ELSE status END,provider_outcome='SUCCESS',verification_status='VERIFIED',paid_at=$1,reconciliation_status='REQUIRED',resolution_reason=$2 WHERE id=$3").bind(now).bind(reason).bind(pid).execute(&mut *tx).await?;
        queue_refund(&mut tx, pid, show.get("cancelled_by"), reason).await?;
    }
    sqlx::query("UPDATE showtimes SET inventory_version=inventory_version+1 WHERE id=$1")
        .bind(sh)
        .execute(&mut *tx)
        .await?;
    let bpublic: Uuid = sqlx::query_scalar("SELECT public_id FROM bookings WHERE id=$1")
        .bind(booking)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO payment_domain_events(event_type,aggregate_id,aggregate_version,occurred_at,correlation_id,payload) SELECT $1,$2,COALESCE(max(aggregate_version),0)+1,$3,$4,$5 FROM payment_domain_events WHERE aggregate_id=$2")
        .bind(if success{"EVT-PAYMENT-CONFIRMED"}else{"EVT-PAYMENT-FAILED"}).bind(public).bind(now).bind(crate::http::request_id::current_request_id()).bind(json!({"paymentId":public,"bookingId":bpublic,"reason":if success{None}else{Some(reason)}})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

/// Shared allocation fence for future hold/quote/booking entrypoints.
pub async fn ensure_active_showtime(db: &mut sqlx::PgConnection, showtime: i64) -> Result<()> {
    let status: String = sqlx::query_scalar("SELECT status FROM showtimes WHERE id=$1 FOR UPDATE")
        .bind(showtime)
        .fetch_one(db)
        .await?;
    if status != "ACTIVE" {
        return Err(conflict("SHOWTIME_CANCELLED"));
    }
    Ok(())
}
