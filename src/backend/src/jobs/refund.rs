//! Audited refund approval and processing of approved full refunds.
use chrono::{DateTime, Duration, Utc};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use crate::infrastructure::payment::{
    PaymentGatewayClient, PaymentProvider, RefundOutcome, RefundRequest, RefundResponse,
};

/// Approves an awaiting refund only for an active Admin with REFUND_APPROVE.
/// Returns false when authorization or the refund's state does not permit approval.
pub async fn approve(pool: &PgPool, refund: Uuid, actor: i64) -> Result<bool, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT FROM users u JOIN user_permissions p ON p.user_id=u.id
           WHERE u.id=$1 AND u.role='ADMIN' AND u.status='ACTIVE'
             AND p.permission='REFUND_APPROVE'
         )",
    )
    .bind(actor)
    .fetch_one(&mut *tx)
    .await?;
    if !allowed {
        sqlx::query(
            "INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,new_value)
             VALUES($1,'AUTHORIZATION',$1,'approveRefund',jsonb_build_object(
               'target',$2::text,'permission','REFUND_APPROVE','result','DENIED'))",
        )
        .bind(actor)
        .bind(refund)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(false);
    }

    let eligible: Option<i64> = sqlx::query_scalar(
        "SELECT r.id FROM refunds r JOIN payments p ON p.id=r.payment_id
         JOIN bookings b ON b.id=p.booking_id
         JOIN seat_holds h ON h.id=b.hold_id
         JOIN showtimes s ON s.id=h.showtime_id
         WHERE r.public_id=$1 AND r.status='AWAITING_APPROVAL'
           AND p.provider_outcome='SUCCESS' AND p.verification_status='VERIFIED'
           AND p.refunded_amount=0 AND r.amount=p.amount
           AND (b.status IN ('EXPIRED','FAILED') OR s.status='CANCELLED')
         FOR UPDATE OF r,p",
    )
    .bind(refund)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(id) = eligible else {
        tx.commit().await?;
        return Ok(false);
    };
    sqlx::query(
        "UPDATE refunds SET status='PENDING',approved_by=$2,processed_by=$2
         WHERE id=$1 AND status='AWAITING_APPROVAL'",
    )
    .bind(id)
    .bind(actor)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE payments SET refund_status='PENDING'
         WHERE id=(SELECT payment_id FROM refunds WHERE id=$1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,new_value)
         VALUES($1,'REFUND',$2,'approveRefund',jsonb_build_object(
           'refundId',$3::uuid,'status','PENDING','permission','REFUND_APPROVE'))",
    )
    .bind(actor)
    .bind(id)
    .bind(refund)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

#[derive(FromRow)]
struct ApprovedRefund {
    id: i64,
    public_id: Uuid,
    payment_id: i64,
    amount: i64,
    approved_by: i64,
    transaction_ref: String,
    provider_txn_no: String,
    provider_created_at: DateTime<Utc>,
    provider_submission_started_at: Option<DateTime<Utc>>,
    gateway_refund_ref: Option<String>,
}

impl ApprovedRefund {
    fn request(&self) -> RefundRequest<'_> {
        RefundRequest {
            id: self.public_id,
            payment_reference: &self.transaction_ref,
            payment_transaction: &self.provider_txn_no,
            payment_created_at: self.provider_created_at,
            amount: self.amount,
            approved_by: self.approved_by,
        }
    }
}

