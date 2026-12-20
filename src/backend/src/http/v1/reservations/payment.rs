use std::net::SocketAddr;

use axum::{
    Extension, Json,
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use crate::{
    http::{
        auth::{AdminActor, CustomerActor},
        request_id::current_request_id,
        v1_error::ApiError,
    },
    infrastructure::payment::{PaymentGatewayClient, ProviderResult},
    jobs::cancellation::queue_refund,
    state::AppState,
};

use super::{Mutation, RetryKey, booking::check_amount, database_error, hold, input, resource_id};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PaymentInput {}

#[derive(FromRow)]
struct PaymentSession {
    id: i64,
    public_id: String,
    status: String,
    session_status: String,
    gateway: String,
    provider_merchant_code: Option<String>,
    transaction_ref: String,
    provider_created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

pub(super) async fn initiate(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    Path(booking_id): Path<String>,
    headers: HeaderMap,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    body: Result<crate::http::extract::StrictJson<PaymentInput>, ApiError>,
) -> Result<Mutation, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    input(body)?;
    resource_id(&booking_id)?;
    let retry = RetryKey::new(&headers, actor.user_id, "initiatePayment", &booking_id)?;
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    if let Some(result) = retry.check(&mut tx, state.clock.now()).await? {
        return Ok(result);
    }
    state
        .rate_limiters
        .check_payment_initiate(actor.user_id, state.clock.now())?;
    // Resolve the owner-scoped booking from PostgreSQL before starting a payment.
    // A client could have lost the createBooking response after the booking committed.
    let (booking, hold, showtime): (i64, i64, i64) = sqlx::query_as(
        "SELECT b.id, h.id, h.showtime_id FROM bookings b JOIN seat_holds h ON h.id=b.hold_id
         WHERE b.public_id::text=$1 AND b.user_id=$2",
    )
    .bind(&booking_id)
    .bind(actor.user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(database_error)?
    .ok_or_else(|| ApiError::not_found("Booking not found"))?;
    let showtime_status = hold::lock_showtime(&mut tx, showtime).await?;
    let now = state.clock.now();
    let (status, amount, hold_status, expires_at): (String, i64, String, DateTime<Utc>) = sqlx::query_as(
        "SELECT b.status, b.total_amount, h.status, LEAST(b.expires_at, h.expires_at, st.start_time)
         FROM bookings b JOIN seat_holds h ON h.id=b.hold_id JOIN showtimes st ON st.id=h.showtime_id WHERE b.id=$1",
    ).bind(booking).fetch_one(&mut *tx).await.map_err(database_error)?;
    if status != "PENDING" {
        return Err(ApiError::conflict(
            "BOOKING_NOT_PENDING",
            "Booking is no longer pending",
        ));
    }
    if hold_status != "ACTIVE" || now >= expires_at || showtime_status != "ACTIVE" {
        if hold_status == "ACTIVE" && now >= expires_at {
            hold::expire(&mut tx, hold, showtime, now).await?;
            tx.commit().await.map_err(database_error)?;
        }
        return Err(ApiError::conflict(
            "HOLD_EXPIRED",
            "A live hold and active showtime are required",
        ));
    }
    check_amount(amount)?;
    let provider = state.payment_provider.as_ref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "PAYMENT_SANDBOX_UNAVAILABLE",
            "Payment provider is unavailable",
        )
    })?;
    let new = sqlx::query(
        "INSERT INTO payments (booking_id, gateway, transaction_ref, amount, expires_at, provider_merchant_code, provider_created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (booking_id) DO NOTHING",
    )
    .bind(booking)
    .bind(provider.gateway())
    .bind(Uuid::new_v4().simple().to_string())
    .bind(amount)
    .bind(expires_at)
    .bind(provider.merchant())
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?
    .rows_affected()
        == 1;
    let pending = session(&mut tx, booking).await?;
    if pending.session_status == "READY" {
        let result = Mutation::new(
            StatusCode::OK,
            view(&mut tx, &pending.public_id, Some(actor.user_id), now).await?,
        );
        retry.save(&mut tx, now, &result).await?;
        tx.commit().await.map_err(database_error)?;
        return Ok(result);
    }

    // The logical payment and its provider reference are durable before building the checkout.
    tx.commit().await.map_err(database_error)?;
    let checkout_url = if pending.gateway == provider.gateway()
        && pending.provider_merchant_code.as_deref() == Some(provider.merchant())
    {
        let ip = connect_info.map(|Extension(ConnectInfo(addr))| addr.ip());
        provider
            .initiate_payment(
                &pending.transaction_ref,
                amount,
                pending.provider_created_at,
                pending.expires_at,
                ip,
            )
            .await
    } else {
        None
    };
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    if let Some(result) = retry.check(&mut tx, state.clock.now()).await? {
        return Ok(result);
    }
    let showtime_status = hold::lock_showtime(&mut tx, showtime).await?;
    let now = state.clock.now();
    let current = session(&mut tx, booking).await?;
    let response_status = if current.status != "PENDING"
        || now >= current.expires_at
        || showtime_status != "ACTIVE"
    {
        if current.status == "PENDING" && now >= current.expires_at {
            hold::expire(&mut tx, hold, showtime, now).await?;
        }
        StatusCode::OK
    } else if current.session_status == "READY" {
        StatusCode::OK
    } else {
        let checkout_state = if checkout_url.is_some() {
            "READY"
        } else {
            "UNAVAILABLE"
        };
        sqlx::query("UPDATE payments SET session_status=$2, checkout_url=$3 WHERE id=$1")
            .bind(current.id)
            .bind(checkout_state)
            .bind(&checkout_url)
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        if checkout_url.is_none() {
            StatusCode::ACCEPTED
        } else if new {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        }
    };
    let result = Mutation::new(
        response_status,
        view(&mut tx, &current.public_id, Some(actor.user_id), now).await?,
    );
    retry.save(&mut tx, now, &result).await?;
    tx.commit().await.map_err(database_error)?;
    Ok(result)
}

