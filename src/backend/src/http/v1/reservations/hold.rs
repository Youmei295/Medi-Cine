use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};

use crate::{
    http::{
        auth::CustomerActor,
        v1_error::{ApiError, ErrorContext},
    },
    realtime::inventory::append_changes,
    state::AppState,
};

use super::{Mutation, RetryKey, database_error, input, payment, remaining, resource_id};

#[derive(FromRow)]
pub(super) struct Hold {
    pub id: i64,
    pub public_id: String,
    pub showtime_id: i64,
    pub status: String,
    pub expires_at: DateTime<Utc>,
}

pub(super) async fn owned(
    db: &mut PgConnection,
    id: &str,
    owner: i64,
    lock: bool,
) -> Result<Hold, ApiError> {
    resource_id(id)?;
    let hold: Hold = sqlx::query_as(
        "SELECT id, public_id::text, showtime_id, status, expires_at FROM seat_holds
         WHERE public_id::text = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(owner)
    .fetch_optional(&mut *db)
    .await
    .map_err(database_error)?
    .ok_or_else(|| ApiError::not_found("Hold not found"))?;
    if lock {
        lock_showtime(db, hold.showtime_id).await?;
        return sqlx::query_as(
            "SELECT id, public_id::text, showtime_id, status, expires_at FROM seat_holds WHERE id = $1",
        ).bind(hold.id).fetch_one(db).await.map_err(database_error);
    }
    Ok(hold)
}

pub(super) async fn lock_showtime(db: &mut PgConnection, id: i64) -> Result<String, ApiError> {
    // Serialize showtime writers while allowing UC15 to add promotion foreign keys.
    sqlx::query_scalar("SELECT status FROM showtimes WHERE id = $1 FOR NO KEY UPDATE")
        .bind(id)
        .fetch_one(db)
        .await
        .map_err(database_error)
}

pub(super) async fn finish(
    db: &mut PgConnection,
    hold: i64,
    showtime: i64,
    hold_status: &str,
    now: DateTime<Utc>,
) -> Result<(), ApiError> {
    sqlx::query("UPDATE seat_holds SET status = $2 WHERE id = $1 AND status = 'ACTIVE'")
        .bind(hold)
        .bind(hold_status)
        .execute(&mut *db)
        .await
        .map_err(database_error)?;
    let seat_status = if hold_status == "CONSUMED" {
        "SOLD"
    } else {
        "AVAILABLE"
    };
    let changed: Vec<i64> = sqlx::query_scalar(
        "UPDATE showtime_seats SET status = $2, held_hold_id = NULL, held_until = NULL
         WHERE held_hold_id = $1 AND status = 'HELD' RETURNING id",
    )
    .bind(hold)
    .bind(seat_status)
    .fetch_all(&mut *db)
    .await
    .map_err(database_error)?;
    append_changes(db, showtime, now, &changed)
        .await
        .map_err(database_error)?;
    Ok(())
}

pub(crate) async fn expire(
    db: &mut PgConnection,
    hold: i64,
    showtime: i64,
    now: DateTime<Utc>,
) -> Result<(), ApiError> {
    let booking: Option<i64> = sqlx::query_scalar(
        "UPDATE bookings SET status = 'EXPIRED', failure_reason = 'HOLD_EXPIRED'
         WHERE hold_id = $1 AND status = 'PENDING' RETURNING id",
    )
    .bind(hold)
    .fetch_optional(&mut *db)
    .await
    .map_err(database_error)?;
    if let Some(booking) = booking {
        sqlx::query("UPDATE booking_items SET status = 'RELEASED' WHERE booking_id = $1")
            .bind(booking)
            .execute(&mut *db)
            .await
            .map_err(database_error)?;
        let payment_id = sqlx::query_scalar(
            "UPDATE payments SET status = 'EXPIRED' WHERE booking_id = $1 AND status = 'PENDING' RETURNING id",
        )
        .bind(booking).fetch_optional(&mut *db).await.map_err(database_error)?;
        if let Some(payment_id) = payment_id {
            payment::record_event(db, payment_id, now, Some("HOLD_EXPIRED")).await?;
        }
    }
    finish(db, hold, showtime, "EXPIRED", now).await
}

/// Recheck deadlines after acquiring the showtime lock.
pub(crate) async fn expire_showtime(
    db: &mut PgConnection,
    showtime: i64,
    now: DateTime<Utc>,
) -> Result<bool, ApiError> {
    let expired: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM seat_holds
         WHERE showtime_id = $1 AND status = 'ACTIVE' AND expires_at <= $2 ORDER BY id",
    )
    .bind(showtime)
    .bind(now)
    .fetch_all(&mut *db)
    .await
    .map_err(database_error)?;
    for id in &expired {
        expire(db, *id, showtime, now).await?;
    }
    Ok(!expired.is_empty())
}

