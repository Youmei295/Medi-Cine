use crate::{
    bootstrap::AppState,
    http::{
        extract::ValidatedQuery,
        pagination::{CursorToken, Page, parse_page_limit},
        v1_error::{ApiError, ErrorContext},
    },
    modules::identity::{Actor, Policy},
    shared::admin::*,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;
pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/rooms", get(list).post(create))
        .route("/admin/rooms/{id}", get(get_room).patch(update))
        .route("/admin/rooms/{id}/layout", axum::routing::put(layout))
}
pub(crate) async fn room(
    db: &mut PgConnection,
    public: &str,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Value> {
    sqlx::query_scalar("SELECT jsonb_build_object('id',r.public_id,'version',r.version,'name',r.name,'format',r.format,'operationalStatus',r.status,
        'hasActiveShowtimes',EXISTS(SELECT 1 FROM showtimes WHERE room_id=r.id AND status='ACTIVE' AND occupied_until>$2),
        'rows',r.row_count,'columns',r.column_count,'seats',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.public_id,'row',s.row_index,'number',s.col_index,'label',s.label,'type',t.name,'operationalStatus',CASE WHEN s.is_active THEN 'ACTIVE' ELSE 'OUT_OF_SERVICE' END) ORDER BY s.row_index,s.col_index) FROM seats s JOIN seat_types t ON t.id=s.seat_type_id WHERE s.room_id=r.id AND s.retired_at IS NULL),'[]'::jsonb)) FROM rooms r WHERE r.public_id=$1")
        .bind(id(public)?).bind(now).fetch_optional(db).await?.ok_or_else(||ApiError::not_found("Room not found"))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    limit: Option<i64>,
    cursor: Option<String>,
}
async fn list(
    State(s): State<AppState>,
    a: Actor,
    ValidatedQuery(f): ValidatedQuery<Filter>,
) -> Result<Json<Page<Value>>> {
    a.authorize(Policy::Admin, "listAdminRooms", "all").await?;
    let scope = format!("listAdminRooms:{}", a.user().id);
    let limit = parse_page_limit(f.limit)? as usize;
    let cursor = f
        .cursor
        .as_deref()
        .map(|c| CursorToken::decode_for_scope(c, &[&scope]))
        .transpose()?;
    let mut db = s.pool.acquire().await?;
    let rows=sqlx::query("SELECT public_id,id,created_at FROM rooms WHERE $1::timestamptz IS NULL OR (created_at,id)<($1,$2) ORDER BY created_at DESC,id DESC LIMIT $3")
        .bind(cursor.as_ref().map(|c|c.ts)).bind(cursor.as_ref().map(|c|c.id)).bind((limit+1) as i64).fetch_all(&mut *db).await?;
    let more = rows.len() > limit;
    let rows = &rows[..rows.len().min(limit)];
    let mut items = vec![];
    for r in rows {
        items.push(
            room(
                &mut db,
                &r.get::<Uuid, _>("public_id").to_string(),
                (s.now)(),
            )
            .await?,
        );
    }
    let next = if more {
        let r = rows.last().unwrap();
        Some(CursorToken::new(&[&scope], r.get("created_at"), r.get("id")).encode()?)
    } else {
        None
    };
    Ok(Json(Page::new(items, next)))
}
async fn get_room(
    State(s): State<AppState>,
    a: Actor,
    Path(public): Path<String>,
) -> Result<Json<Value>> {
    a.authorize(Policy::Admin, "getAdminRoom", &public).await?;
    Ok(Json(
        room(&mut *s.pool.acquire().await?, &public, (s.now)()).await?,
    ))
}
async fn create(
    State(s): State<AppState>,
    a: Actor,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    command(s, a, h, b, None, false).await
}
async fn update(
    State(s): State<AppState>,
    a: Actor,
    Path(public): Path<String>,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    command(s, a, h, b, Some(public), false).await
}
async fn layout(
    State(s): State<AppState>,
    a: Actor,
    Path(public): Path<String>,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    command(s, a, h, b, Some(public), true).await
}
async fn command(
    s: AppState,
    a: Actor,
    h: HeaderMap,
    b: Value,
    public: Option<String>,
    layout: bool,
) -> Result<Reply> {
    let op = if layout {
        "replaceRoomLayout"
    } else if public.is_some() {
        "updateRoom"
    } else {
        "createRoom"
    };
    a.authorize(Policy::Admin, op, public.as_deref().unwrap_or("new"))
        .await?;
    validate(
        if layout {
            "LayoutInput"
        } else if public.is_some() {
            "RoomUpdate"
        } else {
            "RoomInput"
        },
        &b,
    )?;
    let mut c = Command::begin(
        &s.pool,
        &h,
        &a.user().id,
        op,
        public.as_deref().unwrap_or("/admin/rooms"),
        &b,
        (s.now)(),
    )
    .await?;
    if let Some(r) = c.take_replay()? {
        return Ok(r);
    }
    let result = save(
        &mut c.tx,
        a.user_id(),
        public.as_deref(),
        &b,
        layout,
        (s.now)(),
    )
    .await
    .map(|v| Reply::new(if public.is_some() { 200 } else { 201 }, v));
    c.finish(result).await
}
async fn save(
    db: &mut PgConnection,
    actor: i64,
    public: Option<&str>,
    b: &Value,
    layout: bool,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Value> {
    sqlx::query("SELECT pg_advisory_xact_lock(600709)")
        .execute(&mut *db)
        .await?;
    let (rid, public, mut value) = if let Some(public) = public {
        let row = sqlx::query("SELECT id,version FROM rooms WHERE public_id=$1 FOR UPDATE")
            .bind(id(public)?)
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(|| ApiError::not_found("Room not found"))?;
        if b["expectedVersion"].as_i64() != Some(row.get::<i32, _>("version") as i64) {
            return Err(ApiError::version_conflict(row.get("version")));
        }
        (
            row.get::<i64, _>("id"),
            public.to_owned(),
            room(db, public, now).await?,
        )
    } else {
        formats(db, &b["format"]).await?;
        let row=sqlx::query("INSERT INTO rooms(name,format,row_count,column_count,created_at) VALUES($1,$2,$3,$4,$5) RETURNING id,public_id")
            .bind(b["name"].as_str().unwrap()).bind(b["format"].as_str().unwrap()).bind(b["rows"].as_i64().unwrap() as i32).bind(b["columns"].as_i64().unwrap() as i32).bind(now).fetch_one(&mut *db).await?;
        let rid: i64 = row.get("id");
        let public = row.get::<Uuid, _>("public_id").to_string();
        let mut seats = vec![];
        for r in 1..=b["rows"].as_i64().unwrap() {
            let row = if r <= 26 {
                char::from(b'A' + (r - 1) as u8).to_string()
            } else {
                format!("R{r}-")
            };
            for col in 1..=b["columns"].as_i64().unwrap() {
                seats.push(json!({"id":Uuid::new_v4(),"row":r,"number":col,"label":format!("{row}{col}"),"type":"REGULAR","operationalStatus":"ACTIVE"}));
            }
        }
        (
            rid,
            public,
            json!({"name":b["name"],"format":b["format"],"rows":b["rows"],"columns":b["columns"],"operationalStatus":"DRAFT","seats":seats}),
        )
    };
    let original = value.clone();
    if layout {
        for key in ["rows", "columns", "seats"] {
            value[key] = b[key].clone();
        }
    } else {
        for key in ["name", "format", "operationalStatus"] {
            if let Some(v) = b.get(key) {
                value[key] = v.clone();
            }
        }
    }
    formats(db, &value["format"]).await?;
    let structural = public.is_empty()
        || value["rows"] != original["rows"]
        || value["columns"] != original["columns"]
        || value["seats"] != original["seats"];
    let disruptive = structural
        || value["format"] != original["format"]
        || value["operationalStatus"] != original["operationalStatus"];
    // Scheduling takes the same transaction lock before checking room status.
    let in_use = original["hasActiveShowtimes"] == true;
    if disruptive && in_use {
        // UCS 8.2.2.3 protects reserved seats: any other seat may still leave or re-enter service.
        if !(layout && same_seat_plan(&original, &value)) {
            return Err(conflict("LAYOUT_IN_USE"));
        }
        reject_reserved_seats(db, rid, &original, &value, now).await?;
    }
    let from = original["operationalStatus"].as_str().unwrap();
    let to = value["operationalStatus"].as_str().unwrap();
    if from != to
        && !matches!(
            (from, to),
            ("DRAFT" | "MAINTENANCE", "ACTIVE") | ("ACTIVE", "MAINTENANCE")
        )
    {
        return Err(conflict("ROOM_STATE_CONFLICT"));
    }
    if from == "ACTIVE"
        && (original["format"] != value["format"] || (layout && !same_seat_plan(&original, &value)))
    {
        return Err(conflict("ROOM_STATE_CONFLICT"));
    }
    if to == "ACTIVE"
        && (layout || from != to)
        && !value["seats"]
            .as_array()
            .unwrap()
            .iter()
            .any(|seat| seat["operationalStatus"] == "ACTIVE")
    {
        return Err(conflict("ROOM_STATE_CONFLICT"));
    }
    let is_new = original.get("version").is_none();
    if layout || is_new {
        let seats = value["seats"].as_array().unwrap();
        let mut ids = std::collections::HashSet::new();
        let mut coords = std::collections::HashSet::new();
        let mut labels = std::collections::HashSet::new();
        for seat in seats {
            let sid = seat["id"].as_str().unwrap();
            if Uuid::parse_str(sid).is_err()
                || !ids.insert(sid)
                || !coords.insert((seat["row"].as_i64(), seat["number"].as_i64()))
                || seat["row"].as_i64() > value["rows"].as_i64()
                || seat["number"].as_i64() > value["columns"].as_i64()
            {
                return Err(ApiError::unprocessable(
                    "INVALID_LAYOUT",
                    "Invalid seat ID or coordinates",
                    vec![],
                ));
            }
            if !labels.insert(seat["label"].as_str().unwrap()) {
                return Err(ApiError::unprocessable(
                    "DUPLICATE_SEAT_LABEL",
                    "Seat labels must be unique",
                    vec![],
                ));
            }
            let existing: Option<(i64, Option<chrono::DateTime<chrono::Utc>>)> =
                sqlx::query_as("SELECT room_id,retired_at FROM seats WHERE public_id=$1")
                    .bind(id(sid)?)
                    .fetch_optional(&mut *db)
                    .await?;
            if existing.is_some_and(|(room, retired)| room != rid || retired.is_some()) {
                return Err(ApiError::unprocessable(
                    "INVALID_LAYOUT",
                    "Seat ID belongs to another or retired layout",
                    vec![],
                ));
            }
        }
        // Retire first so swapping two surviving coordinates never violates partial unique indexes.
        sqlx::query("UPDATE seats SET retired_at=$1 WHERE room_id=$2 AND retired_at IS NULL")
            .bind(now)
            .bind(rid)
            .execute(&mut *db)
            .await?;
        for seat in seats {
            sqlx::query("INSERT INTO seats(public_id,room_id,seat_type_id,row_index,col_index,label,is_active) VALUES($1,$2,(SELECT id FROM seat_types WHERE name=$3),$4,$5,$6,$7) ON CONFLICT(public_id) DO UPDATE SET seat_type_id=excluded.seat_type_id,row_index=excluded.row_index,col_index=excluded.col_index,label=excluded.label,is_active=excluded.is_active,retired_at=NULL")
                .bind(id(seat["id"].as_str().unwrap())?).bind(rid).bind(seat["type"].as_str().unwrap()).bind(seat["row"].as_i64().unwrap() as i32).bind(seat["number"].as_i64().unwrap() as i32).bind(seat["label"].as_str().unwrap()).bind(seat["operationalStatus"]=="ACTIVE").execute(&mut *db).await?;
        }
    }
    sqlx::query("UPDATE rooms SET name=$1,format=$2,status=$3,row_count=$4,column_count=$5,version=version+$6,layout_version=layout_version+$7 WHERE id=$8")
        .bind(value["name"].as_str().unwrap()).bind(value["format"].as_str().unwrap()).bind(value["operationalStatus"].as_str().unwrap()).bind(value["rows"].as_i64().unwrap() as i32).bind(value["columns"].as_i64().unwrap() as i32).bind(if is_new{0}else{1}).bind(if structural&&!is_new{1}else{0}).bind(rid).execute(&mut *db).await?;
    if layout || is_new {
        let snapshot:Value=sqlx::query_scalar("SELECT COALESCE(jsonb_agg(jsonb_build_object('seatId',s.public_id,'row',s.row_index,'number',s.col_index,'label',s.label,'type',t.name,'operationalStatus',CASE WHEN s.is_active THEN 'ACTIVE' ELSE 'OUT_OF_SERVICE' END) ORDER BY s.row_index,s.col_index),'[]') FROM seats s JOIN seat_types t ON t.id=s.seat_type_id WHERE s.room_id=$1 AND s.retired_at IS NULL").bind(rid).fetch_one(&mut *db).await?;
        sqlx::query("INSERT INTO room_layout_versions(room_id,layout_version,row_count,column_count,seats_snapshot) SELECT id,layout_version,row_count,column_count,$2 FROM rooms WHERE id=$1 ON CONFLICT DO NOTHING").bind(rid).bind(snapshot).execute(&mut *db).await?;
    }
    if structural && in_use {
        move_showtimes_to_layout(db, rid, now).await?;
    }
    let result = room(db, &public, now).await?;
    audit(
        db,
        actor,
        "ROOM",
        rid,
        if is_new {
            "createRoom"
        } else if layout {
            "replaceRoomLayout"
        } else {
            "updateRoom"
        },
        &result,
    )
    .await?;
    Ok(result)
}
/// A seat that is held or sold for a showtime still occupying the room stays in service.
async fn reject_reserved_seats(
    db: &mut PgConnection,
    room: i64,
    before: &Value,
    after: &Value,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<()> {
    let working: std::collections::HashSet<_> = before["seats"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|seat| seat["operationalStatus"] == "ACTIVE")
        .map(|seat| seat["id"].as_str().unwrap())
        .collect();
    let paused: Vec<&str> = after["seats"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|seat| seat["operationalStatus"] != "ACTIVE")
        .filter_map(|seat| seat["id"].as_str().filter(|id| working.contains(id)))
        .collect();
    // Holds lock the showtime first, so none can slip in between this check and the commit.
    let showtimes: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM showtimes WHERE room_id=$1 AND status='ACTIVE' AND occupied_until>$2
         ORDER BY id FOR UPDATE",
    )
    .bind(room)
    .bind(now)
    .fetch_all(&mut *db)
    .await?;
    let reserved: Vec<(String, String)> = sqlx::query_as(
        "SELECT s.public_id::text, sh.public_id::text
         FROM showtime_seats ss JOIN seats s ON s.id=ss.seat_id JOIN showtimes sh ON sh.id=ss.showtime_id
         WHERE sh.id=ANY($1) AND s.public_id::text=ANY($2)
           AND (ss.status='SOLD' OR (ss.status='HELD' AND ss.held_until>$3))
         ORDER BY sh.start_time,sh.id,s.row_index,s.col_index",
    )
    .bind(&showtimes)
    .bind(&paused)
    .bind(now)
    .fetch_all(&mut *db)
    .await?;
    if reserved.is_empty() {
        return Ok(());
    }
    let (mut seats, mut shows): (Vec<String>, Vec<String>) = reserved.into_iter().unzip();
    shows.dedup();
    seats.sort_unstable();
    seats.dedup();
    // Contract limits of ErrorContext.
    seats.truncate(20);
    shows.truncate(100);
    Err(conflict("LAYOUT_IN_USE").with_context(ErrorContext {
        conflicting_seat_ids: Some(seats),
        conflicting_showtime_ids: Some(shows),
        ..Default::default()
    }))
}

/// Showtimes that have not started sell from the new layout; started ones keep theirs.
async fn move_showtimes_to_layout(
    db: &mut PgConnection,
    room: i64,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<()> {
    let showtimes: Vec<i64> = sqlx::query_scalar(
        "UPDATE showtimes sh SET layout_version=r.layout_version,inventory_version=sh.inventory_version+1,
             capacity_snapshot=(SELECT count(*) FROM seats WHERE room_id=r.id AND is_active AND retired_at IS NULL)
         FROM rooms r WHERE r.id=$1 AND sh.room_id=r.id AND sh.status='ACTIVE' AND sh.start_time>$2
         RETURNING sh.id",
    )
    .bind(room)
    .bind(now)
    .fetch_all(&mut *db)
    .await?;
    // A seat that was out of service when a showtime was created has no inventory there yet.
    sqlx::query(
        "INSERT INTO showtime_seats(showtime_id,seat_id)
         SELECT sh.id,s.id FROM unnest($1::bigint[]) sh(id) CROSS JOIN seats s
         WHERE s.room_id=$2 AND s.is_active AND s.retired_at IS NULL
         ON CONFLICT(showtime_id,seat_id) DO NOTHING",
    )
    .bind(&showtimes)
    .bind(room)
    .execute(&mut *db)
    .await?;
    for showtime in showtimes {
        crate::realtime::inventory::append_layout_change(db, showtime, now).await?;
    }
    Ok(())
}

// An operating room allows individual service-status changes only.
fn same_seat_plan(before: &Value, after: &Value) -> bool {
    if before["rows"] != after["rows"] || before["columns"] != after["columns"] {
        return false;
    }
    let seats = before["seats"].as_array().unwrap();
    let next = after["seats"].as_array().unwrap();
    let by_id: std::collections::HashMap<_, _> = seats
        .iter()
        .map(|seat| (seat["id"].as_str().unwrap(), seat))
        .collect();
    seats.len() == next.len()
        && next.iter().all(|seat| {
            by_id.get(seat["id"].as_str().unwrap()).is_some_and(|old| {
                ["row", "number", "label", "type"]
                    .iter()
                    .all(|key| old[*key] == seat[*key])
            })
        })
}

async fn formats(db: &mut PgConnection, format: &Value) -> Result<()> {
    let formats: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='room_formats'")
            .fetch_optional(db)
            .await?;
    if !formats
        .and_then(|v| v.as_array().map(|a| a.contains(format)))
        .unwrap_or(false)
    {
        return Err(invalid("format"));
    }
    Ok(())
}
