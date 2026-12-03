use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, FromRow, PgConnection};
use uuid::Uuid;

use crate::{
    http::{
        auth::CustomerActor,
        extract::ValidatedQuery,
        pagination::{KeysetCursor, Page, parse_page_limit},
        request_id::is_valid_opaque_id,
        v1_error::{ApiError, ErrorContext},
    },
    state::AppState,
};

use super::{
    Mutation, RetryKey, database_error,
    hold::{self, Hold},
    input, remaining, resource_id,
};

const MINIMUM_PAYABLE_VND: i64 = 5_000;
const MAX_MONEY_VND: i64 = 9_000_000_000_000;
const QUOTE_TTL: Duration = Duration::minutes(5);

pub(super) fn check_amount(total: i64) -> Result<(), ApiError> {
    let (code, message) = if total == 0 {
        (
            "ZERO_PAYABLE_UNSUPPORTED",
            "A payment must have a positive amount",
        )
    } else if total < MINIMUM_PAYABLE_VND {
        (
            "PAYMENT_BELOW_GATEWAY_MINIMUM",
            "The payment amount is below 5,000 VND",
        )
    } else if total > MAX_MONEY_VND {
        (
            "LIMIT_EXCEEDED",
            "The payment amount exceeds the supported limit",
        )
    } else {
        return Ok(());
    };
    Err(ApiError::unprocessable(code, message, Vec::new()))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct QuoteInput {
    #[serde(deserialize_with = "required_nullable")]
    promotion_code: Option<String>,
}

fn required_nullable<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<String>, D::Error> {
    Option::deserialize(value)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BookingInput {
    hold_id: String,
    quote_id: String,
}

#[derive(FromRow)]
struct PricedSeat {
    id: String,
    label: String,
    seat_type: String,
    price: i64,
    rule_version: i32,
}

#[derive(FromRow)]
struct Promotion {
    id: i64,
    version: i32,
    discount_type: String,
    discount_value: i64,
    max_discount: Option<i64>,
    eligible: bool,
}

struct QuotePrice {
    items: Vec<Value>,
    rule_versions: Vec<i32>,
    promotion: Option<Promotion>,
    subtotal: i64,
    discount: i64,
}

impl QuotePrice {
    fn total(&self) -> i64 {
        self.subtotal - self.discount
    }

    fn pricing_version(&self) -> i32 {
        self.rule_versions.iter().copied().max().unwrap_or(1)
    }
}

fn split_discount(prices: &[i64], subtotal: i64, discount: i64) -> Vec<i64> {
    let share = |price: i64| i128::from(price) * i128::from(discount);
    let subtotal = i128::from(subtotal);
    let mut apportioned: Vec<i64> = prices
        .iter()
        .map(|&price| (share(price) / subtotal) as i64)
        .collect();
    let mut by_remainder: Vec<_> = (0..prices.len()).collect();
    by_remainder.sort_by_key(|&index| std::cmp::Reverse(share(prices[index]) % subtotal));
    let unassigned = discount - apportioned.iter().sum::<i64>();
    for index in by_remainder.into_iter().take(unassigned as usize) {
        apportioned[index] += 1;
    }
    apportioned
}

async fn live(db: &mut PgConnection, hold: &Hold, now: DateTime<Utc>) -> Result<(), ApiError> {
    let showtime_active: bool = sqlx::query_scalar(
        "SELECT status = 'ACTIVE' AND start_time > $2 FROM showtimes WHERE id = $1",
    )
    .bind(hold.showtime_id)
    .bind(now)
    .fetch_one(db)
    .await
    .map_err(database_error)?;
    if hold.status != "ACTIVE" || now >= hold.expires_at || !showtime_active {
        return Err(ApiError::conflict(
            "HOLD_EXPIRED",
            "A live hold and active showtime are required",
        ));
    }
    Ok(())
}

async fn price(
    db: &mut PgConnection,
    hold: &Hold,
    code: Option<&str>,
    now: DateTime<Utc>,
) -> Result<QuotePrice, ApiError> {
    let seats: Vec<PricedSeat> = sqlx::query_as(
        "SELECT s.public_id::text AS id, s.label, typ.name AS seat_type, pr.price, pr.version AS rule_version
         FROM seat_hold_selections selected
         JOIN showtime_seats ss ON ss.id = selected.showtime_seat_id
         JOIN showtimes st ON st.id = ss.showtime_id
         JOIN seats s ON s.id = ss.seat_id JOIN seat_types typ ON typ.id = s.seat_type_id
         JOIN price_rules pr ON pr.seat_type_id = s.seat_type_id AND pr.category = st.pricing_category
         WHERE selected.hold_id = $1 AND ss.held_hold_id = $1 AND ss.status = 'HELD'
           AND ss.held_until > $2 AND s.is_active AND s.retired_at IS NULL
         ORDER BY s.public_id FOR SHARE OF pr, s",
    ).bind(hold.id).bind(now).fetch_all(&mut *db).await.map_err(database_error)?;
    let chosen_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM seat_hold_selections WHERE hold_id = $1")
            .bind(hold.id)
            .fetch_one(&mut *db)
            .await
            .map_err(database_error)?;
    if seats.is_empty() || seats.len() as i64 != chosen_count {
        return Err(ApiError::service_unavailable(
            "Could not price every seat in the active hold",
        ));
    }
    let prices: Vec<_> = seats.iter().map(|seat| seat.price).collect();
    let subtotal: i64 = prices.iter().sum();
    if subtotal > MAX_MONEY_VND {
        return Err(ApiError::unprocessable(
            "LIMIT_EXCEEDED",
            "The subtotal exceeds the supported limit",
            Vec::new(),
        ));
    }

    let mut discount = 0;
    let mut applied = None;
    if let Some(code) = code {
        let promotion: Promotion = sqlx::query_as(
            "SELECT p.id, p.version, p.discount_type, p.discount_value, p.max_discount,
                 p.min_order <= $3
                 AND (NOT EXISTS (SELECT FROM promotion_movies WHERE promotion_id=p.id)
                      OR EXISTS (SELECT FROM promotion_movies WHERE promotion_id=p.id AND movie_id=st.movie_id))
                 AND (NOT EXISTS (SELECT FROM promotion_showtimes WHERE promotion_id=p.id)
                      OR EXISTS (SELECT FROM promotion_showtimes WHERE promotion_id=p.id AND showtime_id=st.id))
                 AND (NOT EXISTS (SELECT FROM promotion_seat_types WHERE promotion_id=p.id)
                      OR NOT EXISTS (
                         SELECT FROM seat_hold_selections selected
                         JOIN showtime_seats ss ON ss.id=selected.showtime_seat_id JOIN seats s ON s.id=ss.seat_id
                         WHERE selected.hold_id=h.id AND NOT EXISTS (
                            SELECT FROM promotion_seat_types WHERE promotion_id=p.id AND seat_type_id=s.seat_type_id)))
                 AS eligible
             FROM promotions p CROSS JOIN seat_holds h JOIN showtimes st ON st.id=h.showtime_id
             WHERE p.code=$1 AND p.active AND p.start_at <= $2 AND $2 < p.end_at AND h.id=$4
             FOR SHARE OF p",
        ).bind(code).bind(now).bind(subtotal).bind(hold.id).fetch_optional(db).await.map_err(database_error)?
            .ok_or_else(|| ApiError::unprocessable("PROMOTION_INVALID", "Promotion is invalid or inactive", Vec::new()))?;
        if !promotion.eligible {
            return Err(ApiError::unprocessable(
                "PROMOTION_INELIGIBLE",
                "Promotion does not apply to this selection",
                Vec::new(),
            ));
        }
        discount = if promotion.discount_type == "PERCENTAGE" {
            (subtotal * promotion.discount_value + 5_000) / 10_000
        } else {
            promotion.discount_value
        };
        discount = discount
            .min(promotion.max_discount.unwrap_or(subtotal))
            .min(subtotal);
        applied = Some(promotion);
    }
    check_amount(subtotal - discount)?;
    let shares = split_discount(&prices, subtotal, discount);
    let items = seats
        .iter()
        .zip(shares)
        .map(|(seat, share)| {
            json!({"seatId": seat.id, "seatLabel": seat.label, "seatType": seat.seat_type,
            "unitPrice": seat.price, "discount": share, "payable": seat.price - share})
        })
        .collect();
    let rule_versions = seats.into_iter().map(|seat| seat.rule_version).collect();
    Ok(QuotePrice {
        items,
        rule_versions,
        promotion: applied,
        subtotal,
        discount,
    })
}

pub(super) async fn quote(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Result<crate::http::extract::StrictJson<QuoteInput>, ApiError>,
) -> Result<Mutation, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    let body = input(body)?;
    if body.promotion_code.as_ref().is_some_and(|code| {
        code.is_empty()
            || code.len() > 40
            || !code
                .bytes()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'-' || c == b'_')
    }) {
        return Err(ApiError::validation_error(
            "Invalid promotion code format",
            Vec::new(),
        ));
    }
    let retry = RetryKey::new(&headers, actor.user_id, "createQuote", &(&id, &body))?;
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    if let Some(result) = retry.check(&mut tx, state.clock.now()).await? {
        return Ok(result);
    }
    let hold = hold::owned(&mut tx, &id, actor.user_id, true).await?;
    let now = state.clock.now();
    live(&mut tx, &hold, now).await?;
    let booked: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT FROM bookings WHERE hold_id = $1)")
            .bind(hold.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(database_error)?;
    if booked {
        return Err(ApiError::conflict(
            "HOLD_HAS_BOOKING",
            "The hold already has a booking",
        ));
    }
    let price = price(&mut tx, &hold, body.promotion_code.as_deref(), now).await?;
    let (showtime, movie, movie_title, room, room_name, starts): (String, String, String, String, String, DateTime<Utc>) =
        sqlx::query_as(
        "SELECT st.public_id::text, m.public_id::text, m.title, r.public_id::text, r.name, st.start_time
         FROM showtimes st JOIN movies m ON m.id=st.movie_id JOIN rooms r ON r.id=st.room_id WHERE st.id=$1",
        ).bind(hold.showtime_id).fetch_one(&mut *tx).await.map_err(database_error)?;
    let expires = hold.expires_at.min(now + QUOTE_TTL);
    if state.clock.now() >= expires {
        return Err(ApiError::conflict(
            "HOLD_EXPIRED",
            "The hold expired during pricing",
        ));
    }
    let quote_id = Uuid::new_v4();
    let promotion_version = price.promotion.as_ref().map(|p| p.version);
    let snapshot = json!({"id": quote_id, "holdId": id, "showtimeId": showtime,
        "movieId": movie, "movieTitle": movie_title, "roomId": room, "roomName": room_name,
        "startsAt": starts, "items": price.items, "subtotal": price.subtotal,
        "discount": price.discount, "total": price.total(), "currency": "VND",
        "promotionCode": body.promotion_code, "pricingVersion": price.pricing_version(),
        "promotionVersion": promotion_version, "serverTime": now, "expiresAt": expires,
        "remainingSeconds": remaining(now, expires)});
    sqlx::query(
        "INSERT INTO quotes (public_id, hold_id, showtime_id, promotion_id, promotion_code,
            pricing_version, promotion_version, subtotal, discount_amount, total_amount, snapshot,
            created_at, expires_at, seat_price_versions)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
    )
    .bind(quote_id)
    .bind(hold.id)
    .bind(hold.showtime_id)
    .bind(price.promotion.as_ref().map(|p| p.id))
    .bind(body.promotion_code)
    .bind(price.pricing_version())
    .bind(promotion_version)
    .bind(price.subtotal)
    .bind(price.discount)
    .bind(price.total())
    .bind(&snapshot)
    .bind(now)
    .bind(expires)
    .bind(price.rule_versions)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?;
    let result = Mutation::new(StatusCode::CREATED, snapshot);
    retry.save(&mut tx, now, &result).await?;
    tx.commit().await.map_err(database_error)?;
    Ok(result)
}

