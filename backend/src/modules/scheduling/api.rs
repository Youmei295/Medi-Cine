use crate::{
    bootstrap::AppState,
    http::{
        extract::ValidatedQuery,
        pagination::{CursorToken, Page, parse_page_limit},
        v1_error::ApiError,
    },
    modules::identity::{Actor, Policy, digest},
    shared::admin::*,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/showtimes", get(public_list))
        .route("/showtimes/{id}", get(public_get))
        .route("/admin/showtimes", get(admin_list).post(create))
        .route("/admin/showtimes/{id}", get(admin_get).patch(update))
        .route("/admin/showtimes/{id}/cancellation-impact", get(impact))
        .route(
            "/admin/showtimes/{id}/cancellations",
            axum::routing::post(cancel),
        )
}

pub(crate) async fn showtime(
    db: &mut PgConnection,
    public: &str,
    admin: bool,
    now: DateTime<Utc>,
) -> Result<Value> {
    sqlx::query_scalar("SELECT body FROM (SELECT sh.id,sh.start_time,jsonb_build_object('id',sh.public_id,'version',sh.version,'movieId',m.public_id,'roomId',r.public_id,'roomName',r.name,'startsAt',to_char(sh.start_time AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),'endsAt',to_char(sh.end_time AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),'occupiedUntil',to_char(sh.occupied_until AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),'cleaningMinutes',sh.cleaning_minutes,'format',r.format,'layoutVersion',sh.layout_version,'pricingCategory',sh.pricing_category,'status',sh.status,'cancellationStatus',sh.cancellation_status) || CASE WHEN $2 THEN '{}'::jsonb ELSE jsonb_build_object('availableSeats',(SELECT count(*) FROM showtime_seats ss JOIN seats s ON s.id=ss.seat_id WHERE ss.showtime_id=sh.id AND s.is_active AND (ss.status='AVAILABLE' OR (ss.status='HELD' AND ss.held_until<=$3)))) END AS body FROM showtimes sh JOIN movies m ON m.id=sh.movie_id JOIN rooms r ON r.id=sh.room_id WHERE sh.public_id::text=$1 AND ($2 OR (sh.status='ACTIVE' AND sh.start_time>$3 AND r.status='ACTIVE' AND m.status<>'INACTIVE'))) x")
        .bind(public).bind(admin).bind(now).fetch_optional(db).await?.ok_or_else(||ApiError::new(axum::http::StatusCode::NOT_FOUND,"SHOWTIME_NOT_FOUND","Showtime not found"))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    limit: Option<i64>,
    cursor: Option<String>,
    movie_id: Option<String>,
    room_id: Option<String>,
    date: Option<String>,
    window_days: Option<i32>,
    format: Option<String>,
    status: Option<String>,
}
async fn list(s: AppState, f: Filter, admin: bool) -> Result<Json<Page<Value>>> {
    if f.window_days
        .is_some_and(|days| !admin || f.date.is_none() || !(1..=8).contains(&days))
        || f.date.as_deref().is_some_and(|d| {
            !NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok_and(|date| date.to_string() == d)
        })
        || f.format
            .as_deref()
            .is_some_and(|v| !["2D", "3D", "IMAX"].contains(&v))
        || f.status
            .as_deref()
            .is_some_and(|v| !admin || !["DRAFT", "ACTIVE", "CANCELLED", "COMPLETED"].contains(&v))
        || [&f.movie_id, &f.room_id].iter().any(|v| {
            v.as_deref()
                .is_some_and(|s| !crate::http::request_id::is_valid_opaque_id(s))
        })
    {
        return Err(ApiError::invalid_query("Invalid showtime filters"));
    }
    let scope = format!(
        "showtimes:{admin}:{:?}:{:?}:{:?}:{:?}:{:?}:{:?}",
        f.movie_id, f.room_id, f.date, f.format, f.status, f.window_days
    );
    let limit = parse_page_limit(f.limit)? as usize;
    let cursor = f
        .cursor
        .as_deref()
        .map(|c| CursorToken::decode_for_scope(c, &[&scope]))
        .transpose()?;
    let rows=sqlx::query("SELECT sh.id,sh.start_time,jsonb_build_object('id',sh.public_id,'version',sh.version,'movieId',m.public_id,'roomId',r.public_id,'roomName',r.name,'startsAt',to_char(sh.start_time AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),'endsAt',to_char(sh.end_time AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),'occupiedUntil',to_char(sh.occupied_until AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),'cleaningMinutes',sh.cleaning_minutes,'format',r.format,'layoutVersion',sh.layout_version,'pricingCategory',sh.pricing_category,'status',sh.status,'cancellationStatus',sh.cancellation_status) || CASE WHEN $1 THEN '{}'::jsonb ELSE jsonb_build_object('availableSeats',(SELECT count(*) FROM showtime_seats ss JOIN seats s ON s.id=ss.seat_id WHERE ss.showtime_id=sh.id AND s.is_active AND (ss.status='AVAILABLE' OR (ss.status='HELD' AND ss.held_until<=$2)))) END AS body FROM showtimes sh JOIN movies m ON m.id=sh.movie_id JOIN rooms r ON r.id=sh.room_id WHERE ($1 OR (sh.status='ACTIVE' AND sh.start_time>$2 AND m.status<>'INACTIVE' AND r.status='ACTIVE')) AND ($3::text IS NULL OR m.public_id::text=$3) AND ($4::text IS NULL OR r.public_id::text=$4) AND ($5::text IS NULL OR CASE WHEN $11::integer IS NULL THEN
        (sh.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text=$5
      ELSE sh.occupied_until > ($5::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND sh.start_time < (($5::date + $11)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      END) AND ($6::text IS NULL OR r.format=$6) AND ($7::text IS NULL OR sh.status=$7) AND ($8::timestamptz IS NULL OR (sh.start_time,sh.id)>($8,$9)) ORDER BY sh.start_time,sh.id LIMIT $10")
        .bind(admin).bind((s.now)()).bind(f.movie_id).bind(f.room_id).bind(f.date).bind(f.format).bind(f.status).bind(cursor.as_ref().map(|c|c.ts)).bind(cursor.as_ref().map(|c|c.id)).bind((limit+1) as i64).bind(f.window_days).fetch_all(&s.pool).await?;
    let more = rows.len() > limit;
    let rows = &rows[..rows.len().min(limit)];
    let next = if more {
        let r = rows.last().unwrap();
        Some(CursorToken::new(&[&scope], r.get("start_time"), r.get("id")).encode()?)
    } else {
        None
    };
    Ok(Json(Page::new(
        rows.iter().map(|r| r.get("body")).collect(),
        next,
    )))
}
async fn public_list(
    State(s): State<AppState>,
    ValidatedQuery(f): ValidatedQuery<Filter>,
) -> Result<Json<Page<Value>>> {
    list(s, f, false).await
}
async fn cleaning_minutes(db: &mut PgConnection) -> Result<Option<i32>> {
    let cleaning: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='cleaning_minutes'")
            .fetch_optional(&mut *db)
            .await?;
    Ok(cleaning
        .and_then(|v| v.as_i64())
        .filter(|v| (0..=180).contains(v))
        .map(|v| v as i32))
}
async fn admin_list(
    State(s): State<AppState>,
    a: Actor,
    ValidatedQuery(f): ValidatedQuery<Filter>,
) -> Result<Json<Value>> {
    a.authorize(Policy::Admin, "listAdminShowtimes", "all")
        .await?;
    let cleaning = cleaning_minutes(&mut *s.pool.acquire().await?).await?;
    let now = (s.now)();
    let Json(page) = list(s, f, true).await?;
    Ok(Json(json!({
        "items": page.items, "nextCursor": page.next_cursor,
        "cleaningMinutes": cleaning, "serverTime": now
    })))
}
async fn public_get(State(s): State<AppState>, Path(p): Path<String>) -> Result<Json<Value>> {
    Ok(Json(
        showtime(&mut *s.pool.acquire().await?, &p, false, (s.now)()).await?,
    ))
}
async fn admin_get(
    State(s): State<AppState>,
    a: Actor,
    Path(p): Path<String>,
) -> Result<Json<Value>> {
    a.authorize(Policy::Admin, "getAdminShowtime", &p).await?;
    Ok(Json(
        showtime(&mut *s.pool.acquire().await?, &p, true, (s.now)()).await?,
    ))
}
async fn create(
    State(s): State<AppState>,
    a: Actor,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    command(s, a, h, b, None).await
}
async fn update(
    State(s): State<AppState>,
    a: Actor,
    Path(p): Path<String>,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    command(s, a, h, b, Some(p)).await
}
async fn command(
    s: AppState,
    a: Actor,
    h: HeaderMap,
    b: Value,
    public: Option<String>,
) -> Result<Reply> {
    let op = if public.is_some() {
        "updateShowtime"
    } else {
        "createShowtime"
    };
    a.authorize(Policy::Admin, op, public.as_deref().unwrap_or("new"))
        .await?;
    validate(
        if public.is_some() {
            "ShowtimeUpdate"
        } else {
            "ShowtimeInput"
        },
        &b,
    )?;
    let mut c = Command::begin(
        &s.pool,
        &h,
        &a.user().id,
        op,
        public.as_deref().unwrap_or("/admin/showtimes"),
        &b,
        (s.now)(),
    )
    .await?;
    if let Some(r) = c.take_replay()? {
        return Ok(r);
    }
    let result = save(&mut c.tx, a.user_id(), public.as_deref(), &b, (s.now)())
        .await
        .map(|v| Reply::new(if public.is_some() { 200 } else { 201 }, v));
    c.finish(result).await
}
async fn save(
    db: &mut PgConnection,
    actor: i64,
    public: Option<&str>,
    b: &Value,
    now: DateTime<Utc>,
) -> Result<Value> {
    sqlx::query("SELECT pg_advisory_xact_lock(600709)")
        .execute(&mut *db)
        .await?;
    let mut value = if let Some(p) = public {
        showtime(db, p, true, now).await?
    } else {
        b.clone()
    };
    let original = value.clone();
    for (k, v) in b.as_object().unwrap() {
        if k != "expectedVersion" {
            value[k] = v.clone();
        }
    }
    let movie = sqlx::query(
        "SELECT id,duration_min,status,supported_formats FROM movies WHERE public_id=$1 FOR SHARE",
    )
    .bind(
        id(value["movieId"].as_str().unwrap())
            .map_err(|_| ApiError::unprocessable("INVALID_REFERENCE", "Unknown movie", vec![]))?,
    )
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| ApiError::unprocessable("INVALID_REFERENCE", "Unknown movie", vec![]))?;
    let room = sqlx::query(
        "SELECT id,format,status,layout_version FROM rooms WHERE public_id=$1 FOR UPDATE",
    )
    .bind(
        id(value["roomId"].as_str().unwrap())
            .map_err(|_| ApiError::unprocessable("INVALID_REFERENCE", "Unknown room", vec![]))?,
    )
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| ApiError::unprocessable("INVALID_REFERENCE", "Unknown room", vec![]))?;
    let mid: i64 = movie.get("id");
    let rid: i64 = room.get("id");
    let layout_version: i32 = room.get("layout_version");
    let mut layout_changed = false;
    let old = if let Some(public) = public {
        let row =
            sqlx::query("SELECT id,version,status,room_id,layout_version FROM showtimes WHERE public_id=$1 FOR UPDATE")
                .bind(id(public)?)
                .fetch_one(&mut *db)
                .await?;
        if ["CANCELLED", "COMPLETED"].contains(&row.get::<String, _>("status").as_str()) {
            return Err(conflict("SHOWTIME_TERMINAL"));
        }
        if b["expectedVersion"].as_i64() != Some(row.get::<i32, _>("version") as i64) {
            return Err(ApiError::version_conflict(row.get("version")));
        }
        let effective = ["movieId", "roomId", "startsAt", "pricingCategory"]
            .iter()
            .any(|k| {
                if *k == "startsAt" {
                    DateTime::parse_from_rfc3339(value[k].as_str().unwrap()).ok()
                        != DateTime::parse_from_rfc3339(original[k].as_str().unwrap()).ok()
                } else {
                    value[k] != original[k]
                }
            });
        if effective {
            let reserved:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM showtime_seats WHERE showtime_id=$1 AND status IN ('HELD','SOLD'))").bind(row.get::<i64,_>("id")).fetch_one(&mut *db).await?;
            if reserved {
                return Err(conflict("SHOWTIME_HAS_RESERVATIONS"));
            }
        } else if value["status"] == original["status"] {
            return showtime(db, public, true, now).await;
        }
        layout_changed = row.get::<i64, _>("room_id") != rid
            || row.get::<i32, _>("layout_version") != layout_version;
        Some(row.get::<i64, _>("id"))
    } else {
        None
    };
    let starts = DateTime::parse_from_rfc3339(value["startsAt"].as_str().unwrap())
        .map_err(|_| invalid("startsAt"))?
        .with_timezone(&Utc);
    if starts <= now
        || movie.get::<String, _>("status") == "INACTIVE"
        || room.get::<String, _>("status") != "ACTIVE"
        || !movie
            .get::<Vec<String>, _>("supported_formats")
            .contains(&room.get::<String, _>("format"))
    {
        return Err(invalid("movieId/roomId/startsAt"));
    }
    let cleaning = cleaning_minutes(db).await?.ok_or_else(|| {
        ApiError::unprocessable(
            "CLEANING_INTERVAL_UNCONFIGURED",
            "Configure cleaning interval",
            vec![],
        )
    })?;
    let missing_price:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM seats s WHERE s.room_id=$1 AND s.is_active AND s.retired_at IS NULL AND NOT EXISTS(SELECT 1 FROM price_rules p WHERE p.seat_type_id=s.seat_type_id AND p.category=$2))").bind(rid).bind(value["pricingCategory"].as_str().unwrap()).fetch_one(&mut *db).await?;
    let capacity: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM seats WHERE room_id=$1 AND is_active AND retired_at IS NULL",
    )
    .bind(rid)
    .fetch_one(&mut *db)
    .await?;
    if missing_price || capacity == 0 {
        return Err(invalid("pricingCategory/layout"));
    }
    // A coming-soon movie may have no announced length yet; it cannot be scheduled until it does.
    let length = movie
        .get::<Option<i32>, _>("duration_min")
        .ok_or_else(|| invalid("movieId"))?;
    let ends = starts + Duration::minutes(length as i64);
    let occupied = ends + Duration::minutes(cleaning as i64);
    let overlap:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM showtimes WHERE room_id=$1 AND status<>'CANCELLED' AND ($2::bigint IS NULL OR id<>$2) AND tstzrange(start_time,occupied_until) && tstzrange($3,$4))").bind(rid).bind(old).bind(starts).bind(occupied).fetch_one(&mut *db).await?;
    if overlap {
        return Err(conflict("SCHEDULE_OVERLAP"));
    }
    let sh: i64 = if let Some(sh) = old {
        sqlx::query("UPDATE showtimes SET movie_id=$1,room_id=$2,start_time=$3,end_time=$4,occupied_until=$5,cleaning_minutes=$6,layout_version=$7,capacity_snapshot=$8,pricing_category=$9,status=$10,version=version+1,inventory_version=inventory_version+1 WHERE id=$11")
            .bind(mid).bind(rid).bind(starts).bind(ends).bind(occupied).bind(cleaning).bind(layout_version).bind(capacity as i32).bind(value["pricingCategory"].as_str().unwrap()).bind(value["status"].as_str().unwrap()).bind(sh).execute(&mut *db).await?;
        sh
    } else {
        sqlx::query_scalar("INSERT INTO showtimes(movie_id,room_id,start_time,end_time,occupied_until,cleaning_minutes,layout_version,capacity_snapshot,pricing_category,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id")
            .bind(mid).bind(rid).bind(starts).bind(ends).bind(occupied).bind(cleaning).bind(layout_version).bind(capacity as i32).bind(value["pricingCategory"].as_str().unwrap()).bind(value["status"].as_str().unwrap()).fetch_one(&mut *db).await?
    };
    if value["status"] == "ACTIVE" {
        sqlx::query("DELETE FROM showtime_seats ss WHERE showtime_id=$1
                    AND NOT EXISTS(SELECT 1 FROM booking_items bi WHERE bi.showtime_seat_id=ss.id)
                    AND NOT EXISTS(SELECT 1 FROM seat_hold_selections selected WHERE selected.showtime_seat_id=ss.id)").bind(sh).execute(&mut *db).await?;
        sqlx::query("INSERT INTO showtime_seats(showtime_id,seat_id) SELECT $1,id FROM seats WHERE room_id=$2 AND is_active AND retired_at IS NULL ON CONFLICT(showtime_id,seat_id) DO NOTHING").bind(sh).bind(rid).execute(&mut *db).await?;
    }
    if layout_changed {
        crate::realtime::inventory::append_layout_change(db, sh, now).await?;
    }
    let public: Uuid = sqlx::query_scalar("SELECT public_id FROM showtimes WHERE id=$1")
        .bind(sh)
        .fetch_one(&mut *db)
        .await?;
    let result = showtime(db, &public.to_string(), true, now).await?;
    audit(
        db,
        actor,
        "SHOWTIME",
        sh,
        if old.is_some() {
            "updateShowtime"
        } else {
            "createShowtime"
        },
        &result,
    )
    .await?;
    Ok(result)
}
pub(crate) async fn counts(db: &mut PgConnection, sh: i64) -> Result<Value> {
    Ok(sqlx::query_scalar("SELECT jsonb_build_object('affectedBookings',(SELECT count(*) FROM bookings b JOIN seat_holds h ON h.id=b.hold_id WHERE h.showtime_id=$1 AND b.status IN ('PENDING','SUCCESS')),'heldSeats',(SELECT count(*) FROM showtime_seats WHERE showtime_id=$1 AND status='HELD'),'soldTickets',(SELECT count(*) FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id WHERE ss.showtime_id=$1 AND ss.status='SOLD'))").bind(sh).fetch_one(db).await?)
}
async fn impact(State(s): State<AppState>, a: Actor, Path(p): Path<String>) -> Result<Json<Value>> {
    a.authorize(Policy::CancelShowtime, "getCancellationImpact", &p)
        .await?;
    let mut tx = s.pool.begin().await?;
    let row = sqlx::query(
        "SELECT id,version,inventory_version,status FROM showtimes WHERE public_id=$1 FOR UPDATE",
    )
    .bind(id(&p)?)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Showtime not found"))?;
    if row.get::<String, _>("status") == "CANCELLED" {
        return Err(conflict("SHOWTIME_ALREADY_CANCELLED"));
    }
    let sh: i64 = row.get("id");
    let count = counts(&mut tx, sh).await?;
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let expiry = (s.now)() + Duration::minutes(5);
    sqlx::query("INSERT INTO cancellation_impacts(token_hash,actor_id,showtime_id,version,inventory_version,counts,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(digest(&token)).bind(a.user_id()).bind(sh).bind(row.get::<i32,_>("version")).bind(row.get::<i64,_>("inventory_version")).bind(&count).bind(expiry).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"showtimeId":p,"version":row.get::<i32,_>("version"),"affectedBookings":count["affectedBookings"],"heldSeats":count["heldSeats"],"soldTickets":count["soldTickets"],"impactToken":token,"expiresAt":expiry}),
    ))
}
async fn cancel(
    State(s): State<AppState>,
    a: Actor,
    Path(p): Path<String>,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    a.authorize(Policy::CancelShowtime, "cancelShowtime", &p)
        .await?;
    validate("CancelShowtimeInput", &b)?;
    let mut c = Command::begin(
        &s.pool,
        &h,
        &a.user().id,
        "cancelShowtime",
        &p,
        &b,
        (s.now)(),
    )
    .await?;
    if let Some(r) = c.take_replay()? {
        return Ok(r);
    }
    let result=async{
        let row=sqlx::query("SELECT id,version,inventory_version,status FROM showtimes WHERE public_id=$1 FOR UPDATE").bind(id(&p)?).fetch_optional(&mut *c.tx).await?.ok_or_else(||ApiError::not_found("Showtime not found"))?;
        let sh:i64=row.get("id");let status:String=row.get("status");if status=="COMPLETED"{return Err(conflict("SHOWTIME_COMPLETED"));}
        if status=="CANCELLED"{return Err(conflict("VERSION_CONFLICT"));}
        if b["expectedVersion"].as_i64()!=Some(row.get::<i32,_>("version") as i64){return Err(ApiError::version_conflict(row.get("version")));}
        let count=counts(&mut c.tx,sh).await?;
        let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM cancellation_impacts WHERE token_hash=$1 AND actor_id=$2 AND showtime_id=$3 AND version=$4 AND inventory_version=$5 AND counts=$6 AND expires_at>$7)").bind(digest(b["impactToken"].as_str().unwrap())).bind(a.user_id()).bind(sh).bind(row.get::<i32,_>("version")).bind(row.get::<i64,_>("inventory_version")).bind(count).bind((s.now)()).fetch_one(&mut *c.tx).await?;
        if !valid{return Err(conflict("CANCELLATION_IMPACT_STALE"));}
        sqlx::query("UPDATE showtimes SET status='CANCELLED',cancellation_status='PROCESSING',cancellation_reason=$1,cancelled_at=$2,cancelled_by=$3,version=version+1,inventory_version=inventory_version+1 WHERE id=$4").bind(b["reason"].as_str().unwrap()).bind((s.now)()).bind(a.user_id()).bind(sh).execute(&mut *c.tx).await?;
        sqlx::query("INSERT INTO outbox_events(aggregate_type,aggregate_id,event_type,payload,available_at,created_at) VALUES('SHOWTIME',$1,'SHOWTIME_CANCEL',jsonb_build_object('actorId',$2::bigint),$3,$3),('SHOWTIME',$1,'showtime_closed',jsonb_build_object('reason','CANCELLED'),$3,$3)").bind(sh).bind(a.user_id()).bind((s.now)()).execute(&mut *c.tx).await?;
        let result=showtime(&mut c.tx,&p,true,(s.now)()).await?;audit(&mut c.tx,a.user_id(),"SHOWTIME",sh,"cancelShowtime",&result).await?;Ok(Reply::new(202,result))
    }.await;
    c.finish(result).await
}
