//! UC14: eligibility, one immutable review per customer/movie, and public feedback.
use crate::{
    bootstrap::AppState,
    http::{
        extract::ValidatedQuery,
        pagination::{CursorToken, Page, parse_page_limit},
        v1_error::ApiError,
    },
    modules::identity::{Actor, Policy},
    shared::admin::{Command, Input, Reply, Result, conflict, validate},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/movies/{id}/reviews", get(list).post(submit))
        .route("/movies/{id}/review-eligibility", get(eligibility))
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct Review {
    id: String,
    movie_id: String,
    display_name: String,
    rating: i32,
    text: String,
    created_at: DateTime<Utc>,
    #[serde(skip)]
    internal_id: i64,
}

impl Review {
    fn into_value(self) -> Result<Value> {
        if !(1..=100).contains(&self.display_name.chars().count()) {
            return Err(ApiError::service_unavailable(
                "Review author metadata unavailable",
            ));
        }
        serde_json::to_value(self).map_err(|_| ApiError::internal("Review serialization failed"))
    }
}

async fn movie(db: &mut PgConnection, public: &str) -> Result<i64> {
    sqlx::query_scalar("SELECT id FROM movies WHERE public_id::text=$1")
        .bind(public)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "MOVIE_NOT_FOUND", "Movie not found"))
}

async fn reviewed(db: &mut PgConnection, user: i64, movie: i64) -> Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM reviews WHERE user_id=$1 AND movie_id=$2)")
            .bind(user)
            .bind(movie)
            .fetch_one(db)
            .await?,
    )
}