fn stale() -> ApiError {
    ApiError::conflict("QUOTE_STALE", "Review an updated quote and confirm again").with_context(
        ErrorContext {
            reason: Some("QUOTE_INPUTS_CHANGED".into()),
            ..Default::default()
        },
    )
}

#[derive(FromRow)]
struct StoredQuote {
    id: i64,
    expires_at: DateTime<Utc>,
    snapshot: Value,
    promotion_code: Option<String>,
    promotion_version: Option<i32>,
    seat_price_versions: Option<Vec<i32>>,
    latest: bool,
}

fn require_unexpired_quote(expires_at: DateTime<Utc>, now: DateTime<Utc>) -> Result<(), ApiError> {
    if now >= expires_at {
        return Err(ApiError::conflict("QUOTE_EXPIRED", "Quote has expired"));
    }
    Ok(())
}

fn hold_already_consumed() -> ApiError {
    ApiError::conflict("HOLD_ALREADY_CONSUMED", "The hold already has a booking")
}

fn reuse_booking(status: &str, matches_quote: bool) -> Result<(), ApiError> {
    if status != "PENDING" || !matches_quote {
        return Err(hold_already_consumed());
    }
    Ok(())
}

pub(super) async fn create(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    headers: HeaderMap,
    body: Result<crate::http::extract::StrictJson<BookingInput>, ApiError>,
) -> Result<Mutation, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    let body = input(body)?;
    resource_id(&body.quote_id)?;
    let retry = RetryKey::new(&headers, actor.user_id, "createBooking", &body)?;
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    if let Some(result) = retry.check(&mut tx, state.clock.now()).await? {
        return Ok(result);
    }
    let hold = hold::owned(&mut tx, &body.hold_id, actor.user_id, true).await?;
    let now = state.clock.now();
    let existing: Option<(i64, String, bool)> = sqlx::query_as(
        "SELECT b.id, b.status, q.public_id::text = $2
         FROM bookings b JOIN quotes q ON q.id=b.quote_id WHERE b.hold_id=$1",
    )
    .bind(hold.id)
    .bind(&body.quote_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(database_error)?;
    if hold.status == "ACTIVE" && now >= hold.expires_at {
        hold::expire(&mut tx, hold.id, hold.showtime_id, now).await?;
        tx.commit().await.map_err(database_error)?;
        return Err(if existing.is_some() {
            hold_already_consumed()
        } else {
            ApiError::conflict("HOLD_EXPIRED", "The hold expired")
        });
    }
    let (id, status) = if let Some((id, status, matches)) = existing {
        reuse_booking(&status, matches)?;
        live(&mut tx, &hold, now).await?;
        (id, StatusCode::OK)
    } else {
        live(&mut tx, &hold, now).await?;
        let stored: StoredQuote = sqlx::query_as(
            "SELECT id, expires_at, snapshot, promotion_code, promotion_version, seat_price_versions,
               NOT EXISTS (SELECT FROM quotes newer WHERE newer.hold_id=q.hold_id AND newer.id>q.id) AS latest
             FROM quotes q WHERE hold_id=$1 AND public_id::text=$2",
        ).bind(hold.id).bind(&body.quote_id).fetch_optional(&mut *tx).await.map_err(database_error)?
            .ok_or_else(stale)?;
        require_unexpired_quote(stored.expires_at, now)?;
        let current = price(&mut tx, &hold, stored.promotion_code.as_deref(), now)
            .await
            .map_err(|error| {
                if error.status == StatusCode::UNPROCESSABLE_ENTITY {
                    stale()
                } else {
                    error
                }
            })?;
        if !stored.latest
            || stored.seat_price_versions.as_ref() != Some(&current.rule_versions)
            || stored.promotion_version != current.promotion.as_ref().map(|p| p.version)
            || stored.snapshot.get("items").and_then(Value::as_array) != Some(&current.items)
        {
            return Err(stale());
        }
        let confirmed_at = state.clock.now();
        live(&mut tx, &hold, confirmed_at).await?;
        require_unexpired_quote(stored.expires_at, confirmed_at)?;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO bookings (user_id, hold_id, quote_id, promotion_id, quote_snapshot, subtotal,
                 discount_amount, total_amount, created_at, expires_at)
             SELECT h.user_id, h.id, q.id, q.promotion_id, q.snapshot, q.subtotal, q.discount_amount, q.total_amount, $2, h.expires_at
             FROM quotes q JOIN seat_holds h ON h.id=q.hold_id WHERE q.id=$1 RETURNING id",
        ).bind(stored.id).bind(confirmed_at).fetch_one(&mut *tx).await.map_err(database_error)?;
        let inserted = sqlx::query(
            "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price)
             SELECT $1, ss.id, (item->>'unitPrice')::bigint, (item->>'discount')::bigint, (item->>'payable')::bigint
             FROM seat_hold_selections sel JOIN showtime_seats ss ON ss.id=sel.showtime_seat_id
             JOIN seats s ON s.id=ss.seat_id
             JOIN LATERAL jsonb_array_elements($2::jsonb) lines(item) ON item->>'seatId'=s.public_id::text
             WHERE sel.hold_id=$3 AND ss.status='HELD' AND ss.held_hold_id=$3",
        ).bind(id).bind(&stored.snapshot["items"]).bind(hold.id).execute(&mut *tx).await.map_err(database_error)?;
        if inserted.rows_affected() != current.rule_versions.len() as u64 {
            return Err(ApiError::conflict(
                "HOLD_EXPIRED",
                "Seat allocation changed during confirmation",
            ));
        }
        (id, StatusCode::CREATED)
    };
    let public_id: String = sqlx::query_scalar("SELECT public_id::text FROM bookings WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
    let completed_at = state.clock.now();
    let result = Mutation::new(
        status,
        view(&mut tx, &public_id, actor.user_id, completed_at).await?,
    );
    retry.save(&mut tx, completed_at, &result).await?;
    // Saving the response in this transaction lets a same-key retry resolve a lost commit reply.
    tx.commit().await.map_err(database_error)?;
    Ok(result)
}