async fn view(db: &mut PgConnection, hold: &Hold, now: DateTime<Utc>) -> Result<Value, ApiError> {
    let (showtime_id, booking_id, seats): (String, Option<String>, Vec<String>) = sqlx::query_as(
        "SELECT st.public_id::text, b.public_id::text,
             ARRAY(SELECT s.public_id::text FROM seat_hold_selections selection
                JOIN showtime_seats ss ON ss.id = selection.showtime_seat_id
                JOIN seats s ON s.id = ss.seat_id WHERE selection.hold_id = $1
                ORDER BY s.row_index, s.col_index)
         FROM showtimes st LEFT JOIN bookings b ON b.hold_id = $1 WHERE st.id = $2",
    )
    .bind(hold.id)
    .bind(hold.showtime_id)
    .fetch_one(db)
    .await
    .map_err(database_error)?;
    let status = if hold.status == "ACTIVE" && now >= hold.expires_at {
        "EXPIRED"
    } else {
        &hold.status
    };
    Ok(
        json!({"id": hold.public_id, "showtimeId": showtime_id, "seatIds": seats,
        "status": status, "serverTime": now, "expiresAt": hold.expires_at,
        "remainingSeconds": if status == "ACTIVE" { remaining(now, hold.expires_at) } else { 0 },
        "bookingId": booking_id}),
    )
}

pub(super) async fn seat_map(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let not_found = || {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "SHOWTIME_NOT_FOUND",
            "Showtime not found",
        )
    };
    if !crate::http::request_id::is_valid_opaque_id(&id) {
        return Err(not_found());
    }
    let snapshot = sqlx::query_scalar(
        "SELECT jsonb_build_object('showtimeId', st.public_id, 'layoutVersion', st.layout_version,
            'rows', l.row_count, 'columns', l.column_count, 'screenPosition', 'FRONT_ROW_1',
            'streamEpoch', st.stream_epoch, 'version', st.inventory_version,
            'serverTime', to_char($2::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'currency', 'VND',
            'seats', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                    'seatId', layout.seat->'seatId', 'row', layout.seat->'row',
                    'number', layout.seat->'number', 'label', layout.seat->'label',
                    'type', layout.seat->'type', 'operationalStatus', layout.seat->'operationalStatus',
                    'state', CASE WHEN layout.seat->>'operationalStatus' <> 'ACTIVE' THEN NULL
                                  WHEN ss.status = 'HELD' AND ss.held_until <= $2 THEN 'AVAILABLE'
                                  ELSE COALESCE(ss.status, 'AVAILABLE') END,
                    'price', CASE WHEN layout.seat->>'operationalStatus' = 'ACTIVE' THEN pr.price END
                 ) ORDER BY layout.ordinal)
                 FROM jsonb_array_elements(l.seats_snapshot) WITH ORDINALITY layout(seat, ordinal)
                 LEFT JOIN seats s ON s.public_id::text = layout.seat->>'seatId' AND s.room_id = st.room_id
                 LEFT JOIN showtime_seats ss ON ss.showtime_id = st.id AND ss.seat_id = s.id
                 LEFT JOIN price_rules pr ON pr.seat_type_id = s.seat_type_id AND pr.category = st.pricing_category
            ), '[]'::jsonb))
         FROM showtimes st
         JOIN room_layout_versions l ON l.room_id = st.room_id AND l.layout_version = st.layout_version
         WHERE st.public_id::text = $1 AND st.status = 'ACTIVE'",
    ).bind(id).bind(state.clock.now()).fetch_optional(&state.pool).await.map_err(database_error)?
        .ok_or_else(not_found)?;
    Ok(Json(snapshot))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct HoldInput {
    showtime_id: String,
    seat_ids: Vec<String>,
}