// Submission uses row locks until commit so payment verification cannot change
// between the authoritative eligibility check and the inserted review. Preview
// deliberately remains read-only and grants no reservation for a later POST.
async fn qualified(db: &mut PgConnection, user: i64, movie: i64, lock: bool) -> Result<bool> {
    let row: Option<i64> = if lock {
        sqlx::query_scalar("SELECT t.id FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id
            JOIN bookings b ON b.id=bi.booking_id JOIN payments p ON p.booking_id=b.id
            JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id JOIN showtimes sh ON sh.id=ss.showtime_id
            WHERE b.user_id=$1 AND sh.movie_id=$2 AND b.status='SUCCESS'
              AND p.status='SUCCESS' AND p.verification_status='VERIFIED' AND t.status='USED'
            ORDER BY b.id,t.id LIMIT 1 FOR SHARE OF b,p,t")
            .bind(user).bind(movie).fetch_optional(db).await?
    } else {
        sqlx::query_scalar("SELECT t.id FROM tickets t JOIN booking_items bi ON bi.id=t.booking_item_id
            JOIN bookings b ON b.id=bi.booking_id JOIN payments p ON p.booking_id=b.id
            JOIN showtime_seats ss ON ss.id=bi.showtime_seat_id JOIN showtimes sh ON sh.id=ss.showtime_id
            WHERE b.user_id=$1 AND sh.movie_id=$2 AND b.status='SUCCESS'
              AND p.status='SUCCESS' AND p.verification_status='VERIFIED' AND t.status='USED'
            ORDER BY b.id,t.id LIMIT 1")
            .bind(user).bind(movie).fetch_optional(db).await?
    };
    Ok(row.is_some())
}

async fn eligibility(
    State(state): State<AppState>,
    actor: Actor,
    Path(public): Path<String>,
) -> Result<Json<Value>> {
    actor
        .authorize(Policy::Customer, "getReviewEligibility", &public)
        .await?;
    // One snapshot avoids mixing a pre-submission duplicate check with newer ticket state.
    let mut tx = state.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let mid = movie(&mut tx, &public).await?;
    let reason = if reviewed(&mut tx, actor.user_id(), mid).await? {
        "ALREADY_REVIEWED"
    } else if qualified(&mut tx, actor.user_id(), mid, false).await? {
        "ELIGIBLE"
    } else {
        "NO_USED_TICKET"
    };
    tx.commit().await?;
    Ok(Json(
        json!({"eligible": reason=="ELIGIBLE", "reason":reason}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    limit: Option<i64>,
    cursor: Option<String>,
}

async fn list(
    State(state): State<AppState>,
    Path(public): Path<String>,
    ValidatedQuery(filter): ValidatedQuery<Filter>,
) -> Result<Json<Page<Value>>> {
    let limit = parse_page_limit(filter.limit)? as usize;
    let scope = [
        "listMovieReviews",
        public.as_str(),
        "createdAt:desc,id:desc",
    ];
    let cursor = filter
        .cursor
        .as_deref()
        .map(|c| CursorToken::decode_for_scope(c, &scope))
        .transpose()?;
    let mut db = state.pool.acquire().await?;
    let mid = movie(&mut db, &public).await?;
    let mut rows = sqlx::query_as::<_, Review>("SELECT r.id AS internal_id,r.public_id::text AS id,
        m.public_id::text AS movie_id,u.full_name AS display_name,r.rating,COALESCE(r.comment,'') AS text,r.created_at
        FROM reviews r JOIN movies m ON m.id=r.movie_id JOIN users u ON u.id=r.user_id
        WHERE r.movie_id=$1 AND ($2::timestamptz IS NULL OR (r.created_at,r.id)<($2,$3))
        ORDER BY r.created_at DESC,r.id DESC LIMIT $4")
        .bind(mid).bind(cursor.as_ref().map(|c| c.ts)).bind(cursor.as_ref().map(|c| c.id))
        .bind((limit+1) as i64).fetch_all(&mut *db).await?;
    let more = rows.len() > limit;
    rows.truncate(limit);
    let next = if more {
        let last = rows.last().expect("positive page limit");
        Some(CursorToken::new(&scope, last.created_at, last.internal_id).encode()?)
    } else {
        None
    };
    Ok(Json(Page::new(
        rows.into_iter()
            .map(Review::into_value)
            .collect::<Result<Vec<_>>>()?,
        next,
    )))
}

async fn submit(
    State(state): State<AppState>,
    actor: Actor,
    Path(public): Path<String>,
    headers: HeaderMap,
    Input(body): Input,
) -> Result<Reply> {
    actor
        .authorize(Policy::Customer, "submitMovieReview", &public)
        .await?;
    validate("ReviewInput", &body)?;
    // OpenAPI requires alphanumeric, underscore and hyphen keys for this endpoint.
    if !headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|key| {
            (16..=128).contains(&key.len())
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
    {
        return Err(ApiError::bad_request(
            "MALFORMED_REQUEST",
            "A valid Idempotency-Key is required",
        ));
    }
    let mut command = Command::begin(
        &state.pool,
        &headers,
        &actor.user().id,
        "submitMovieReview",
        &public,
        &body,
        (state.now)(),
    )
    .await?;
    if let Some(reply) = command.take_replay()? {
        return Ok(reply);
    }
    let result=async {
        let mid=movie(&mut command.tx,&public).await?;
        if reviewed(&mut command.tx,actor.user_id(),mid).await? { return Err(conflict("REVIEW_ALREADY_EXISTS")); }
        if !qualified(&mut command.tx,actor.user_id(),mid,true).await? {
            return Err(ApiError::new(StatusCode::FORBIDDEN,"REVIEW_INELIGIBLE","A paid booking and your used ticket for this movie are required"));
        }
        let inserted:Option<i64>=sqlx::query_scalar("INSERT INTO reviews(user_id,movie_id,rating,comment,created_at)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,movie_id) DO NOTHING RETURNING id")
            .bind(actor.user_id()).bind(mid).bind(body["rating"].as_i64().expect("validated rating") as i32)
            .bind(body["text"].as_str().unwrap_or("")).bind((state.now)()).fetch_optional(&mut *command.tx).await?;
        let rid=inserted.ok_or_else(||conflict("REVIEW_ALREADY_EXISTS"))?;
        let review=sqlx::query_as::<_,Review>("SELECT r.id AS internal_id,r.public_id::text AS id,
            m.public_id::text AS movie_id,u.full_name AS display_name,r.rating,COALESCE(r.comment,'') AS text,r.created_at
            FROM reviews r JOIN movies m ON m.id=r.movie_id JOIN users u ON u.id=r.user_id WHERE r.id=$1")
            .bind(rid).fetch_one(&mut *command.tx).await?;
        Ok(Reply::new(201,review.into_value()?))
    }.await;
    command.finish(result).await
}
