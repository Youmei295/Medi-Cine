//! JOB-PAYMENT-RECONCILE verifies durable IPN conflicts and late results with QueryDr.
use chrono::{DateTime, Duration, Utc};
use sqlx::{PgPool, Row};

use crate::{
    http::v1::reservations::payment::apply_querydr, infrastructure::payment::PaymentProvider,
    state::AppState,
};

pub async fn run_once(
    pool: &PgPool,
    provider: Option<&PaymentProvider>,
    now: DateTime<Utc>,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    let Some(provider) = provider.filter(|provider| provider.gateway() == "VNPAY") else {
        return Ok(false);
    };
    let mut tx = pool.begin().await?;
    let job = sqlx::query(
        "SELECT e.id AS event_id,p.transaction_ref,p.amount,
                p.provider_merchant_code,p.provider_created_at
         FROM outbox_events e JOIN payments p ON p.id=e.aggregate_id
         WHERE e.event_type='JOB-PAYMENT-RECONCILE'
           AND p.gateway='VNPAY'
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
        provider.query_dr(&reference, amount, created, now).await
    } else {
        Err("QueryDr merchant does not match the stored payment")
    };
    match result {
        Ok(Some(evidence)) => {
            let state = AppState::new(pool.clone()).with_payment_provider(provider.clone());
            if apply_querydr(&state, provider.gateway(), provider.merchant(), evidence)
                .await
                .is_err()
            {
                sqlx::query(
                    "UPDATE outbox_events SET status='FAILED',available_at=$2,
                       last_error='Could not commit verified QueryDr evidence'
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
    use axum::{Json, Router, extract::State, routing::post};
    use hmac::{Hmac, KeyInit, Mac};
    use serde_json::json;
    use sha2::Sha512;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[sqlx::test(migrations = "../sql/migrations")]
    async fn querydr_keeps_conflict_queued_until_verified_final_evidence(pool: PgPool) {
        sqlx::raw_sql(include_str!("../../../sql/seed/003_uc0609.sql"))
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
            .route("/", post(simulated_querydr))
            .with_state(calls.clone());
        let server = tokio::spawn(axum::serve(listener, app).into_future());
        let provider = PaymentProvider::local_vnpay_fixture(
            "TEST0001",
            "synthetic-querydr-key",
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
            "SELECT p.verification_status,p.reconciliation_status,o.status,e.raw_payload->'fields'->>'vnp_TransactionStatus'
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

    async fn simulated_querydr(State(calls): State<Arc<AtomicUsize>>) -> Json<serde_json::Value> {
        let status = if calls.fetch_add(1, Ordering::Relaxed) == 0 {
            "01"
        } else {
            "00"
        };
        let signed = format!(
            "reply|querydr|00|Result|TEST0001|UC0609-HISTORY|10000000|NCB|20261203120000|123456|01|{status}|Checkout||"
        );
        let mut mac = Hmac::<Sha512>::new_from_slice(b"synthetic-querydr-key").unwrap();
        mac.update(signed.as_bytes());
        Json(json!({
            "vnp_ResponseId":"reply",
            "vnp_Command":"querydr",
            "vnp_ResponseCode":"00",
            "vnp_Message":"Result",
            "vnp_TmnCode":"TEST0001",
            "vnp_TxnRef":"UC0609-HISTORY",
            "vnp_Amount":10000000,
            "vnp_BankCode":"NCB",
            "vnp_PayDate":"20261203120000",
            "vnp_TransactionNo":"123456",
            "vnp_TransactionType":"01",
            "vnp_TransactionStatus":status,
            "vnp_OrderInfo":"Checkout",
            "vnp_SecureHash":hex::encode(mac.finalize().into_bytes())
        }))
    }
}