async fn session(db: &mut PgConnection, booking: i64) -> Result<PaymentSession, ApiError> {
    sqlx::query_as(
        "SELECT id, public_id::text, status, session_status, gateway, provider_merchant_code, transaction_ref, provider_created_at, expires_at
                    FROM payments WHERE booking_id=$1",
    )
    .bind(booking)
    .fetch_one(db)
    .await
    .map_err(database_error)
}

async fn view(
    db: &mut PgConnection,
    id: &str,
    owner: Option<i64>,
    now: DateTime<Utc>,
) -> Result<Value, ApiError> {
    resource_id(id)?;
    sqlx::query_scalar(
        "SELECT jsonb_build_object('id', p.public_id, 'bookingId', b.public_id, 'status', p.status,
           'providerOutcome', p.provider_outcome, 'verificationStatus', p.verification_status,
           'sessionStatus', p.session_status, 'checkoutUrl', p.checkout_url, 'amount', p.amount,
           'currency', p.currency, 'serverTime', to_char($3::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'expiresAt', to_char(p.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),
           'reconciliationStatus', p.reconciliation_status, 'resolutionReason', p.resolution_reason,
           'refundStatus', p.refund_status, 'refundedAmount', p.refunded_amount)
         FROM payments p JOIN bookings b ON b.id=p.booking_id
         WHERE p.public_id::text=$1 AND ($2::bigint IS NULL OR b.user_id=$2)",
    )
    .bind(id)
    .bind(owner)
    .bind(now)
    .fetch_optional(db)
    .await
    .map_err(database_error)?
    .ok_or_else(|| ApiError::not_found("Payment not found"))
}

pub(super) async fn read(
    State(state): State<AppState>,
    actor: Result<CustomerActor, ApiError>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let CustomerActor(actor) = super::auth(actor)?;
    state
        .rate_limiters
        .check_payment_query(actor.user_id, state.clock.now())?;
    let mut db = state.pool.acquire().await.map_err(database_error)?;
    Ok(Json(
        view(&mut db, &id, Some(actor.user_id), state.clock.now()).await?,
    ))
}

pub(super) async fn read_admin(
    State(state): State<AppState>,
    actor: Result<AdminActor, ApiError>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    super::auth(actor)?;
    let mut db = state.pool.acquire().await.map_err(database_error)?;
    Ok(Json(view(&mut db, &id, None, state.clock.now()).await?))
}