async fn claim(
    pool: &PgPool,
    gateway: &str,
    merchant: &str,
    now: DateTime<Utc>,
) -> Result<Option<ApprovedRefund>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let approved = sqlx::query_as::<_, ApprovedRefund>(
        "SELECT r.id,r.public_id,r.payment_id,r.amount,r.approved_by,
                p.transaction_ref,COALESCE(r.provider_payment_txn_no,p.provider_txn_no) AS provider_txn_no,
                p.provider_created_at,
                r.provider_submission_started_at,r.gateway_refund_ref
         FROM refunds r JOIN payments p ON p.id=r.payment_id
         JOIN bookings b ON b.id=p.booking_id
         JOIN seat_holds h ON h.id=b.hold_id
         JOIN showtimes s ON s.id=h.showtime_id
         WHERE r.status='PENDING' AND r.approved_by IS NOT NULL
           AND p.gateway=$1 AND p.provider_merchant_code=$2
           AND p.refund_status='PENDING' AND p.refunded_amount=0 AND r.amount=p.amount
           AND (
             (r.provider_submission_started_at IS NULL
              AND p.provider_outcome='SUCCESS' AND p.verification_status='VERIFIED'
              AND p.provider_txn_no ~ '^[0-9]{1,15}$' AND p.provider_txn_no !~ '^0+$'
              AND (b.status IN ('EXPIRED','FAILED') OR s.status='CANCELLED'))
             OR (r.provider_submission_started_at IS NOT NULL AND r.provider_check_at<=$3)
           )
         ORDER BY r.provider_check_at NULLS LAST,r.id
         LIMIT 1 FOR UPDATE OF p,r SKIP LOCKED",
    )
    .bind(gateway)
    .bind(merchant)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(refund) = &approved {
        sqlx::query(
            "UPDATE refunds SET provider_submission_started_at=COALESCE(provider_submission_started_at,$2),
                provider_check_at=$3,provider_payment_txn_no=COALESCE(provider_payment_txn_no,$4)
             WHERE id=$1",
        )
        .bind(refund.id)
        .bind(now)
        .bind(now + Duration::minutes(5))
        .bind(&refund.provider_txn_no)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(approved)
}

