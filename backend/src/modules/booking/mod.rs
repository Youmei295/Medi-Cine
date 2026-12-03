//! Booking workflows.
use crate::{
    http::v1::reservations::hold,
    modules::payment::ensure_active_showtime,
    shared::admin::{Result, conflict, invalid},
};
use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

/// Authoritative all-or-nothing allocation used by integrations and race acceptance.
pub async fn acquire_hold(
    pool: &PgPool,
    user: i64,
    showtime: i64,
    seats: &[Uuid],
    now: DateTime<Utc>,
) -> Result<i64> {
    if seats.is_empty()
        || seats.iter().collect::<std::collections::HashSet<_>>().len() != seats.len()
    {
        return Err(invalid("seatIds"));
    }
    let mut tx = pool.begin().await?;
    ensure_active_showtime(&mut tx, showtime).await?;
    let future: bool = sqlx::query_scalar("SELECT start_time>$2 FROM showtimes WHERE id=$1")
        .bind(showtime)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
    if !future {
        return Err(conflict("SHOWTIME_CANCELLED"));
    }
    let (ttl,max):(serde_json::Value,serde_json::Value)=sqlx::query_as("SELECT (SELECT value FROM system_settings WHERE key='hold_ttl_seconds'),(SELECT value FROM system_settings WHERE key='max_seats_per_hold')").fetch_one(&mut *tx).await?;
    if seats.len() > max.as_u64().unwrap_or(0) as usize {
        return Err(invalid("seatIds"));
    }
    hold::expire_showtime(&mut tx, showtime, now).await?;
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM showtime_seats ss JOIN seats s ON s.id=ss.seat_id JOIN showtimes sh ON sh.id=ss.showtime_id WHERE ss.showtime_id=$1 AND s.public_id=ANY($2) AND ss.status='AVAILABLE' AND s.is_active AND s.retired_at IS NULL AND s.room_id=sh.room_id").bind(showtime).bind(seats).fetch_one(&mut *tx).await?;
    if count != seats.len() as i64 {
        return Err(conflict("SEAT_UNAVAILABLE"));
    }
    let expiry = now
        + Duration::seconds(
            ttl.as_i64()
                .filter(|v| *v > 0)
                .ok_or_else(|| invalid("holdTtlSeconds"))?,
        );
    let hold:i64=sqlx::query_scalar("INSERT INTO seat_holds(user_id,showtime_id,created_at,expires_at) VALUES($1,$2,$3,$4) RETURNING id").bind(user).bind(showtime).bind(now).bind(expiry).fetch_one(&mut *tx).await?;
    let changed: Vec<i64> = sqlx::query_scalar(
        "WITH acquired AS (
            UPDATE showtime_seats ss SET status='HELD',held_hold_id=$1,held_until=$2
            FROM seats s WHERE ss.seat_id=s.id AND ss.showtime_id=$3 AND s.public_id=ANY($4)
            RETURNING ss.id
         )
         INSERT INTO seat_hold_selections (hold_id, showtime_seat_id)
         SELECT $1, id FROM acquired RETURNING showtime_seat_id",
    )
    .bind(hold)
    .bind(expiry)
    .bind(showtime)
    .bind(seats)
    .fetch_all(&mut *tx)
    .await?;
    crate::realtime::inventory::append_changes(&mut tx, showtime, now, &changed).await?;
    tx.commit().await?;
    Ok(hold)
}