pub(super) async fn webhook(State(state): State<AppState>, body: axum::body::Bytes) -> Response {
    let query = std::str::from_utf8(&body).unwrap_or_default();
    let result = match state.payment_provider.as_ref() {
        Some(provider) => match provider.verify_webhook_signature(query) {
            Ok(evidence) => apply_ipn(&state, provider.gateway(), provider.merchant(), evidence)
                .await
                .unwrap_or("99"),
            Err(code) => code,
        },
        None => "99",
    };
    let message = match result {
        "00" => "Confirm Success",
        "01" => "Order not Found",
        "02" => "Order already confirmed",
        "04" => "Invalid Amount",
        "97" => "Invalid signature",
        _ => "Unknown error",
    };
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"RspCode": result, "Message": message})),
    )
        .into_response()
}

#[derive(FromRow)]
struct Attempt {
    payment_id: i64,
    amount: i64,
    provider_outcome: String,
    verification_status: String,
    provider_txn_no: Option<String>,
    booking_id: i64,
    booking_status: String,
    hold_id: i64,
    hold_status: String,
    expires_at: DateTime<Utc>,
    allocation_valid: bool,
}

async fn apply_ipn(
    state: &AppState,
    gateway: &str,
    merchant: &str,
    evidence: ProviderResult,
) -> Result<&'static str, ApiError> {
    apply_evidence(state, gateway, merchant, evidence, false).await
}

pub(crate) async fn apply_gateway_status(
    state: &AppState,
    gateway: &str,
    merchant: &str,
    evidence: ProviderResult,
) -> Result<(), ApiError> {
    match apply_evidence(state, gateway, merchant, evidence, true).await? {
        "00" | "02" => Ok(()),
        _ => Err(ApiError::service_unavailable(
            "gateway status query no longer matches the stored payment",
        )),
    }
}