async fn record_response(
    pool: &PgPool,
    refund: &ApprovedRefund,
    response: Result<RefundResponse, &'static str>,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    let (status, transaction, raw, error) = match response {
        Ok(response) => match response.outcome {
            RefundOutcome::Confirmed(transaction) => {
                ("SUCCESS", Some(transaction), Some(response.raw), None)
            }
            RefundOutcome::Rejected => (
                "FAILED",
                None,
                Some(response.raw),
                Some("MOCK_GATEWAY declined the refund"),
            ),
            RefundOutcome::Unresolved(transaction) => (
                "PENDING",
                transaction,
                Some(response.raw),
                Some("MOCK_GATEWAY refund outcome is unresolved"),
            ),
        },
        Err(error) => ("PENDING", None, None, Some(error)),
    };
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT id FROM payments WHERE id=$1 FOR UPDATE")
        .bind(refund.payment_id)
        .fetch_one(&mut *tx)
        .await?;
    let updated = sqlx::query(
        "UPDATE refunds SET status=$2,gateway_refund_ref=COALESCE($3,gateway_refund_ref),
            provider_response=CASE WHEN $7 THEN provider_response ELSE COALESCE($4,provider_response) END,
            provider_reconciliation_response=CASE WHEN $7 THEN COALESCE($4,provider_reconciliation_response)
                                                   ELSE provider_reconciliation_response END,
            provider_error=$5,
            provider_check_at=CASE WHEN $2='PENDING' THEN provider_check_at ELSE NULL END,
            processed_at=CASE WHEN $2 IN ('SUCCESS','FAILED') THEN $6 ELSE processed_at END
         WHERE id=$1 AND status='PENDING' AND provider_submission_started_at IS NOT NULL",
    )
    .bind(refund.id)
    .bind(status)
    .bind(transaction)
    .bind(raw)
    .bind(error)
    .bind(now)
    .bind(refund.provider_submission_started_at.is_some())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if updated == 1 && status != "PENDING" {
        sqlx::query(
            "UPDATE payments SET refund_status=CASE WHEN $2='SUCCESS' THEN 'REFUNDED' ELSE 'FAILED' END,
                refunded_amount=CASE WHEN $2='SUCCESS' THEN $3 ELSE refunded_amount END
             WHERE id=$1",
        )
        .bind(refund.payment_id)
        .bind(status)
        .bind(refund.amount)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

pub async fn run_once(
    pool: &PgPool,
    provider: Option<&PaymentProvider>,
    now: DateTime<Utc>,
) -> Result<bool, sqlx::Error> {
    let Some(provider) = provider.filter(|provider| provider.gateway() == "MOCK_GATEWAY") else {
        return Ok(false);
    };
    let Some(refund) = claim(pool, provider.gateway(), provider.merchant(), now).await? else {
        return Ok(false);
    };
    let response = if refund.provider_submission_started_at.is_some() {
        provider
            .reconcile_refund(refund.request(), refund.gateway_refund_ref.as_deref(), now)
            .await
    } else {
        provider.submit_full_refund(refund.request(), now).await
    };
    let unresolved = match &response {
        Ok(response) => matches!(response.outcome, RefundOutcome::Unresolved(_)),
        Err(_) => true,
    };
    record_response(pool, &refund, response, Utc::now()).await?;
    if unresolved && refund.provider_submission_started_at.is_none() {
        eprintln!(
            "Refund {} is pending provider reconciliation",
            refund.public_id
        );
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        extract::State,
        http::StatusCode,
        response::IntoResponse,
        routing::{get, post},
    };
    use hmac::{Hmac, KeyInit, Mac};
    use serde_json::{Value, json};
    use sha2::Sha256;
    use std::sync::{Arc, Mutex};

    const MERCHANT: &str = "TEST0001";
    const KEY: &str = "uc04-refund-simulation";

    #[sqlx::test(
        migrations = "../../sql/migrations",
        fixtures(path = "../../tests/fixtures", scripts("be02", "be05"))
    )]
    async fn authorized_refund_survives_uncertainty_and_reconciles_without_resubmission(
        pool: PgPool,
    ) {
        let refund_id: Uuid = sqlx::query_scalar(
            "WITH h AS (
               INSERT INTO seat_holds(user_id,showtime_id,status,created_at,expires_at)
               SELECT u.id,s.id,'EXPIRED',s.start_time-interval '2 hours',s.start_time-interval '1 hour'
               FROM users u CROSS JOIN showtimes s WHERE u.full_name='usr_demo_01' RETURNING *
             ), q AS (
               INSERT INTO quotes(hold_id,showtime_id,pricing_version,subtotal,total_amount,snapshot,created_at,expires_at)
               SELECT id,showtime_id,1,200000,200000,'{}',created_at,expires_at FROM h RETURNING *
             ), b AS (
               INSERT INTO bookings(user_id,hold_id,quote_id,subtotal,total_amount,status,quote_snapshot,created_at,expires_at)
               SELECT h.user_id,h.id,q.id,200000,200000,'EXPIRED','{}',h.created_at,h.expires_at
               FROM h JOIN q ON q.hold_id=h.id RETURNING *
             ), p AS (
               INSERT INTO payments(booking_id,gateway,transaction_ref,amount,status,provider_outcome,
                 verification_status,provider_txn_no,provider_merchant_code,refund_status,expires_at)
               SELECT id,'MOCK_GATEWAY','refund-test-booking',200000,'EXPIRED','SUCCESS',
                 'VERIFIED','123456',$1,'AWAITING_APPROVAL',expires_at FROM b RETURNING id
             )
             INSERT INTO refunds(payment_id,amount,reason,status)
             SELECT id,200000,'PAYMENT_OUTSIDE_FULFILLMENT','AWAITING_APPROVAL' FROM p RETURNING public_id",
        )
        .bind(MERCHANT)
        .fetch_one(&pool)
        .await
        .unwrap();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let endpoint = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = endpoint.local_addr().unwrap();
        let server = tokio::spawn(
            axum::serve(
                endpoint,
                Router::new()
                    .route("/refunds", post(simulated_provider))
                    .route("/payments/{reference}", get(simulated_status))
                    .with_state(calls.clone()),
            )
            .into_future(),
        );
        let provider = PaymentProvider::local_gateway_fixture(
            MERCHANT,
            KEY,
            format!("http://{address}/").parse().unwrap(),
        );
        let now = Utc::now();
        assert!(!run_once(&pool, Some(&provider), now).await.unwrap());
        let admin: i64 = sqlx::query_scalar("SELECT id FROM users WHERE full_name='adm_user_01'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(!approve(&pool, refund_id, admin).await.unwrap());
        sqlx::query(
            "INSERT INTO user_permissions(user_id,permission) VALUES ($1,'REFUND_APPROVE')",
        )
        .bind(admin)
        .execute(&pool)
        .await
        .unwrap();
        assert!(approve(&pool, refund_id, admin).await.unwrap());
        assert!(!approve(&pool, refund_id, admin).await.unwrap());
        let (first, second) = tokio::join!(
            run_once(&pool, Some(&provider), now),
            run_once(&pool, Some(&provider), now),
        );
        assert_ne!(first.unwrap(), second.unwrap());
        assert!(!run_once(&pool, Some(&provider), now).await.unwrap());
        assert!(
            run_once(&pool, Some(&provider), now + Duration::minutes(5))
                .await
                .unwrap()
        );
        let pending: (String, i64) = sqlx::query_as(
            "SELECT refund_status,refunded_amount FROM payments WHERE transaction_ref='refund-test-booking'",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!(pending, ("PENDING".to_owned(), 0));
        assert!(
            run_once(&pool, Some(&provider), now + Duration::minutes(10))
                .await
                .unwrap()
        );
        assert!(
            !run_once(&pool, Some(&provider), now + Duration::minutes(20))
                .await
                .unwrap()
        );
        let confirmed: (String, i64, String, String, bool) = sqlx::query_as(
            "SELECT p.refund_status,p.refunded_amount,b.status,r.gateway_refund_ref,
                    r.provider_reconciliation_response IS NOT NULL
             FROM refunds r JOIN payments p ON p.id=r.payment_id JOIN bookings b ON b.id=p.booking_id
             WHERE r.public_id=$1",
        ).bind(refund_id).fetch_one(&pool).await.unwrap();
        assert_eq!(
            confirmed,
            (
                "REFUNDED".to_owned(),
                200000,
                "EXPIRED".to_owned(),
                "654321".to_owned(),
                true
            )
        );
        let requests = calls.lock().unwrap();
        assert_eq!(requests.len(), 3);
        let submit = &requests[0];
        assert_eq!(submit["requestId"], refund_id.simple().to_string());
        assert_eq!(submit["amount"], "200000");
        assert_eq!(submit["transactionId"], "123456");
        assert_eq!(submit["transactionType"], "02");
        assert_eq!(requests[1]["command"], "query-status");
        assert_eq!(requests[2]["command"], "query-status");
        server.abort();
    }

    async fn simulated_status(
        state: State<Arc<Mutex<Vec<Value>>>>,
        axum::extract::Query(request): axum::extract::Query<
            std::collections::BTreeMap<String, String>,
        >,
    ) -> impl IntoResponse {
        simulated_provider(state, Json(serde_json::to_value(request).unwrap())).await
    }

    async fn simulated_provider(
        State(calls): State<Arc<Mutex<Vec<Value>>>>,
        Json(request): Json<Value>,
    ) -> impl IntoResponse {
        let mut calls = calls.lock().unwrap();
        calls.push(request);
        if calls.len() == 1 {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        let (transaction, kind, order_info) = if calls.len() == 2 {
            ("123456", "01", "Original checkout")
        } else {
            ("654321", "02", calls[0]["orderInfo"].as_str().unwrap())
        };
        let signed = format!(
            "reply|query-status|00|Result|{MERCHANT}|refund-test-booking|200000|NCB|20261203120000|{transaction}|{kind}|00|{order_info}||"
        );
        let mut mac = Hmac::<Sha256>::new_from_slice(KEY.as_bytes()).unwrap();
        mac.update(signed.as_bytes());
        Json(json!({
            "responseId": "reply",
            "command": "query-status",
            "responseCode": "00",
            "message": "Result",
            "accountId": MERCHANT,
            "providerRef": "refund-test-booking",
            "amount": 200000,
            "bankCode": "NCB",
            "paidAt": "20261203120000",
            "transactionId": transaction,
            "transactionType": kind,
            "statusCode": "00",
            "orderInfo": order_info,
            "signature": hex::encode(mac.finalize().into_bytes())
        }))
        .into_response()
    }
}
