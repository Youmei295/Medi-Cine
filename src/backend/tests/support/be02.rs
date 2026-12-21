//! TEST / DEMO ONLY. Transaction probes for the booking persistence contract.

use chrono::{DateTime, TimeDelta, TimeZone, Utc};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};

pub const OWNER: &str = "usr_demo_01";
pub const OTHER: &str = "usr_demo_02";
pub const HOLD: &str = "hld_demo_01";
pub const QUOTE: &str = "qte_demo_01";
pub const PROMO_QUOTE: &str = "qte_demo_02";
pub const BOOKING: &str = "bkg_demo_01";
pub const PAYMENT: &str = "pay_demo_01";
pub const SEATS: &[&str] = &["seat_a01", "seat_a02"];
pub const CORRELATION: &str = "req_demo_payment_01";

#[derive(Clone, Copy)]
pub struct Clock(pub DateTime<Utc>);

impl Clock {
    pub fn at(seconds: i64) -> Self {
        Self(Utc.with_ymd_and_hms(2026, 11, 20, 10, 0, 0).unwrap() + TimeDelta::seconds(seconds))
    }
}

pub async fn lock_showtime(db: &mut PgConnection) -> (i64, String) {
    sqlx::query_as("SELECT id, status FROM showtimes WHERE public_id = 'shw_demo_01' FOR UPDATE")
        .fetch_one(db)
        .await
        .unwrap()
}

async fn advance_inventory(db: &mut PgConnection, showtime: i64) {
    sqlx::query("UPDATE showtimes SET inventory_version = inventory_version + 1 WHERE id = $1")
        .bind(showtime)
        .execute(db)
        .await
        .unwrap();
}

pub async fn hold(pool: &PgPool, clock: Clock, actor: &str, alias: &str, seats: &[&str]) -> bool {
    let mut tx = pool.begin().await.unwrap();
    let (showtime, status) = lock_showtime(&mut tx).await;
    assert_eq!(status, "ACTIVE");
    let deadline = clock.0 + TimeDelta::seconds(600);
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO seat_holds (public_id, user_id, showtime_id, created_at, expires_at)
         SELECT $1, id, $2, $3, $4 FROM users
         WHERE public_id = $5 AND role = 'CUSTOMER' RETURNING id",
    )
    .bind(alias)
    .bind(showtime)
    .bind(clock.0)
    .bind(deadline)
    .bind(actor)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    let claimed = sqlx::query(
        "UPDATE showtime_seats inv SET status = 'HELD', held_hold_id = $1, held_until = $2
         FROM seats s WHERE inv.seat_id = s.id AND inv.showtime_id = $3
           AND inv.status = 'AVAILABLE' AND s.is_active AND s.retired_at IS NULL
           AND s.public_id = ANY($4::text[])",
    )
    .bind(id)
    .bind(deadline)
    .bind(showtime)
    .bind(seats)
    .execute(&mut *tx)
    .await
    .unwrap();
    if seats.is_empty() || claimed.rows_affected() != seats.len() as u64 {
        tx.rollback().await.unwrap();
        return false;
    }
    advance_inventory(&mut tx, showtime).await;
    tx.commit().await.unwrap();
    true
}

async fn owned_hold(
    db: &mut PgConnection,
    actor: &str,
    alias: &str,
) -> Option<(i64, String, DateTime<Utc>)> {
    sqlx::query_as(
        "SELECT h.id, h.status, h.expires_at FROM seat_holds h JOIN users u ON u.id = h.user_id
         WHERE h.public_id = $1 AND u.public_id = $2 FOR UPDATE OF h",
    )
    .bind(alias)
    .bind(actor)
    .fetch_optional(db)
    .await
    .unwrap()
}

async fn finish_hold(
    db: &mut PgConnection,
    showtime: i64,
    hold: i64,
    hold_status: &str,
    seat_status: &str,
) {
    sqlx::query("UPDATE seat_holds SET status = $1 WHERE id = $2 AND status = 'ACTIVE'")
        .bind(hold_status)
        .bind(hold)
        .execute(&mut *db)
        .await
        .unwrap();
    let changed = sqlx::query(
        "UPDATE showtime_seats SET status = $1, held_hold_id = NULL, held_until = NULL
         WHERE showtime_id = $2 AND held_hold_id = $3 AND status = 'HELD'",
    )
    .bind(seat_status)
    .bind(showtime)
    .bind(hold)
    .execute(&mut *db)
    .await
    .unwrap();
    if changed.rows_affected() > 0 {
        advance_inventory(db, showtime).await;
    }
}

