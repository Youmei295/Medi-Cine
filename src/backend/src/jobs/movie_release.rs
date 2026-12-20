//! JOB-MOVIE-RELEASE opens a coming-soon movie on its release day (UC07, UC01).
use chrono::{DateTime, Utc};
use sqlx::PgPool;

/// Moves movies whose Vietnam release day has come to NOW_SHOWING and returns how many moved.
/// Only a movie with an active showtime still to come opens: one that was postponed or has no
/// schedule yet stays as the administrator left it.
pub async fn run_once(pool: &PgPool, now: DateTime<Utc>) -> Result<u64, sqlx::Error> {
    let opened = sqlx::query(
        "UPDATE movies m SET status = 'NOW_SHOWING', version = version + 1
         WHERE m.status = 'COMING_SOON'
           AND m.release_date <= ($1 AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
           AND m.duration_min IS NOT NULL
           AND EXISTS (
               SELECT FROM showtimes st
               WHERE st.movie_id = m.id AND st.status = 'ACTIVE' AND st.start_time > $1
           )",
    )
    .bind(now)
    .execute(pool)
    .await?;
    Ok(opened.rows_affected())
}