pub(super) async fn create(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    headers: HeaderMap,
    body: Result<crate::http::extract::StrictJson<HoldInput>, ApiError>,
) -> Result<Mutation, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    let mut body = input(body)?;
    resource_id(&body.showtime_id)?;
    body.seat_ids.sort_unstable();
    if !(1..=20).contains(&body.seat_ids.len())
        || body.seat_ids.windows(2).any(|pair| pair[0] == pair[1])
        || body.seat_ids.iter().any(|id| resource_id(id).is_err())
    {
        return Err(ApiError::validation_error(
            "Select 1 to 20 distinct seat IDs",
            Vec::new(),
        ));
    }
    let retry = RetryKey::new(&headers, actor.user_id, "createHold", &body)?;
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    if let Some(result) = retry.check(&mut tx, state.clock.now()).await? {
        return Ok(result);
    }
    state
        .rate_limiters
        .check_seat_hold(actor.user_id, state.clock.now())?;
    let (showtime, status, starts): (i64, String, DateTime<Utc>) = sqlx::query_as(
        "SELECT id, status, start_time FROM showtimes WHERE public_id::text = $1 FOR UPDATE",
    )
    .bind(&body.showtime_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(database_error)?
    .ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "SHOWTIME_NOT_FOUND",
            "Showtime not found",
        )
    })?;
    let now = state.clock.now();
    if status != "ACTIVE" || now >= starts {
        return Err(ApiError::conflict(
            "SHOWTIME_CLOSED",
            "Showtime is unavailable",
        ));
    }
    let (ttl, max_seats, max_per_showtime, max_total_holds): (i32, i32, i32, i32) = sqlx::query_as(
        "SELECT COALESCE((SELECT value::text::integer FROM system_settings WHERE key = 'hold_ttl_seconds'), 600),
                COALESCE((SELECT value::text::integer FROM system_settings WHERE key = 'max_seats_per_hold'), 20),
                COALESCE((SELECT value::text::integer FROM system_settings WHERE key = 'max_active_holds_per_showtime_per_customer'), 1),
                COALESCE((SELECT value::text::integer FROM system_settings WHERE key = 'max_active_holds_per_customer'), 2)",
    ).fetch_one(&mut *tx).await.map_err(database_error)?;
    if body.seat_ids.len() > max_seats.clamp(1, 20) as usize {
        return Err(ApiError::unprocessable(
            "LIMIT_EXCEEDED",
            "Selection exceeds the configured limit",
            Vec::new(),
        ));
    }
    expire_showtime(&mut tx, showtime, now).await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("customer_holds:{}", actor.user_id))
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
    let (active_for_showtime, active_total): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE showtime_id = $2), count(*)
         FROM seat_holds
         WHERE user_id = $1 AND status = 'ACTIVE' AND expires_at > $3",
    )
    .bind(actor.user_id)
    .bind(showtime)
    .bind(now)
    .fetch_one(&mut *tx)
    .await
    .map_err(database_error)?;
    if active_for_showtime >= i64::from(max_per_showtime.max(1))
        || active_total >= i64::from(max_total_holds.max(1))
    {
        return Err(ApiError::unprocessable(
            "LIMIT_EXCEEDED",
            "Active seat hold limit reached for this account",
            Vec::new(),
        ));
    }
    let valid: Vec<(String, i64, String, bool)> = sqlx::query_as(
        "SELECT s.public_id::text, ss.id, ss.status, pr.id IS NOT NULL
         FROM showtimes st JOIN room_layout_versions l ON l.room_id = st.room_id AND l.layout_version = st.layout_version
         JOIN showtime_seats ss ON ss.showtime_id = st.id JOIN seats s ON s.id = ss.seat_id
         JOIN LATERAL jsonb_array_elements(l.seats_snapshot) layout(seat) ON layout.seat->>'seatId' = s.public_id::text
         LEFT JOIN price_rules pr ON pr.seat_type_id=s.seat_type_id AND pr.category=st.pricing_category
         WHERE st.id = $1 AND s.public_id::text = ANY($2) AND s.is_active AND s.retired_at IS NULL
           AND layout.seat->>'operationalStatus' = 'ACTIVE'",
    ).bind(showtime).bind(&body.seat_ids).fetch_all(&mut *tx).await.map_err(database_error)?;
    if valid.len() != body.seat_ids.len() {
        return Err(ApiError::validation_error(
            "Selection contains an unavailable seat configuration",
            Vec::new(),
        ));
    }
    let mut conflicts: Vec<_> = valid
        .iter()
        .filter(|(_, _, status, _)| status != "AVAILABLE")
        .map(|(id, _, _, _)| id.clone())
        .collect();
    if !conflicts.is_empty() {
        conflicts.sort_unstable();
        return Err(
            ApiError::conflict("SEAT_CONFLICT", "At least one seat is unavailable").with_context(
                ErrorContext {
                    conflicting_seat_ids: Some(conflicts),
                    ..Default::default()
                },
            ),
        );
    }
    if valid.iter().any(|(_, _, _, priced)| !priced) {
        return Err(ApiError::conflict(
            "PRICING_UNAVAILABLE",
            "A selected seat has no current price",
        ));
    }
    let deadline = (now + Duration::seconds(i64::from(ttl.clamp(1, 3600)))).min(starts);
    let hold: Hold = sqlx::query_as(
        "INSERT INTO seat_holds (user_id, showtime_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4) RETURNING id, public_id::text, showtime_id, status, expires_at",
    )
    .bind(actor.user_id)
    .bind(showtime)
    .bind(now)
    .bind(deadline)
    .fetch_one(&mut *tx)
    .await
    .map_err(database_error)?;
    let seat_rows: Vec<_> = valid.into_iter().map(|(_, row, _, _)| row).collect();
    let selected = sqlx::query(
        "WITH acquired AS (
           UPDATE showtime_seats SET status = 'HELD', held_hold_id = $1, held_until = $2
           WHERE id = ANY($3) AND status = 'AVAILABLE' RETURNING id
         )
         INSERT INTO seat_hold_selections (hold_id, showtime_seat_id) SELECT $1, id FROM acquired",
    )
    .bind(hold.id)
    .bind(deadline)
    .bind(&seat_rows)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?
    .rows_affected();
    if selected as usize != body.seat_ids.len() {
        return Err(ApiError::conflict(
            "SEAT_CONFLICT",
            "The selection changed before being acquired",
        ));
    }
    append_changes(&mut tx, showtime, now, &seat_rows)
        .await
        .map_err(database_error)?;
    let result = Mutation::new(StatusCode::CREATED, view(&mut tx, &hold, now).await?);
    retry.save(&mut tx, now, &result).await?;
    tx.commit().await.map_err(database_error)?;
    Ok(result)
}