pub async fn inspect_unbooked_hold(
    pool: &PgPool,
    clock: Clock,
    actor: &str,
    alias: &str,
    release: bool,
) -> Option<String> {
    let mut tx = pool.begin().await.unwrap();
    let (showtime, _) = lock_showtime(&mut tx).await;
    let (id, mut status, deadline) = owned_hold(&mut tx, actor, alias).await?;
    if status == "ACTIVE" && (clock.0 >= deadline || release) {
        let booked: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT FROM bookings WHERE hold_id = $1)")
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert!(!booked, "this probe only handles unbooked holds");
        status = if clock.0 >= deadline {
            "EXPIRED"
        } else {
            "RELEASED"
        }
        .into();
        finish_hold(&mut tx, showtime, id, &status, "AVAILABLE").await;
    }
    tx.commit().await.unwrap();
    Some(status)
}

pub async fn inventory(pool: &PgPool) -> Vec<(String, Option<String>, Option<DateTime<Utc>>)> {
    sqlx::query_as(
        "SELECT inv.status, h.public_id::text, inv.held_until
         FROM showtime_seats inv JOIN seats s ON s.id = inv.seat_id
         JOIN showtimes st ON st.id = inv.showtime_id
         LEFT JOIN seat_holds h ON h.id = inv.held_hold_id
         WHERE st.public_id = 'shw_demo_01' ORDER BY s.col_index",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

pub async fn fixture_id(pool: &PgPool, alias: &str) -> String {
    sqlx::query_scalar("SELECT be02_demo.id($1)::text")
        .bind(alias)
        .fetch_one(pool)
        .await
        .unwrap()
}

pub async fn count(pool: &PgPool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Rejection {
    HoldUnavailable,
    HoldExpired,
    QuoteExpired,
    QuoteStale,
    PromotionInvalid,
    PromotionIneligible,
    BelowMinimum,
}

pub async fn quote(
    pool: &PgPool,
    clock: Clock,
    alias: &str,
    code: Option<&str>,
) -> Result<Value, Rejection> {
    let mut tx = pool.begin().await.unwrap();
    lock_showtime(&mut tx).await;
    let (hold, status, hold_deadline) = owned_hold(&mut tx, OWNER, HOLD).await.unwrap();
    assert_eq!(status, "ACTIVE");
    let (version, unit, minimum): (i32, i64, i64) = sqlx::query_as(
        "SELECT version, unit_price, minimum_payable FROM be02_demo.pricing
         WHERE seat_type = 'REGULAR' AND category = 'WEEKEND' FOR SHARE",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    let subtotal = unit * 2;
    let (promotion_version, discount) = if let Some(code) = code {
        let (version, kind, value, minimum_subtotal): (i32, String, i64, i64) = sqlx::query_as(
            "SELECT version, discount_type, discount_value, minimum_subtotal
             FROM be02_demo.promotions WHERE code = $1 AND starts_at <= $2 AND $2 < ends_at
             FOR SHARE",
        )
        .bind(code)
        .bind(clock.0)
        .fetch_optional(&mut *tx)
        .await
        .unwrap()
        .ok_or(Rejection::PromotionInvalid)?;
        if subtotal < minimum_subtotal {
            return Err(Rejection::PromotionIneligible);
        }
        let discount = if kind == "PERCENTAGE" {
            (subtotal * value + 5000) / 10000
        } else {
            value
        };
        (Some(version), discount)
    } else {
        (None, 0)
    };
    let total = subtotal - discount;
    if total < minimum {
        return Err(Rejection::BelowMinimum);
    }
    let deadline = hold_deadline.min(clock.0 + TimeDelta::seconds(300));
    if clock.0 >= deadline {
        return Err(Rejection::HoldExpired);
    }
    let items: Vec<_> = SEATS
        .iter()
        .zip(["A1", "A2"])
        .enumerate()
        .map(|(index, (seat, label))| {
            let seat_discount = discount / 2 + if index == 0 { discount % 2 } else { 0 };
            json!({"seatId": seat, "seatLabel": label, "seatType": "REGULAR",
                   "unitPrice": unit, "discount": seat_discount, "payable": unit - seat_discount})
        })
        .collect();
    let snapshot = json!({
        "id": alias, "holdId": HOLD, "showtimeId": "shw_demo_01", "movieId": "mov_demo_01",
        "movieTitle": "Example Film", "roomId": "rom_demo_01", "roomName": "TEST Demo Room",
        "startsAt": "2026-11-21T12:00:00Z", "items": items, "subtotal": subtotal,
        "discount": discount, "total": total, "currency": "VND", "promotionCode": code,
        "pricingVersion": version, "promotionVersion": promotion_version,
        "serverTime": clock.0, "expiresAt": deadline,
        "remainingSeconds": (deadline - clock.0).num_seconds()
    });
    sqlx::query(
        "INSERT INTO quotes (public_id, hold_id, showtime_id, promotion_code, pricing_version,
                             promotion_version, subtotal, discount_amount, total_amount, snapshot,
                             created_at, expires_at)
         SELECT $1, id, showtime_id, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9, $10
         FROM seat_holds WHERE id = $11",
    )
    .bind(alias)
    .bind(code)
    .bind(version)
    .bind(promotion_version)
    .bind(subtotal)
    .bind(discount)
    .bind(total)
    .bind(snapshot.to_string())
    .bind(clock.0)
    .bind(deadline)
    .bind(hold)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    Ok(snapshot)
}

pub async fn book(pool: &PgPool, clock: Clock, actor: &str, quote: &str) -> Result<i64, Rejection> {
    let mut tx = pool.begin().await.unwrap();
    let (showtime, showtime_status) = lock_showtime(&mut tx).await;
    let (hold, status, expires_at) = owned_hold(&mut tx, actor, HOLD)
        .await
        .ok_or(Rejection::HoldUnavailable)?;
    let existing: Option<(i64, bool)> = sqlx::query_as(
        "SELECT b.id, q.public_id = $2
         FROM bookings b JOIN quotes q ON q.id = b.quote_id WHERE b.hold_id = $1",
    )
    .bind(hold)
    .bind(quote)
    .fetch_optional(&mut *tx)
    .await
    .unwrap();
    if let Some((id, same_quote)) = existing {
        return same_quote.then_some(id).ok_or(Rejection::QuoteStale);
    }
    if status == "ACTIVE" && clock.0 >= expires_at {
        finish_hold(&mut tx, showtime, hold, "EXPIRED", "AVAILABLE").await;
        tx.commit().await.unwrap();
        return Err(Rejection::HoldExpired);
    }
    if status != "ACTIVE" || showtime_status != "ACTIVE" {
        return Err(Rejection::HoldUnavailable);
    }
    let (quote_id, deadline, current): (i64, DateTime<Utc>, bool) = sqlx::query_as(
        "SELECT q.id, q.expires_at,
           q.pricing_version = p.version
           AND (q.promotion_code IS NULL OR EXISTS (
             SELECT FROM be02_demo.promotions promo WHERE promo.code = q.promotion_code
               AND promo.version = q.promotion_version AND promo.starts_at <= $3 AND $3 < promo.ends_at
           ))
           AND NOT EXISTS (SELECT FROM quotes newer WHERE newer.hold_id = q.hold_id AND newer.id > q.id)
         FROM quotes q CROSS JOIN be02_demo.pricing p
         WHERE q.hold_id = $1 AND q.public_id = $2
           AND p.seat_type = 'REGULAR' AND p.category = 'WEEKEND' FOR SHARE OF p",
    )
    .bind(hold)
    .bind(quote)
    .bind(clock.0)
    .fetch_optional(&mut *tx)
    .await
    .unwrap()
    .ok_or(Rejection::QuoteStale)?;
    if clock.0 >= deadline {
        return Err(Rejection::QuoteExpired);
    }
    if !current {
        return Err(Rejection::QuoteStale);
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO bookings (public_id, user_id, hold_id, quote_id, quote_snapshot,
                               subtotal, discount_amount, total_amount, status, created_at, expires_at)
         SELECT $1, h.user_id, h.id, q.id, q.snapshot, q.subtotal, q.discount_amount,
                q.total_amount, 'PENDING', $2, h.expires_at
         FROM quotes q JOIN seat_holds h ON h.id = q.hold_id WHERE q.id = $3 RETURNING bookings.id",
    )
    .bind(BOOKING)
    .bind(clock.0)
    .bind(quote_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    let items = sqlx::query(
        "INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price)
         SELECT $1, inv.id, (line->>'unitPrice')::bigint,
                (line->>'discount')::bigint, (line->>'payable')::bigint
         FROM quotes q CROSS JOIN LATERAL jsonb_array_elements(q.snapshot->'items') AS rows(line)
         JOIN seats s ON s.public_id = line->>'seatId'
         JOIN showtime_seats inv ON inv.seat_id = s.id AND inv.showtime_id = $3
         WHERE q.id = $2 AND inv.held_hold_id = $4 AND inv.status = 'HELD'",
    )
    .bind(id)
    .bind(quote_id)
    .bind(showtime)
    .bind(hold)
    .execute(&mut *tx)
    .await
    .unwrap();
    if items.rows_affected() != 2 {
        tx.rollback().await.unwrap();
        return Err(Rejection::HoldUnavailable);
    }
    tx.commit().await.unwrap();
    Ok(id)
}

/// TEST / DEMO SIMULATION. No merchant, signatures, network calls or real payment URLs.
#[derive(Clone, Copy)]
pub enum SandboxSimulation {
    Confirmed,
    Cancelled,
    NoResult,
}

pub async fn start_demo_payment(pool: &PgPool) {
    sqlx::query(
        "INSERT INTO payments (public_id, booking_id, gateway, transaction_ref,
                               amount, expires_at, session_status, checkout_url)
         SELECT be02_demo.id($1), id, 'MOCK_GATEWAY', 'TEST-DEMO-pay_demo_01',
                total_amount, expires_at, 'READY', 'https://gateway-demo.example.invalid/checkout'
         FROM bookings WHERE public_id = $2",
    )
    .bind(PAYMENT)
    .bind(BOOKING)
    .execute(pool)
    .await
    .unwrap();
}

pub async fn apply_demo_payment(
    db: &mut PgConnection,
    clock: Clock,
    simulation: SandboxSimulation,
) -> Result<bool, sqlx::Error> {
    let (showtime, showtime_status) = lock_showtime(db).await;
    let (payment, booking, hold, hold_deadline, payment_deadline, state): (
        i64,
        i64,
        i64,
        DateTime<Utc>,
        DateTime<Utc>,
        String,
    ) = sqlx::query_as(
        "SELECT p.id, b.id, h.id, h.expires_at, p.expires_at, p.status
         FROM payments p JOIN bookings b ON b.id = p.booking_id
         JOIN seat_holds h ON h.id = b.hold_id
         WHERE p.public_id = be02_demo.id($1) FOR UPDATE OF p, b, h",
    )
    .bind(PAYMENT)
    .fetch_one(&mut *db)
    .await
    .unwrap();
    if state != "PENDING" {
        return Ok(false);
    }

    let (status, reason) = if showtime_status == "CANCELLED" {
        ("EXPIRED", Some("SHOWTIME_CANCELLED"))
    } else if clock.0 >= hold_deadline.min(payment_deadline) {
        ("EXPIRED", Some("PAYMENT_EXPIRED"))
    } else {
        match simulation {
            SandboxSimulation::Confirmed => ("SUCCESS", None),
            SandboxSimulation::Cancelled => ("FAILED", Some("PROVIDER_CANCELLED")),
            SandboxSimulation::NoResult => return Ok(false),
        }
    };
    let outcome = match simulation {
        SandboxSimulation::Confirmed => "SUCCESS",
        SandboxSimulation::Cancelled => "FAILED",
        SandboxSimulation::NoResult => "UNKNOWN",
    };
    let success = status == "SUCCESS";
    let late_collection = outcome == "SUCCESS" && !success;
    if success {
        let allocated: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM booking_items bi JOIN showtime_seats inv ON inv.id = bi.showtime_seat_id
             WHERE bi.booking_id = $1 AND bi.status = 'ACTIVE' AND inv.status = 'HELD'
               AND inv.held_hold_id = $2 AND inv.held_until > $3",
        )
        .bind(booking)
        .bind(hold)
        .bind(clock.0)
        .fetch_one(&mut *db)
        .await
        .unwrap();
        assert_eq!(allocated, 2);
    } else {
        sqlx::query("UPDATE booking_items SET status = 'RELEASED' WHERE booking_id = $1")
            .bind(booking)
            .execute(&mut *db)
            .await
            .unwrap();
    }
    finish_hold(
        db,
        showtime,
        hold,
        if success { "CONSUMED" } else { "EXPIRED" },
        if success { "SOLD" } else { "AVAILABLE" },
    )
    .await;

    let resolution = if late_collection { "REQUIRED" } else { "NONE" };
    sqlx::query(
        "UPDATE bookings SET status = $1, failure_reason = $2, ticket_issuance_status = $3,
                             resolution_status = $4 WHERE id = $5",
    )
    .bind(status)
    .bind(reason)
    .bind(if success { "PENDING" } else { "NOT_REQUESTED" })
    .bind(resolution)
    .bind(booking)
    .execute(&mut *db)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE payments SET status = $1, provider_outcome = $2, verification_status = $3,
                             reconciliation_status = $4, paid_at = $5 WHERE id = $6",
    )
    .bind(status)
    .bind(outcome)
    .bind(if outcome == "UNKNOWN" {
        "UNVERIFIED"
    } else {
        "VERIFIED"
    })
    .bind(resolution)
    .bind((outcome == "SUCCESS").then_some(clock.0))
    .bind(payment)
    .execute(&mut *db)
    .await
    .unwrap();
    let event_type = if success {
        "EVT-PAYMENT-CONFIRMED"
    } else {
        "EVT-PAYMENT-FAILED"
    };
    sqlx::query(
        "INSERT INTO payment_domain_events
           (event_id, event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload)
         SELECT be02_demo.id($1), $2, p.public_id, 1, $3, $4,
                jsonb_strip_nulls(jsonb_build_object('paymentId', p.public_id,
                  'bookingId', b.public_id, 'reason', $5::text))
         FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.id = $6",
    )
    .bind(event_type)
    .bind(event_type)
    .bind(clock.0)
    .bind(CORRELATION)
    .bind(reason)
    .bind(payment)
    .execute(db)
    .await?;
    Ok(true)
}
