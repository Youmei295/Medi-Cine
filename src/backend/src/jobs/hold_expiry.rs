//! JOB-HOLD-EXPIRY processes one showtime per transaction.
use chrono::{DateTime, Utc};
use sqlx::PgPool;

use crate::{http::v1::reservations::hold, http::v1_error::ApiError};

pub async fn run_once(pool: &PgPool, now: DateTime<Utc>) -> Result<bool, ApiError> {
    let mut tx = pool.begin().await?;
    let showtime: Option<i64> = sqlx::query_scalar(
        "SELECT st.id FROM showtimes st
         WHERE st.status <> 'CANCELLED' AND EXISTS (
             SELECT FROM seat_holds h
             WHERE h.showtime_id = st.id AND h.status = 'ACTIVE' AND h.expires_at <= $1
         )
         ORDER BY st.id LIMIT 1 FOR UPDATE SKIP LOCKED",
    )
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(showtime) = showtime else {
        return Ok(false);
    };
    let expired = hold::expire_showtime(&mut tx, showtime, now).await?;
    tx.commit().await?;
    Ok(expired)
}
