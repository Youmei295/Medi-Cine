use crate::{
    bootstrap::AppState,
    http::{
        extract::ValidatedQuery,
        pagination::{CursorToken, Page, parse_page_limit},
        v1_error::ApiError,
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
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use sqlx::{PgConnection, Row};

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/movies", get(public_list))
        .route("/movies/{id}", get(public_get))
        .route("/admin/movies", get(admin_list).post(create))
        .route("/admin/movies/{id}", get(admin_get).patch(update))
}

pub(crate) async fn get_movie(db: &mut PgConnection, public: &str, admin: bool) -> Result<Value> {
    sqlx::query_scalar::<_, Value>("SELECT body FROM (SELECT m.id,m.created_at,jsonb_build_object('id',m.public_id,'version',m.version,'title',m.title,'releaseDate',m.release_date,'synopsis',CASE WHEN m.description ~ '[^[:space:]]' THEN m.description END,'directors',m.directors,'cast',m.cast_members,'durationMinutes',m.duration_min,'ageRating',m.age_rating,'status',m.status,'posterUrl',m.poster_url,'backdropUrl',m.backdrop_url,'trailerUrl',m.trailer_url,'supportedFormats',m.supported_formats,'titleReviewRequired',m.title_review_required,'genres',COALESCE((SELECT jsonb_agg(g.name ORDER BY g.name) FROM movie_genres mg JOIN genres g ON g.id=mg.genre_id WHERE mg.movie_id=m.id),'[]'::jsonb),'averageRating',(SELECT avg(r.rating)::float8 FROM reviews r WHERE r.movie_id=m.id),'reviewCount',(SELECT count(*) FROM reviews r WHERE r.movie_id=m.id)) AS body FROM movies m) x WHERE body->>'id'=$1 AND ($2 OR body->>'status'<>'INACTIVE')")
    .bind(public)
    .bind(admin)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| {
        ApiError::new(
            axum::http::StatusCode::NOT_FOUND,
            "MOVIE_NOT_FOUND",
            "Movie not found",
        )
    })
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    limit: Option<i64>,
    cursor: Option<String>,
    search: Option<String>,
    genre: Option<String>,
    status: Option<String>,
}
async fn list(state: AppState, f: Filter, admin: bool) -> Result<Json<Page<Value>>> {
    if admin && (f.search.is_some() || f.genre.is_some() || f.status.is_some()) {
        return Err(ApiError::invalid_query("Unsupported admin filter"));
    }
    let search = f.search.as_deref().map(str::trim);
    if search == Some("")
        || f.search.as_deref().is_some_and(|s| s.chars().count() > 200)
        || f.genre.as_deref() == Some("")
        || f.genre.as_deref().is_some_and(|s| s.chars().count() > 60)
        || f.status
            .as_deref()
            .is_some_and(|s| !["NOW_SHOWING", "COMING_SOON"].contains(&s))
    {
        return Err(ApiError::invalid_query("Invalid movie filter"));
    }
    let scope = format!("movies:{admin}:{search:?}:{:?}:{:?}", f.genre, f.status);
    let limit = parse_page_limit(f.limit)? as usize;
    let cursor = f
        .cursor
        .as_deref()
        .map(|c| CursorToken::decode_for_scope(c, &[&scope]))
        .transpose()?;
    let rows=sqlx::query("SELECT m.id,m.created_at,jsonb_build_object('id',m.public_id,'version',m.version,'title',m.title,'releaseDate',m.release_date,'durationMinutes',m.duration_min,'ageRating',m.age_rating,'status',m.status,'posterUrl',m.poster_url,'backdropUrl',m.backdrop_url,'trailerUrl',m.trailer_url,'supportedFormats',m.supported_formats,'titleReviewRequired',m.title_review_required,'genres',COALESCE((SELECT jsonb_agg(g.name ORDER BY g.name) FROM movie_genres mg JOIN genres g ON g.id=mg.genre_id WHERE mg.movie_id=m.id),'[]'::jsonb),'averageRating',(SELECT avg(r.rating)::float8 FROM reviews r WHERE r.movie_id=m.id),'reviewCount',(SELECT count(*) FROM reviews r WHERE r.movie_id=m.id)) AS body FROM movies m WHERE ($1 OR m.status<>'INACTIVE') AND ($2::text IS NULL OR position(fold_vietnamese($2) in fold_vietnamese(m.title))>0) AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM movie_genres mg JOIN genres g ON g.id=mg.genre_id WHERE mg.movie_id=m.id AND lower(g.name)=lower($3))) AND ($4::text IS NULL OR m.status=$4) AND ($5::timestamptz IS NULL OR (m.created_at,m.id)<($5,$6)) ORDER BY m.created_at DESC,m.id DESC LIMIT $7")
        .bind(admin).bind(search).bind(&f.genre).bind(&f.status).bind(cursor.as_ref().map(|c|c.ts)).bind(cursor.as_ref().map(|c|c.id)).bind((limit+1) as i64).fetch_all(&state.pool).await?;
    let more = rows.len() > limit;
    let rows = &rows[..rows.len().min(limit)];
    let next = if more {
        let r = rows.last().unwrap();
        Some(CursorToken::new(&[&scope], r.get("created_at"), r.get("id")).encode()?)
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
async fn admin_list(
    State(s): State<AppState>,
    a: Actor,
    ValidatedQuery(f): ValidatedQuery<Filter>,
) -> Result<Json<Page<Value>>> {
    a.authorize(Policy::Admin, "listAdminMovies", "all").await?;
    list(s, f, true).await
}
async fn public_get(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(
        get_movie(&mut *s.pool.acquire().await?, &id, false).await?,
    ))
}
async fn admin_get(
    State(s): State<AppState>,
    a: Actor,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    a.authorize(Policy::Admin, "getAdminMovie", &id).await?;
    Ok(Json(
        get_movie(&mut *s.pool.acquire().await?, &id, true).await?,
    ))
}

fn valid_https_url(value: &str) -> bool {
    if value.len() > 2048 || value.chars().any(char::is_control) {
        return false;
    }
    url::Url::parse(value).is_ok_and(|u| {
        u.scheme() == "https"
            && u.host().is_some()
            && u.username().is_empty()
            && u.password().is_none()
    })
}

fn valid_backdrop_url(value: &str) -> bool {
    if value.len() > 2048 || value.chars().any(char::is_control) {
        return false;
    }
    if let Some(filename) = value.strip_prefix("/backdrops/") {
        let Some((stem, extension)) = filename.rsplit_once('.') else {
            return false;
        };
        return stem.starts_with(|c: char| c.is_ascii_alphanumeric())
            && stem
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            && matches!(extension, "avif" | "jpg" | "jpeg" | "png" | "webp");
    }

    valid_https_url(value)
}

/// Announced length, or None for a coming-soon movie that has none yet.
fn minutes(b: &Value) -> Option<i32> {
    b["durationMinutes"].as_i64().map(|v| v as i32)
}

/// Director or cast names, trimmed, without blanks or repeats; a missing field is an empty list.
fn names(value: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for name in value.as_array().into_iter().flatten() {
        let name = name.as_str().unwrap_or_default().trim();
        if !name.is_empty() && !out.iter().any(|seen| seen == name) {
            out.push(name.to_owned());
        }
    }
    out
}

async fn configuration(db: &mut PgConnection, b: &Value) -> Result<()> {
    if minutes(b).is_none() && b["status"] == "NOW_SHOWING" {
        return Err(invalid("durationMinutes"));
    }
    for field in ["directors", "cast"] {
        if names(&b[field]).iter().any(|name| name.contains('\0')) {
            return Err(invalid(field));
        }
    }
    if b["posterUrl"]
        .as_str()
        .is_some_and(|value| !valid_https_url(value))
    {
        return Err(invalid("posterUrl"));
    }
    if b["trailerUrl"]
        .as_str()
        .is_some_and(|value| !valid_https_url(value))
    {
        return Err(invalid("trailerUrl"));
    }
    if b["backdropUrl"]
        .as_str()
        .is_some_and(|value| !valid_backdrop_url(value))
    {
        return Err(invalid("backdropUrl"));
    }
    let ages: Value =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='age_ratings'")
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(|| invalid("ageRating"))?;
    if !ages.as_array().is_some_and(|a| a.contains(&b["ageRating"])) {
        return Err(invalid("ageRating"));
    }
    let formats: Value =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='room_formats'")
            .fetch_optional(db)
            .await?
            .ok_or_else(|| invalid("supportedFormats"))?;
    if !b["supportedFormats"]
        .as_array()
        .unwrap()
        .iter()
        .all(|f| formats.as_array().is_some_and(|a| a.contains(f)))
    {
        return Err(invalid("supportedFormats"));
    }
    Ok(())
}
async fn save(
    db: &mut PgConnection,
    uid: i64,
    public: Option<&str>,
    b: &Value,
    now: DateTime<Utc>,
) -> Result<Value> {
    // Serialize catalogue identities and schedule edits before acquiring any room/showtime locks.
    sqlx::query("SELECT pg_advisory_xact_lock(600709)")
        .execute(&mut *db)
        .await?;
    let mut value = b.clone();
    let synopsis = b["synopsis"]
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    if synopsis.is_some_and(|text| text.contains('\0')) {
        return Err(invalid("synopsis"));
    }
    let old = if let Some(public) = public {
        sqlx::query("SELECT id,version FROM movies WHERE public_id=$1 FOR UPDATE")
            .bind(id(public)?)
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(|| ApiError::not_found("Movie not found"))?
    } else {
        // A temporary row is unnecessary; insert only after validation below.
        configuration(db, &value).await?;
        let title = value["title"].as_str().unwrap();
        let movie_id:i64=sqlx::query_scalar("INSERT INTO movies(title,duration_min,age_rating,supported_formats,status,poster_url,backdrop_url,trailer_url,created_at,description,directors,cast_members) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id")
            .bind(title).bind(minutes(&value)).bind(value["ageRating"].as_str().unwrap())
            .bind(strings(&value["supportedFormats"])).bind(value["status"].as_str().unwrap()).bind(value["posterUrl"].as_str()).bind(value["backdropUrl"].as_str()).bind(value["trailerUrl"].as_str()).bind(now).bind(synopsis).bind(names(&value["directors"])).bind(names(&value["cast"])).fetch_one(&mut *db).await?;
        return finish_save(db, uid, movie_id, &value, "createMovie").await;
    };
    if b["expectedVersion"].as_i64() != Some(old.get::<i32, _>("version") as i64) {
        return Err(ApiError::version_conflict(old.get("version")));
    }
    let mid: i64 = old.get("id");
    let original = get_movie(db, public.unwrap(), true).await?;
    value = original.clone();
    for (k, v) in b.as_object().unwrap() {
        if k != "expectedVersion" {
            value[k] = v.clone();
        }
    }
    configuration(db, &value).await?;
    if minutes(&value).is_none() {
        // Existing showtimes keep their end time, so their movie keeps its length.
        let scheduled: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM showtimes WHERE movie_id=$1)")
                .bind(mid)
                .fetch_one(&mut *db)
                .await?;
        if scheduled {
            return Err(invalid("durationMinutes"));
        }
    } else if value["durationMinutes"] != original["durationMinutes"] {
        let rooms:Vec<i64>=sqlx::query_scalar("SELECT DISTINCT room_id FROM showtimes WHERE movie_id=$1 AND status IN ('DRAFT','ACTIVE') AND start_time>$2 ORDER BY room_id").bind(mid).bind(now).fetch_all(&mut *db).await?;
        for room in rooms {
            sqlx::query("SELECT id FROM rooms WHERE id=$1 FOR UPDATE")
                .bind(room)
                .fetch_one(&mut *db)
                .await?;
        }
        let overlap:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM showtimes a JOIN showtimes b ON b.room_id=a.room_id AND b.id<>a.id AND b.status<>'CANCELLED' WHERE a.movie_id=$1 AND a.start_time>$2 AND a.status IN ('DRAFT','ACTIVE') AND tstzrange(a.start_time,a.start_time+make_interval(mins=>$3+a.cleaning_minutes)) && tstzrange(b.start_time,CASE WHEN b.movie_id=$1 AND b.start_time>$2 AND b.status IN ('DRAFT','ACTIVE') THEN b.start_time+make_interval(mins=>$3+b.cleaning_minutes) ELSE b.occupied_until END))")
            .bind(mid).bind(now).bind(minutes(&value)).fetch_one(&mut *db).await?;
        if overlap {
            return Err(conflict("DURATION_SCHEDULE_CONFLICT"));
        }
        // Apply the checked duration without changing any booking price or layout snapshot.
        sqlx::query("UPDATE showtimes SET end_time=start_time+make_interval(mins=>$1),occupied_until=start_time+make_interval(mins=>$1+cleaning_minutes),version=version+1 WHERE movie_id=$2 AND start_time>$3 AND status IN ('DRAFT','ACTIVE')")
            .bind(minutes(&value)).bind(mid).bind(now).execute(&mut *db).await?;
    }
    sqlx::query("UPDATE movies SET title=$1,duration_min=$2,age_rating=$3,supported_formats=$4,status=$5,poster_url=$6,backdrop_url=$7,trailer_url=$8,description=CASE WHEN $9 THEN $10 ELSE description END,directors=$12,cast_members=$13,version=version+1 WHERE id=$11")
        .bind(value["title"].as_str().unwrap()).bind(minutes(&value)).bind(value["ageRating"].as_str().unwrap()).bind(strings(&value["supportedFormats"]))
        .bind(value["status"].as_str().unwrap()).bind(value["posterUrl"].as_str()).bind(value["backdropUrl"].as_str()).bind(value["trailerUrl"].as_str())
        .bind(b.get("synopsis").is_some()).bind(synopsis).bind(mid).bind(names(&value["directors"])).bind(names(&value["cast"])).execute(&mut *db).await?;
    finish_save(db, uid, mid, &value, "updateMovie").await
}
pub(crate) fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().into())
        .collect()
}
async fn finish_save(
    db: &mut PgConnection,
    uid: i64,
    mid: i64,
    v: &Value,
    op: &str,
) -> Result<Value> {
    sqlx::query("DELETE FROM movie_genres WHERE movie_id=$1")
        .bind(mid)
        .execute(&mut *db)
        .await?;
    for genre in strings(&v["genres"]) {
        let gid:i64=sqlx::query_scalar("INSERT INTO genres(name) VALUES($1) ON CONFLICT(name) DO UPDATE SET name=excluded.name RETURNING id").bind(genre).fetch_one(&mut *db).await?;
        sqlx::query("INSERT INTO movie_genres(movie_id,genre_id) VALUES($1,$2)")
            .bind(mid)
            .bind(gid)
            .execute(&mut *db)
            .await?;
    }
    sqlx::query(r"UPDATE movies SET title_review_required=EXISTS(SELECT 1 FROM movies other WHERE other.id<>$1 AND lower(regexp_replace(btrim(other.title),'\s+',' ','g'))=$2) WHERE id=$1")
        .bind(mid).bind(normalized(v["title"].as_str().unwrap())).execute(&mut *db).await?;
    let public: uuid::Uuid = sqlx::query_scalar("SELECT public_id FROM movies WHERE id=$1")
        .bind(mid)
        .fetch_one(&mut *db)
        .await?;
    let result = get_movie(db, &public.to_string(), true).await?;
    audit(db, uid, "MOVIE", mid, op, &result).await?;
    Ok(result)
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
    Path(id): Path<String>,
    h: HeaderMap,
    Input(b): Input,
) -> Result<Reply> {
    command(s, a, h, b, Some(id)).await
}
async fn command(
    s: AppState,
    a: Actor,
    h: HeaderMap,
    b: Value,
    public: Option<String>,
) -> Result<Reply> {
    let op = if public.is_some() {
        "updateMovie"
    } else {
        "createMovie"
    };
    a.authorize(Policy::Admin, op, public.as_deref().unwrap_or("new"))
        .await?;
    validate(
        if public.is_some() {
            "MovieUpdate"
        } else {
            "MovieInput"
        },
        &b,
    )?;
    let mut c = Command::begin(
        &s.pool,
        &h,
        &a.user().id,
        op,
        public.as_deref().unwrap_or("/admin/movies"),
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