pub(super) async fn read(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
    let hold = owned(&mut tx, &id, actor.user_id, false).await?;
    Ok(Json(view(&mut tx, &hold, state.clock.now()).await?))
}

pub(super) async fn release(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Mutation, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    let retry = RetryKey::new(&headers, actor.user_id, "releaseHold", &id)?;
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    if let Some(result) = retry.check(&mut tx, state.clock.now()).await? {
        return Ok(result);
    }
    let hold = owned(&mut tx, &id, actor.user_id, true).await?;
    let now = state.clock.now();
    let booked: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT FROM bookings WHERE hold_id = $1)")
            .bind(hold.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(database_error)?;
    if hold.status == "CONSUMED" {
        return Err(ApiError::conflict(
            "HOLD_CONSUMED",
            "The hold has been consumed",
        ));
    }
    if booked {
        return Err(ApiError::conflict(
            "HOLD_HAS_BOOKING",
            "The hold has an existing booking",
        ));
    }
    if hold.status == "EXPIRED" || (hold.status == "ACTIVE" && now >= hold.expires_at) {
        return Err(ApiError::conflict("HOLD_EXPIRED", "The hold has expired"));
    }
    if hold.status == "ACTIVE" {
        finish(&mut tx, hold.id, hold.showtime_id, "RELEASED", now).await?;
    }
    let result = Mutation::new(StatusCode::NO_CONTENT, Value::Null);
    retry.save(&mut tx, now, &result).await?;
    tx.commit().await.map_err(database_error)?;
    Ok(result)
}