async fn apply_evidence(
    state: &AppState,
    gateway: &str,
    merchant: &str,
    evidence: ProviderResult,
    authoritative: bool,
) -> Result<&'static str, ApiError> {
    let mut tx = state.pool.begin().await.map_err(database_error)?;
    let showtime: Option<i64> = sqlx::query_scalar(
        "SELECT h.showtime_id FROM payments p JOIN bookings b ON b.id=p.booking_id
         JOIN seat_holds h ON h.id=b.hold_id
         WHERE p.gateway=$1 AND p.transaction_ref=$2 AND p.provider_merchant_code=$3",
    )
    .bind(gateway)
    .bind(&evidence.reference)
    .bind(merchant)
    .fetch_optional(&mut *tx)
    .await
    .map_err(database_error)?;
    let Some(showtime) = showtime else {
        return Ok("01");
    };
    let showtime_status = hold::lock_showtime(&mut tx, showtime).await?;
    let current: Attempt = sqlx::query_as(
        "SELECT p.id AS payment_id, p.amount, p.provider_outcome, p.provider_txn_no,p.verification_status,
             b.id AS booking_id, b.status AS booking_status, h.id AS hold_id, h.status AS hold_status,
             LEAST(h.expires_at, b.expires_at, p.expires_at, st.start_time) AS expires_at,
             EXISTS (SELECT FROM seat_hold_selections WHERE hold_id=h.id)
                AND NOT EXISTS (
                  SELECT FROM seat_hold_selections selection
                  JOIN showtime_seats ss ON ss.id=selection.showtime_seat_id
                  LEFT JOIN booking_items bi ON bi.booking_id=b.id AND bi.showtime_seat_id=ss.id AND bi.status='ACTIVE'
                  WHERE selection.hold_id=h.id AND
                    (bi.id IS NULL OR ss.status<>'HELD' OR ss.held_hold_id IS DISTINCT FROM h.id OR ss.showtime_id<>st.id)
             ) AS allocation_valid
         FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN seat_holds h ON h.id=b.hold_id
         JOIN showtimes st ON st.id=h.showtime_id
         WHERE p.gateway=$1 AND p.transaction_ref=$2 AND p.provider_merchant_code=$3 FOR UPDATE OF p,b,h",
    ).bind(gateway).bind(&evidence.reference).bind(merchant).fetch_one(&mut *tx).await.map_err(database_error)?;
    if current.amount != evidence.amount_vnd {
        return Ok("04");
    }
    let now = state.clock.now();
    // Deduplicate by provider eventId as well as SHA-256 payload fingerprint.
    if let Some(ref peid) = evidence.provider_event_id {
        let seen: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM payment_events WHERE payment_id=$1 AND provider_event_id=$2)",
        )
        .bind(current.payment_id)
        .bind(peid)
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
        if seen {
            return Ok("02");
        }
    }
    let event_id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint,
             outcome, amount, raw_payload, occurred_at, received_at, provider_event_id, key_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9)
         ON CONFLICT (payment_id, payload_fingerprint) DO NOTHING RETURNING public_id",
    )
    .bind(current.payment_id)
    .bind(&evidence.transaction)
    .bind(&evidence.fingerprint)
    .bind(evidence.outcome)
    .bind(current.amount)
    .bind(json!({"rawBody": evidence.raw_body, "fields": evidence.fields}))
    .bind(now)
    .bind(&evidence.provider_event_id)
    .bind(&evidence.key_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(database_error)?;
    let Some(event_id) = event_id else {
        return Ok("02");
    };
    let now = state.clock.now();
    // Signed webhook outside the 5-minute window is never discarded as invalid signature (97):
    // durably record evidence and queue authoritative status reconciliation, then ACK 00.
    let stale_timestamp = !authoritative
        && evidence
            .sent_at
            .is_some_and(|sent| (now - sent).num_seconds().abs() > 300);
    let provider_conflict = current
        .provider_txn_no
        .as_ref()
        .is_some_and(|prior| prior != &evidence.transaction)
        || (current.provider_outcome != "UNKNOWN" && current.provider_outcome != evidence.outcome);
    let conflict = !authoritative && provider_conflict;
    if stale_timestamp {
        queue_reconciliation(
            &mut tx,
            &current,
            event_id,
            now,
            "STALE_WEBHOOK_TIMESTAMP",
            false,
        )
        .await?;
    } else if conflict {
        queue_reconciliation(&mut tx, &current, event_id, now, "PROVIDER_CONFLICT", true).await?;
    } else if authoritative && provider_conflict && current.booking_status == "SUCCESS" {
        // gateway status query cannot reverse tickets already issued after an earlier verified success.
        // Preserve fulfillment and leave the financial contradiction for manual resolution.
        sqlx::query(
            "UPDATE payments SET verification_status='CONFLICT',reconciliation_status='REQUIRED',
                resolution_reason='GATEWAY_CONFLICT_AFTER_FULFILLMENT' WHERE id=$1",
        )
        .bind(current.payment_id)
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
    } else {
        sqlx::query("UPDATE payments SET provider_outcome=$2, provider_txn_no=$3,
                        verification_status=CASE WHEN $4 OR verification_status<>'CONFLICT' THEN 'VERIFIED' ELSE verification_status END,
                        reconciliation_status=CASE WHEN $4 THEN 'RESOLVED' ELSE reconciliation_status END,
                        resolution_reason=CASE WHEN $4 THEN NULL ELSE resolution_reason END
                     WHERE id=$1")
            .bind(current.payment_id).bind(evidence.outcome).bind(&evidence.transaction).bind(authoritative)
            .execute(&mut *tx).await.map_err(database_error)?;
        let live = current.hold_status == "ACTIVE"
            && now < current.expires_at
            && showtime_status == "ACTIVE"
            && current.allocation_valid;
        if current.booking_status == "PENDING" && live {
            fulfill(
                &mut tx,
                &current,
                showtime,
                evidence.outcome == "SUCCESS",
                now,
            )
            .await?;
        } else {
            if current.booking_status == "PENDING"
                && (now >= current.expires_at || showtime_status != "ACTIVE")
            {
                hold::expire(&mut tx, current.hold_id, showtime, now).await?;
            }
            if current.booking_status != "SUCCESS" && evidence.outcome == "SUCCESS" {
                if !authoritative {
                    queue_reconciliation(
                        &mut tx,
                        &current,
                        event_id,
                        now,
                        "PAYMENT_OUTSIDE_FULFILLMENT",
                        false,
                    )
                    .await?;
                }
                // A verified collection that cannot produce tickets stays attached to the
                // closed booking. Create a refund intent for separate authorization; this
                // only queues approval and never calls MOCK_GATEWAY's refund operation.
                if authoritative || current.verification_status != "CONFLICT" {
                    queue_refund(
                        &mut tx,
                        current.payment_id,
                        None,
                        "PAYMENT_OUTSIDE_FULFILLMENT",
                    )
                    .await
                    .map_err(|_| {
                        ApiError::service_unavailable("Could not queue refund approval")
                    })?;
                }
            }
        }
    }
    tx.commit().await.map_err(database_error)?;
    Ok("00")
}

async fn queue_reconciliation(
    db: &mut PgConnection,
    attempt: &Attempt,
    evidence_id: Uuid,
    now: DateTime<Utc>,
    reason: &str,
    conflict: bool,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE payments SET reconciliation_status='REQUIRED', resolution_reason=$2,
            verification_status=CASE WHEN $3 THEN 'CONFLICT' ELSE verification_status END WHERE id=$1",
    ).bind(attempt.payment_id).bind(reason).bind(conflict).execute(&mut *db).await.map_err(database_error)?;
    sqlx::query("UPDATE bookings SET resolution_status='REQUIRED' WHERE id=$1")
        .bind(attempt.booking_id)
        .execute(&mut *db)
        .await
        .map_err(database_error)?;
    sqlx::query(
        "INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, available_at)
         VALUES ('PAYMENT',$1,'JOB-PAYMENT-RECONCILE',jsonb_build_object('evidenceId',$2::uuid,'reason',$3::text),$4)",
    ).bind(attempt.payment_id).bind(evidence_id).bind(reason).bind(now).execute(db).await.map_err(database_error)?;
    Ok(())
}

