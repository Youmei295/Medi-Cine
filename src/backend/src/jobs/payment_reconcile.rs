//! JOB-PAYMENT-RECONCILE verifies durable IPN conflicts and late results with gateway status query.
use chrono::{DateTime, Duration, Utc};
use sqlx::{PgPool, Row};

use crate::{
    http::v1::reservations::payment::apply_gateway_status,
    infrastructure::payment::{PaymentGatewayClient, PaymentProvider},
    state::AppState,
};

pub async fn run_once(
    pool: &PgPool,
    provider: Option<&PaymentProvider>,
    now: DateTime<Utc>,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    let Some(provider) = provider.filter(|provider| provider.gateway() == "MOCK_GATEWAY") else {
        return Ok(false);
    };
    let mut tx = pool.begin().await?;
    // Recover a silent provider timeout too: no callback exists to enqueue evidence.
    // Keep the existing worker cadence and never infer a financial outcome from expiry.
    sqlx::query(
        "WITH queued AS (INSERT INTO outbox_events(aggregate_type,aggregate_id,event_type,payload,available_at)
         SELECT 'PAYMENT',p.id,'JOB-PAYMENT-RECONCILE',
                jsonb_build_object('reason','PAYMENT_TIMEOUT'),$1
         FROM payments p WHERE p.gateway='MOCK_GATEWAY'
           AND p.provider_merchant_code=$2 AND p.provider_outcome='UNKNOWN'
           AND p.expires_at<=$1
           AND NOT EXISTS(SELECT FROM outbox_events e WHERE e.aggregate_type='PAYMENT'
             AND e.aggregate_id=p.id AND e.event_type='JOB-PAYMENT-RECONCILE')
         ORDER BY p.id LIMIT 1 FOR UPDATE OF p SKIP LOCKED
         ON CONFLICT DO NOTHING RETURNING aggregate_id)
         UPDATE payments SET reconciliation_status='REQUIRED',resolution_reason='PAYMENT_TIMEOUT'
         WHERE id IN (SELECT aggregate_id FROM queued)",
    )
    .bind(now)
    .bind(provider.merchant())
    .execute(&mut *tx)
    .await?;
    let job = sqlx::query(
        "SELECT e.id AS event_id,p.transaction_ref,p.amount,
                p.provider_merchant_code,p.provider_created_at
         FROM outbox_events e JOIN payments p ON p.id=e.aggregate_id
         WHERE e.event_type='JOB-PAYMENT-RECONCILE'
           AND p.gateway='MOCK_GATEWAY'
           AND e.status IN ('PENDING','FAILED','PROCESSING')
           AND e.available_at<=$1
         ORDER BY e.available_at,e.id FOR UPDATE OF e SKIP LOCKED LIMIT 1",
    )
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(job) = job else {
        return Ok(false);
    };
    let event_id: i64 = job.try_get("event_id")?;
    let reference: String = job.try_get("transaction_ref")?;
    let amount: i64 = job.try_get("amount")?;
    let merchant: Option<String> = job.try_get("provider_merchant_code")?;
    let created: DateTime<Utc> = job.try_get("provider_created_at")?;
    sqlx::query(
        "UPDATE outbox_events SET status='PROCESSING',attempts=attempts+1,
           available_at=$2,last_error=NULL
         WHERE id=$1",
    )
    .bind(event_id)
    .bind(now + Duration::seconds(30))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let result = if merchant.as_deref() == Some(provider.merchant()) {
        provider
            .query_payment_status(&reference, amount, created, now)
            .await
    } else {
        Err("gateway status query merchant does not match the stored payment")
    };
    match result {
        Ok(Some(evidence)) => {
            let state = AppState::new(pool.clone()).with_payment_provider(provider.clone());
            if apply_gateway_status(&state, provider.gateway(), provider.merchant(), evidence)
                .await
                .is_err()
            {
                sqlx::query(
                    "UPDATE outbox_events SET status='FAILED',available_at=$2,
                       last_error='Could not commit verified gateway status query evidence'
                     WHERE id=$1 AND status='PROCESSING'",
                )
                .bind(event_id)
                .bind(now + Duration::seconds(30))
                .execute(pool)
                .await?;
                return Ok(true);
            }
            sqlx::query(
                "UPDATE outbox_events SET status='DONE',processed_at=$2,last_error=NULL
                 WHERE id=$1 AND status='PROCESSING'",
            )
            .bind(event_id)
            .bind(now)
            .execute(pool)
            .await?;
        }
        Ok(None) => {
            sqlx::query(
                "UPDATE outbox_events SET status='PENDING',available_at=$2,
                   last_error=NULL WHERE id=$1 AND status='PROCESSING'",
            )
            .bind(event_id)
            .bind(now + Duration::seconds(30))
            .execute(pool)
            .await?;
        }
        Err(error) => {
            sqlx::query(
                "UPDATE outbox_events SET status='FAILED',available_at=$2,last_error=$3
                 WHERE id=$1 AND status='PROCESSING'",
            )
            .bind(event_id)
            .bind(now + Duration::seconds(30))
            .bind(error)
            .execute(pool)
            .await?;
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, extract::State, routing::get};
    use hmac::{Hmac, KeyInit, Mac};
    use serde_json::json;
    use sha2::Sha256;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[sqlx::test(
        migrations = "../../sql/migrations",
        fixtures(path = "../../tests/fixtures", scripts("be02", "be05"))
    )]
    async fn silent_timeout_is_discovered_and_kept_pending_without_unverified_fulfillment(
        pool: PgPool,
    ) {
        sqlx::raw_sql(
            "WITH h AS (
               INSERT INTO seat_holds(user_id,showtime_id,status,created_at,expires_at)
               SELECT u.id,s.id,'EXPIRED',s.start_time-interval '2 hours',s.start_time-interval '1 hour'
               FROM users u CROSS JOIN showtimes s WHERE u.full_name='usr_demo_01' RETURNING *
             ), q AS (
               INSERT INTO quotes(hold_id,showtime_id,pricing_version,subtotal,total_amount,snapshot,created_at,expires_at)
               SELECT id,showtime_id,1,100000,100000,'{}',created_at,expires_at FROM h RETURNING *
             ), b AS (
               INSERT INTO bookings(user_id,hold_id,quote_id,subtotal,total_amount,status,quote_snapshot,created_at,expires_at)
               SELECT h.user_id,h.id,q.id,100000,100000,'EXPIRED','{}',h.created_at,h.expires_at
               FROM h JOIN q ON q.hold_id=h.id RETURNING *
             )
             INSERT INTO payments(booking_id,gateway,transaction_ref,amount,status,provider_merchant_code,expires_at)
             SELECT id,'MOCK_GATEWAY','UC0609-HISTORY',100000,'EXPIRED','TEST0001',expires_at FROM b",
        ).execute(&pool).await.unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let calls = Arc::new(AtomicUsize::new(0));
        let server = tokio::spawn(
            axum::serve(
                listener,
                Router::new()
                    .route("/payments/{reference}", get(simulated_gateway_status))
                    .with_state(calls.clone()),
            )
            .into_future(),
        );
        let provider = PaymentProvider::local_gateway_fixture(
            "TEST0001",
            "synthetic-query-status-key",
            endpoint.parse().unwrap(),
        );
        let now = Utc::now();
        let (first, second) = tokio::join!(
            run_once(&pool, Some(&provider), now),
            run_once(&pool, Some(&provider), now)
        );
        assert_ne!(first.unwrap(), second.unwrap());
        let pending: (String, String, String, i64, i64) = sqlx::query_as(
            "SELECT p.status,p.provider_outcome,p.reconciliation_status,(SELECT count(*) FROM payment_events),
              (SELECT count(*) FROM outbox_events WHERE event_type='JOB-PAYMENT-RECONCILE') FROM payments p",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!(
            pending,
            ("EXPIRED".into(), "UNKNOWN".into(), "REQUIRED".into(), 0, 1)
        );
        assert!(!run_once(&pool, Some(&provider), now).await.unwrap());
        // The next signed terminal query records late money, never reopens fulfillment.
        assert!(
            run_once(&pool, Some(&provider), now + Duration::seconds(30))
                .await
                .unwrap()
        );
        let result: (String, String, String) = sqlx::query_as(
            "SELECT b.status,p.provider_outcome,p.refund_status FROM payments p JOIN bookings b ON b.id=p.booking_id",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!(
            result,
            (
                "EXPIRED".into(),
                "SUCCESS".into(),
                "AWAITING_APPROVAL".into()
            )
        );
        server.abort();
    }

    #[sqlx::test(migrations = "../../sql/migrations")]
    async fn gateway_status_keeps_conflict_queued_until_verified_final_evidence(pool: PgPool) {
        sqlx::raw_sql(concat!(
            include_str!("../../../../sql/seed/003_uc0609.sql"),
            include_str!("../../../../sql/fixtures/003_uc0609_catalogue.sql"),
        ))
        .execute(&pool)
        .await
        .unwrap();
        sqlx::raw_sql(
            "UPDATE payments SET provider_merchant_code='TEST0001',provider_txn_no='123456',
                verification_status='CONFLICT',reconciliation_status='REQUIRED'
             WHERE transaction_ref='UC0609-HISTORY';
             INSERT INTO outbox_events(aggregate_type,aggregate_id,event_type)
             SELECT 'PAYMENT',id,'JOB-PAYMENT-RECONCILE' FROM payments WHERE transaction_ref='UC0609-HISTORY';",
        ).execute(&pool).await.unwrap();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let calls = Arc::new(AtomicUsize::new(0));
        let app = Router::new()
            .route("/payments/{reference}", get(simulated_gateway_status))
            .with_state(calls.clone());
        let server = tokio::spawn(axum::serve(listener, app).into_future());
        let provider = PaymentProvider::local_gateway_fixture(
            "TEST0001",
            "synthetic-query-status-key",
            endpoint.parse().unwrap(),
        );
        let now = Utc::now();
        assert!(run_once(&pool, Some(&provider), now).await.unwrap());
        assert!(!run_once(&pool, Some(&provider), now).await.unwrap());
        let pending: (String, String, String, i64) = sqlx::query_as(
            "SELECT p.status,p.verification_status,o.status,(SELECT count(*) FROM payment_events)
             FROM payments p JOIN outbox_events o ON o.aggregate_id=p.id
             WHERE o.event_type='JOB-PAYMENT-RECONCILE'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            pending,
            ("SUCCESS".into(), "CONFLICT".into(), "PENDING".into(), 0)
        );
        assert!(
            run_once(&pool, Some(&provider), now + Duration::seconds(30))
                .await
                .unwrap()
        );
        let completed: (String, String, String, String) = sqlx::query_as(
            "SELECT p.verification_status,p.reconciliation_status,o.status,e.raw_payload->'fields'->>'statusCode'
             FROM payments p JOIN outbox_events o ON o.aggregate_id=p.id
             JOIN payment_events e ON e.payment_id=p.id WHERE o.event_type='JOB-PAYMENT-RECONCILE'",
        ).fetch_one(&pool).await.unwrap();
        assert_eq!(
            completed,
            (
                "VERIFIED".into(),
                "RESOLVED".into(),
                "DONE".into(),
                "00".into()
            )
        );
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        server.abort();
    }

    async fn simulated_gateway_status(
        State(calls): State<Arc<AtomicUsize>>,
    ) -> Json<serde_json::Value> {
        let status = if calls.fetch_add(1, Ordering::Relaxed) == 0 {
            "01"
        } else {
            "00"
        };
        let signed = format!(
            "reply|query-status|00|Result|TEST0001|UC0609-HISTORY|100000|NCB|20261203120000|123456|01|{status}|Checkout||"
        );
        let mut mac = Hmac::<Sha256>::new_from_slice(b"synthetic-query-status-key").unwrap();
        mac.update(signed.as_bytes());
        Json(json!({
            "responseId":"reply",
            "command":"query-status",
            "responseCode":"00",
            "message":"Result",
            "accountId":"TEST0001",
            "providerRef":"UC0609-HISTORY",
            "amount":100000,
            "bankCode":"NCB",
            "paidAt":"20261203120000",
            "transactionId":"123456",
            "transactionType":"01",
            "statusCode":status,
            "orderInfo":"Checkout",
            "signature":hex::encode(mac.finalize().into_bytes())
        }))
    }
}