const BOOKING_JSON: &str =
    "jsonb_build_object('id', b.public_id, 'holdId', h.public_id, 'status', b.status,
            'paymentStatus', p.status, 'paymentId', p.public_id,
            'paymentProviderOutcome', p.provider_outcome, 'quoteSnapshot', b.quote_snapshot,
            'createdAt', to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'serverTime', to_char($3::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'expiresAt', to_char(b.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),
            'remainingSeconds', CASE WHEN b.status='PENDING' THEN
                LEAST(3600, GREATEST(0, floor(extract(epoch FROM b.expires_at - $3)))) ELSE 0 END,
            'failureReason', COALESCE(b.failure_reason, CASE b.status
                WHEN 'EXPIRED' THEN 'BOOKING_EXPIRED' WHEN 'FAILED' THEN 'BOOKING_FAILED' END),
            'ticketIssuanceStatus', b.ticket_issuance_status,
            'resolutionStatus', b.resolution_status, 'showtimeStatus', st.status)";
const BOOKING_FROM: &str =
    "FROM bookings b JOIN seat_holds h ON h.id=b.hold_id JOIN showtimes st ON st.id=h.showtime_id
     LEFT JOIN payments p ON p.booking_id=b.id";

async fn view(
    db: &mut PgConnection,
    id: &str,
    owner: i64,
    now: DateTime<Utc>,
) -> Result<Value, ApiError> {
    let sql =
        format!("SELECT {BOOKING_JSON} {BOOKING_FROM} WHERE b.public_id::text=$1 AND b.user_id=$2");
    sqlx::query_scalar(AssertSqlSafe(sql))
        .bind(id)
        .bind(owner)
        .bind(now)
        .fetch_optional(db)
        .await
        .map_err(database_error)?
        .ok_or_else(|| ApiError::not_found("Booking not found"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct HistoryQuery {
    limit: Option<i64>,
    cursor: Option<String>,
    status: Option<String>,
}

type HistoryCursor = KeysetCursor<String>;

impl HistoryQuery {
    fn scope<'a>(&'a self, owner: &'a str) -> Result<[&'a str; 4], ApiError> {
        match self.status.as_deref() {
            None | Some("PENDING" | "SUCCESS" | "FAILED" | "EXPIRED") => Ok([
                "listBookings",
                owner,
                "createdAt:desc,id:desc",
                self.status.as_deref().unwrap_or(""),
            ]),
            Some(_) => Err(ApiError::invalid_query(
                "status must be PENDING, SUCCESS, FAILED, or EXPIRED",
            )),
        }
    }

    fn cursor(&self, scope: &[&str]) -> Result<Option<HistoryCursor>, ApiError> {
        self.cursor
            .as_deref()
            .map(|raw| {
                let cursor = HistoryCursor::decode_for_scope(raw, scope)?;
                if !is_valid_opaque_id(&cursor.id) {
                    return Err(ApiError::invalid_cursor("Malformed pagination cursor"));
                }
                Ok(cursor)
            })
            .transpose()
    }
}

pub(super) async fn list(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    query: Result<ValidatedQuery<HistoryQuery>, ApiError>,
) -> Result<Response, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    let ValidatedQuery(query) = query?;
    let owner = actor.public_id.to_string();
    let scope = query.scope(&owner)?;
    let limit = parse_page_limit(query.limit)? as usize;
    let cursor = query.cursor(&scope)?;

    // Use the public ID for ties so the continuation token contains no database sequence.
    let sql = format!(
        "SELECT b.created_at, b.public_id::text, {BOOKING_JSON} {BOOKING_FROM}
         WHERE b.user_id=$1 AND ($2::text IS NULL OR b.status=$2)
           AND ($4::timestamptz IS NULL OR (b.created_at, b.public_id::text) < ($4, $5::text))
         ORDER BY b.created_at DESC, b.public_id::text DESC LIMIT $6"
    );
    let mut rows: Vec<(DateTime<Utc>, String, Value)> = sqlx::query_as(AssertSqlSafe(sql))
        .bind(actor.user_id)
        .bind(query.status.as_deref())
        .bind(state.clock.now())
        .bind(cursor.as_ref().map(|cursor| cursor.ts))
        .bind(cursor.as_ref().map(|cursor| cursor.id.as_str()))
        .bind((limit + 1) as i64)
        .fetch_all(&state.pool)
        .await
        .map_err(database_error)?;
    let next = if rows.len() > limit {
        rows.truncate(limit);
        let (created_at, id, _) = &rows[limit - 1];
        Some(HistoryCursor::new(&scope, *created_at, id.clone()).encode()?)
    } else {
        None
    };
    let items = rows.into_iter().map(|(_, _, booking)| booking).collect();
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(Page::new(items, next)),
    )
        .into_response())
}

