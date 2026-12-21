#[path = "support/be02.rs"]
mod support;

use serde_json::{Value, json};
use sqlx::PgPool;
use support::*;

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn fixture_inputs_match_the_contract(pool: PgPool) {
    let layout: (i32, i64, String) = sqlx::query_as(
        "SELECT st.layout_version, st.inventory_version, lv.seats_snapshot::text
         FROM showtimes st JOIN room_layout_versions lv
           ON lv.room_id = st.room_id AND lv.layout_version = st.layout_version
         JOIN movies m ON m.id = st.movie_id
         JOIN rooms r ON r.id = st.room_id
         WHERE st.public_id = 'shw_demo_01' AND m.public_id = 'mov_demo_01'
           AND r.public_id = 'rom_demo_01'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((layout.0, layout.1), (1, 42));
    let seats: Value = serde_json::from_str(&layout.2).unwrap();
    assert_eq!(seats[0]["seatId"], SEATS[0]);
    assert_eq!(seats[1]["seatId"], SEATS[1]);
    let inventory_ids: Vec<String> = sqlx::query_scalar(
        "SELECT s.public_id FROM showtime_seats inv JOIN seats s ON s.id = inv.seat_id
         JOIN showtimes st ON st.id = inv.showtime_id
         WHERE st.public_id = 'shw_demo_01' ORDER BY s.col_index",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(inventory_ids, SEATS);
    for (alias, role) in [
        (OWNER, "CUSTOMER"),
        (OTHER, "CUSTOMER"),
        ("stf_demo_01", "STAFF"),
        ("adm_user_01", "ADMIN"),
    ] {
        let actual: String = sqlx::query_scalar(
            "SELECT u.role FROM users u JOIN sessions s ON s.user_id = u.id
             WHERE u.public_id = $1
               AND s.token_hash = encode(sha256(convert_to('be02-test-session:' || $1, 'UTF8')), 'hex')
               AND s.revoked_at IS NULL AND s.created_at <= $2 AND s.expires_at > $2",
        )
        .bind(alias)
        .bind(Clock::at(0).0)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(actual, role);
    }

    assert!(hold(&pool, Clock::at(0), OWNER, HOLD, SEATS).await);
    let base = quote(&pool, Clock::at(1), QUOTE, None).await.unwrap();
    assert_eq!(base["pricingVersion"], 1);
    assert_eq!(base["subtotal"], 200000);
    assert_eq!(base["total"], 200000);
    assert_eq!(base["items"][0]["unitPrice"], 100000);
    let fixed = quote(&pool, Clock::at(2), PROMO_QUOTE, Some("DEMO10"))
        .await
        .unwrap();
    assert_eq!(fixed["promotionVersion"], 1);
    assert_eq!(fixed["total"], 190000);
    let percent = quote(
        &pool,
        Clock::at(3),
        "qte_demo_percent",
        Some("DEMO_PERCENT"),
    )
    .await
    .unwrap();
    assert_eq!(percent["total"], 180000);
    for (code, rejection) in [
        ("DEMO_EXPIRED", Rejection::PromotionInvalid),
        ("DEMO_INELIGIBLE", Rejection::PromotionIneligible),
        ("DEMO_BELOW_MINIMUM", Rejection::BelowMinimum),
    ] {
        assert_eq!(
            quote(&pool, Clock::at(4), "qte_invalid", Some(code)).await,
            Err(rejection)
        );
    }
    assert_eq!(count(&pool, "SELECT count(*) FROM quotes").await, 3);
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn competing_holds_acquire_all_or_none(pool: PgPool) {
    let first_seat = &SEATS[..1];
    let (a, b) = tokio::join!(
        hold(&pool, Clock::at(0), OWNER, HOLD, SEATS),
        hold(&pool, Clock::at(0), OTHER, "hld_demo_other", first_seat),
    );
    assert_ne!(a, b);
    let winner = if a { HOLD } else { "hld_demo_other" }.to_owned();
    let held = ("HELD".to_owned(), Some(winner), Some(Clock::at(600).0));
    let available = ("AVAILABLE".to_owned(), None, None);
    assert_eq!(
        inventory(&pool).await,
        vec![held.clone(), if a { held } else { available }]
    );
    assert_eq!(count(&pool, "SELECT count(*) FROM seat_holds").await, 1);
    assert_eq!(
        count(&pool, "SELECT inventory_version FROM showtimes").await,
        43
    );

    // Force the partial-update path independently of which competitor won.
    sqlx::query(
        "UPDATE showtime_seats SET status = 'AVAILABLE', held_hold_id = NULL, held_until = NULL
         WHERE seat_id = (SELECT id FROM seats WHERE public_id = 'seat_a02')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let before = inventory(&pool).await;
    assert!(!hold(&pool, Clock::at(1), OTHER, "hld_conflict", SEATS).await);
    assert_eq!(inventory(&pool).await, before);
    assert_eq!(count(&pool, "SELECT count(*) FROM seat_holds").await, 1);
    assert_eq!(
        count(&pool, "SELECT inventory_version FROM showtimes").await,
        43
    );
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn release_is_owner_scoped_and_preserves_a_newer_allocation(pool: PgPool) {
    assert!(hold(&pool, Clock::at(0), OWNER, HOLD, SEATS).await);
    let before = inventory(&pool).await;
    for release in [false, true] {
        assert_eq!(
            inspect_unbooked_hold(&pool, Clock::at(1), OTHER, HOLD, release).await,
            None
        );
    }
    assert_eq!(inventory(&pool).await, before);

    // Arrange a stale allocation pointer on the old hold's selection.
    sqlx::query(
        "UPDATE showtime_seats SET status = 'AVAILABLE', held_hold_id = NULL, held_until = NULL
         WHERE seat_id = (SELECT id FROM seats WHERE public_id = 'seat_a01')",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert!(hold(&pool, Clock::at(2), OTHER, "hld_demo_other", &[SEATS[0]]).await);
    let reassigned = inventory(&pool).await[0].clone();
    for _ in 0..2 {
        assert_eq!(
            inspect_unbooked_hold(&pool, Clock::at(3), OWNER, HOLD, true)
                .await
                .as_deref(),
            Some("RELEASED")
        );
    }
    assert_eq!(
        inventory(&pool).await,
        vec![reassigned, ("AVAILABLE".into(), None, None)]
    );
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn hold_expires_at_the_request_deadline(pool: PgPool) {
    assert!(hold(&pool, Clock::at(0), OWNER, HOLD, SEATS).await);
    assert_eq!(
        inspect_unbooked_hold(&pool, Clock::at(599), OWNER, HOLD, false)
            .await
            .as_deref(),
        Some("ACTIVE")
    );
    assert_eq!(
        inspect_unbooked_hold(&pool, Clock::at(600), OWNER, HOLD, false)
            .await
            .as_deref(),
        Some("EXPIRED")
    );
    assert_eq!(
        inventory(&pool).await,
        vec![("AVAILABLE".into(), None, None); 2]
    );
    assert!(hold(&pool, Clock::at(600), OTHER, "hld_demo_other", SEATS).await);
    assert_eq!(
        inspect_unbooked_hold(&pool, Clock::at(601), OWNER, HOLD, false)
            .await
            .as_deref(),
        Some("EXPIRED")
    );
    assert!(
        inventory(&pool)
            .await
            .iter()
            .all(|seat| seat.2 == Some(Clock::at(1200).0))
    );
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn booking_keeps_one_pending_price_snapshot_per_hold(pool: PgPool) {
    assert!(hold(&pool, Clock::at(0), OWNER, HOLD, SEATS).await);
    let snapshot = quote(&pool, Clock::at(1), QUOTE, None).await.unwrap();
    assert_eq!(
        book(&pool, Clock::at(2), OTHER, QUOTE).await,
        Err(Rejection::HoldUnavailable)
    );
    let (first, retry) = tokio::join!(
        book(&pool, Clock::at(3), OWNER, QUOTE),
        book(&pool, Clock::at(3), OWNER, QUOTE),
    );
    let booking = first.unwrap();
    assert_eq!(retry, Ok(booking));
    sqlx::query("UPDATE be02_demo.pricing SET unit_price = 120000, version = 2")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(book(&pool, Clock::at(4), OWNER, QUOTE).await, Ok(booking));

    let duplicate = sqlx::query(
        "INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal,
                               discount_amount, total_amount, expires_at)
         SELECT user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount,
                total_amount, expires_at FROM bookings WHERE id = $1",
    )
    .bind(booking)
    .execute(&pool)
    .await
    .unwrap_err();
    assert_eq!(
        duplicate.as_database_error().unwrap().constraint(),
        Some("uq_bookings_hold_id")
    );
    let rewrite = sqlx::query(
        "UPDATE bookings SET quote_snapshot = '{}', total_amount = 240000, subtotal = 240000 WHERE id = $1",
    )
    .bind(booking)
    .execute(&pool)
    .await
    .unwrap_err();
    assert_eq!(
        rewrite.as_database_error().unwrap().code().as_deref(),
        Some("23514")
    );
    let row: (String, i64, i64, i64, String, chrono::DateTime<chrono::Utc>) = sqlx::query_as(
        "SELECT status, subtotal, discount_amount, total_amount, quote_snapshot::text, expires_at
         FROM bookings WHERE id = $1 AND public_id = 'bkg_demo_01'",
    )
    .bind(booking)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        (row.0.as_str(), row.1, row.2, row.3),
        ("PENDING", 200000, 0, 200000)
    );
    assert_eq!(serde_json::from_str::<Value>(&row.4).unwrap(), snapshot);
    assert_eq!(row.5, Clock::at(600).0);
    assert_eq!(
        count(
            &pool,
            "SELECT count(*) FROM booking_items WHERE unit_price = 100000 AND price = 100000"
        )
        .await,
        2
    );
    assert!(inventory(&pool).await.iter().all(|seat| seat.0 == "HELD"));
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn booking_rejects_stale_quotes_and_expired_allocations(pool: PgPool) {
    assert!(hold(&pool, Clock::at(0), OWNER, HOLD, SEATS).await);
    quote(&pool, Clock::at(1), QUOTE, None).await.unwrap();
    quote(&pool, Clock::at(2), PROMO_QUOTE, Some("DEMO10"))
        .await
        .unwrap();
    assert_eq!(
        book(&pool, Clock::at(3), OWNER, QUOTE).await,
        Err(Rejection::QuoteStale)
    );
    sqlx::query("UPDATE be02_demo.promotions SET version = 2 WHERE code = 'DEMO10'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        book(&pool, Clock::at(4), OWNER, PROMO_QUOTE).await,
        Err(Rejection::QuoteStale)
    );
    quote(&pool, Clock::at(5), "qte_demo_versioned", None)
        .await
        .unwrap();
    sqlx::query("UPDATE be02_demo.pricing SET version = 2")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        book(&pool, Clock::at(6), OWNER, "qte_demo_versioned").await,
        Err(Rejection::QuoteStale)
    );
    quote(&pool, Clock::at(7), "qte_demo_current", None)
        .await
        .unwrap();
    assert_eq!(
        book(&pool, Clock::at(307), OWNER, "qte_demo_current").await,
        Err(Rejection::QuoteExpired)
    );
    assert!(inventory(&pool).await.iter().all(|seat| seat.0 == "HELD"));
    assert_eq!(
        book(&pool, Clock::at(600), OWNER, "qte_demo_current").await,
        Err(Rejection::HoldExpired)
    );
    assert_eq!(
        inventory(&pool).await,
        vec![("AVAILABLE".into(), None, None); 2]
    );
    assert_eq!(count(&pool, "SELECT count(*) FROM bookings").await, 0);
}

async fn pending_payment(pool: &PgPool) {
    assert!(hold(pool, Clock::at(0), OWNER, HOLD, SEATS).await);
    quote(pool, Clock::at(1), QUOTE, None).await.unwrap();
    book(pool, Clock::at(2), OWNER, QUOTE).await.unwrap();
    start_demo_payment(pool).await;
}

async fn payment_state(pool: &PgPool) -> (String, String, String, String, String, String) {
    sqlx::query_as(
        "SELECT b.status, p.status, h.status, p.provider_outcome, p.reconciliation_status, b.ticket_issuance_status
         FROM payments p JOIN bookings b ON b.id = p.booking_id JOIN seat_holds h ON h.id = b.hold_id",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn expect_event(pool: &PgPool, event: &str, seconds: i64, reason: Option<&str>) {
    let mut payload = json!({
        "bookingId": BOOKING,
        "paymentId": fixture_id(pool, PAYMENT).await,
    });
    if let Some(reason) = reason {
        payload["reason"] = json!(reason);
    }
    let record: (String, String, String, i32, i32, chrono::DateTime<chrono::Utc>, String, String) =
        sqlx::query_as(
            "SELECT event_id::text, event_type, aggregate_id::text, aggregate_version,
                    schema_version, occurred_at, correlation_id, payload::text FROM payment_domain_events",
        )
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(record.0, fixture_id(pool, event).await);
    assert_eq!(record.1, event);
    assert_eq!(record.2, fixture_id(pool, PAYMENT).await);
    assert_eq!(record.3, 1);
    assert_eq!(record.4, 1);
    assert_eq!(record.5, Clock::at(seconds).0);
    assert_eq!(record.6, CORRELATION);
    assert_eq!(serde_json::from_str::<Value>(&record.7).unwrap(), payload);
    assert_eq!(
        count(pool, "SELECT count(*) FROM payment_domain_events").await,
        1
    );
    assert_eq!(count(pool, "SELECT count(*) FROM tickets").await, 0);
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn confirmed_payment_and_event_commit_or_roll_back_together(pool: PgPool) {
    pending_payment(&pool).await;
    let initial = payment_state(&pool).await;
    let initial_inventory = inventory(&pool).await;
    let mut tx = pool.begin().await.unwrap();
    assert!(
        apply_demo_payment(&mut tx, Clock::at(120), SandboxSimulation::Confirmed)
            .await
            .unwrap()
    );
    let uncommitted: i64 = sqlx::query_scalar("SELECT count(*) FROM payment_domain_events")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(uncommitted, 1);
    assert_eq!(
        count(&pool, "SELECT count(*) FROM payment_domain_events").await,
        0
    );
    assert_eq!(payment_state(&pool).await, initial);
    tx.rollback().await.unwrap();
    assert_eq!(payment_state(&pool).await, initial);
    assert_eq!(inventory(&pool).await, initial_inventory);
    assert_eq!(
        count(&pool, "SELECT count(*) FROM payment_domain_events").await,
        0
    );

    let mut tx = pool.begin().await.unwrap();
    assert!(
        apply_demo_payment(&mut tx, Clock::at(599), SandboxSimulation::Confirmed)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
    let state = payment_state(&pool).await;
    assert_eq!(
        (
            state.0.as_str(),
            state.1.as_str(),
            state.2.as_str(),
            state.3.as_str(),
            state.5.as_str()
        ),
        ("SUCCESS", "SUCCESS", "CONSUMED", "SUCCESS", "PENDING")
    );
    assert_eq!(inventory(&pool).await, vec![("SOLD".into(), None, None); 2]);
    let mut retry = pool.begin().await.unwrap();
    assert!(
        !apply_demo_payment(&mut retry, Clock::at(600), SandboxSimulation::Confirmed)
            .await
            .unwrap()
    );
    retry.commit().await.unwrap();
    expect_event(&pool, "EVT-PAYMENT-CONFIRMED", 599, None).await;
}

async fn expect_failed_payment(
    pool: &PgPool,
    at: i64,
    result: SandboxSimulation,
    status: &str,
    provider_outcome: &str,
    resolution: &str,
    reason: &str,
) {
    let mut tx = pool.begin().await.unwrap();
    assert!(
        apply_demo_payment(&mut tx, Clock::at(at), result)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
    let (booking, payment, hold, outcome, reconciliation, issuance) = payment_state(pool).await;
    assert_eq!(
        (booking.as_str(), payment.as_str(), hold.as_str()),
        (status, status, "EXPIRED")
    );
    assert_eq!(
        (outcome.as_str(), reconciliation.as_str(), issuance.as_str()),
        (provider_outcome, resolution, "NOT_REQUESTED")
    );
    assert_eq!(
        inventory(pool).await,
        vec![("AVAILABLE".into(), None, None); 2]
    );
    assert_eq!(
        count(
            pool,
            "SELECT count(*) FROM booking_items WHERE status = 'RELEASED'"
        )
        .await,
        2
    );
    expect_event(pool, "EVT-PAYMENT-FAILED", at, Some(reason)).await;
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn verified_provider_cancellation_releases_seats_and_emits_failure(pool: PgPool) {
    pending_payment(&pool).await;
    let initial_state = payment_state(&pool).await;
    let initial_inventory = inventory(&pool).await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "ALTER TABLE payment_domain_events ADD CONSTRAINT test_event_write_failure CHECK (false)",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    let failure = apply_demo_payment(&mut tx, Clock::at(120), SandboxSimulation::Cancelled)
        .await
        .unwrap_err();
    assert_eq!(
        failure.as_database_error().unwrap().constraint(),
        Some("test_event_write_failure")
    );
    tx.rollback().await.unwrap();
    assert_eq!(payment_state(&pool).await, initial_state);
    assert_eq!(inventory(&pool).await, initial_inventory);
    assert_eq!(
        count(&pool, "SELECT count(*) FROM payment_domain_events").await,
        0
    );
    expect_failed_payment(
        &pool,
        120,
        SandboxSimulation::Cancelled,
        "FAILED",
        "FAILED",
        "NONE",
        "PROVIDER_CANCELLED",
    )
    .await;
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn expiry_wins_at_the_exact_hold_deadline(pool: PgPool) {
    pending_payment(&pool).await;
    expect_failed_payment(
        &pool,
        600,
        SandboxSimulation::Confirmed,
        "EXPIRED",
        "SUCCESS",
        "REQUIRED",
        "PAYMENT_EXPIRED",
    )
    .await;
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn payment_deadline_expires_an_unverified_payment(pool: PgPool) {
    pending_payment(&pool).await;
    sqlx::query("UPDATE payments SET expires_at = $1")
        .bind(Clock::at(450).0)
        .execute(&pool)
        .await
        .unwrap();
    let mut tx = pool.begin().await.unwrap();
    assert!(
        !apply_demo_payment(&mut tx, Clock::at(449), SandboxSimulation::NoResult)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
    assert_eq!(
        count(&pool, "SELECT count(*) FROM payment_domain_events").await,
        0
    );
    expect_failed_payment(
        &pool,
        450,
        SandboxSimulation::NoResult,
        "EXPIRED",
        "UNKNOWN",
        "NONE",
        "PAYMENT_EXPIRED",
    )
    .await;
}

#[sqlx::test(
    migrations = "../../sql/migrations",
    fixtures("be02", "be02_contract_ids")
)]
async fn cancelled_showtime_fences_fulfillment(pool: PgPool) {
    pending_payment(&pool).await;
    sqlx::query("UPDATE showtimes SET status = 'CANCELLED', cancellation_status = 'PROCESSING'")
        .execute(&pool)
        .await
        .unwrap();
    expect_failed_payment(
        &pool,
        120,
        SandboxSimulation::Confirmed,
        "EXPIRED",
        "SUCCESS",
        "REQUIRED",
        "SHOWTIME_CANCELLED",
    )
    .await;
}