async fn fulfill(
    db: &mut PgConnection,
    attempt: &Attempt,
    showtime: i64,
    success: bool,
    now: DateTime<Utc>,
) -> Result<(), ApiError> {
    let (status, reason, issuance, hold_status) = if success {
        ("SUCCESS", None, "PENDING", "CONSUMED")
    } else {
        (
            "FAILED",
            Some("PROVIDER_PAYMENT_FAILED"),
            "NOT_REQUESTED",
            "RELEASED",
        )
    };
    sqlx::query("UPDATE payments SET status=$2, paid_at=CASE WHEN $2='SUCCESS' THEN $3 ELSE NULL END WHERE id=$1")
        .bind(attempt.payment_id).bind(status).bind(now).execute(&mut *db).await.map_err(database_error)?;
    sqlx::query(
        "UPDATE bookings SET status=$2, failure_reason=$3, ticket_issuance_status=$4 WHERE id=$1",
    )
    .bind(attempt.booking_id)
    .bind(status)
    .bind(reason)
    .bind(issuance)
    .execute(&mut *db)
    .await
    .map_err(database_error)?;
    if !success {
        sqlx::query("UPDATE booking_items SET status='RELEASED' WHERE booking_id=$1")
            .bind(attempt.booking_id)
            .execute(&mut *db)
            .await
            .map_err(database_error)?;
    }
    hold::finish(db, attempt.hold_id, showtime, hold_status, now).await?;
    record_event(db, attempt.payment_id, now, reason).await
}

pub(super) async fn record_event(
    db: &mut PgConnection,
    payment_id: i64,
    now: DateTime<Utc>,
    reason: Option<&str>,
) -> Result<(), ApiError> {
    let event_type = if reason.is_some() {
        "EVT-PAYMENT-FAILED"
    } else {
        "EVT-PAYMENT-CONFIRMED"
    };
    sqlx::query(
        "WITH committed_event AS (
           INSERT INTO payment_domain_events
                (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload)
           SELECT $2, p.public_id, 1, $3, $4, jsonb_strip_nulls(
                jsonb_build_object('paymentId', p.public_id, 'bookingId', b.public_id, 'reason', $5::text))
           FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.id=$1
           RETURNING event_id, event_type, aggregate_id, aggregate_version, schema_version,
                     occurred_at, correlation_id, payload
         )
         INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, available_at)
         SELECT 'BOOKING', p.booking_id, e.event_type,
            e.payload || jsonb_build_object('eventId', e.event_id, 'eventType', e.event_type,
              'aggregateId', e.aggregate_id, 'aggregateVersion', e.aggregate_version,
              'schemaVersion', e.schema_version, 'occurredAt', to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'correlationId', e.correlation_id), $3
         FROM committed_event e JOIN payments p ON p.id=$1",
    ).bind(payment_id).bind(event_type).bind(now).bind(current_request_id()).bind(reason)
        .execute(db).await.map_err(database_error)?;
    Ok(())
}