pub(super) async fn read(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    if !is_valid_opaque_id(&id) {
        return Err(ApiError::not_found("Booking not found"));
    }
    let mut db = state.pool.acquire().await.map_err(database_error)?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(view(&mut db, &id, actor.user_id, state.clock.now()).await?),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_accepts_only_contract_statuses() {
        for status in ["PENDING", "SUCCESS", "FAILED", "EXPIRED"] {
            let query = HistoryQuery {
                limit: None,
                cursor: None,
                status: Some(status.into()),
            };
            assert!(query.scope("owner").is_ok());
        }
        for status in ["", "CONFIRMED", "success", "PENDING,EXPIRED"] {
            let query = HistoryQuery {
                limit: None,
                cursor: None,
                status: Some(status.into()),
            };
            assert_eq!(query.scope("owner").unwrap_err().code, "INVALID_QUERY");
        }
    }

    #[test]
    fn history_cursor_contains_public_id_and_binds_owner_and_filter() {
        let mut query = HistoryQuery {
            limit: Some(1),
            cursor: None,
            status: None,
        };
        let id = Uuid::new_v4().to_string();
        let token = HistoryCursor::new(
            &query.scope("owner").unwrap(),
            DateTime::UNIX_EPOCH,
            id.clone(),
        );
        query.cursor = Some(token.encode().unwrap());
        query.limit = Some(2);
        let cursor = query
            .cursor(&query.scope("owner").unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(cursor.id, id);
        assert_eq!(cursor.ts, DateTime::UNIX_EPOCH);
        assert_eq!(
            query
                .cursor(&query.scope("other").unwrap())
                .unwrap_err()
                .code,
            "INVALID_CURSOR"
        );
        query.status = Some("PENDING".into());
        assert_eq!(
            query
                .cursor(&query.scope("owner").unwrap())
                .unwrap_err()
                .code,
            "INVALID_CURSOR"
        );
        query.cursor = Some("!".into());
        assert_eq!(
            query
                .cursor(&query.scope("owner").unwrap())
                .unwrap_err()
                .code,
            "INVALID_CURSOR"
        );
    }

    #[test]
    fn sc_x_quote_expiry_rejects_at_exact_deadline() {
        let expires_at = DateTime::UNIX_EPOCH + QUOTE_TTL;
        assert!(require_unexpired_quote(expires_at, expires_at - Duration::seconds(1)).is_ok());
        let error = require_unexpired_quote(expires_at, expires_at).unwrap_err();
        assert_eq!(error.status, StatusCode::CONFLICT);
        assert_eq!(error.code, "QUOTE_EXPIRED");
    }

    #[test]
    fn sc_x_key_expiry_domain_reuses_only_the_committed_pending_quote() {
        assert!(reuse_booking("PENDING", true).is_ok());
        for (status, matches_quote) in [("PENDING", false), ("EXPIRED", true), ("SUCCESS", true)] {
            let error = reuse_booking(status, matches_quote).unwrap_err();
            assert_eq!(error.status, StatusCode::CONFLICT);
            assert_eq!(error.code, "HOLD_ALREADY_CONSUMED");
        }
    }
}
