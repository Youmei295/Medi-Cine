mod refund_cli;

use std::error::Error;

use medi_cine_backend::bootstrap::{config::Config, router};
use medi_cine_backend::http::v1::notifications::PgNotificationStore;
use medi_cine_backend::http::v1::tickets::PgTicketStore;
use medi_cine_backend::infrastructure::database;
use tokio::net::TcpListener;

fn main() -> Result<(), Box<dyn Error>> {
    // Load environment variables before Tokio starts its worker threads.
    match dotenvy::dotenv() {
        Ok(_) => {}
        Err(error) if error.not_found() => {}
        Err(_) => return Err("Could not load .env: check file permissions and syntax".into()),
    }
    run()
}

#[tokio::main]
async fn run() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    if let Some(command) = args.next() {
        return refund_cli::run(command, args).await;
    }

    let config = Config::from_env()?;
    let pool = database::pool::connect_lazy_with_options(
        &config.database_url,
        database::pool::PoolSettings {
            statement_timeout_ms: config.db_statement_timeout_ms,
            lock_timeout_ms: config.db_lock_timeout_ms,
            max_connections: config.db_max_connections,
            acquire_timeout_ms: config.db_acquire_timeout_ms,
        },
    )?;
    let tickets = PgTicketStore::from_env(pool.clone());
    let ticket_job = tokio::spawn(async move {
        loop {
            match tickets.process_payment_confirmed_outbox(25).await {
                Ok(25) => continue,
                Err(_) => eprintln!("Ticket issuance worker will retry after an error"),
                Ok(_) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let job_pool = pool.clone();
    let jobs = tokio::spawn(async move {
        loop {
            match medi_cine_backend::jobs::cancellation::run_once(&job_pool, chrono::Utc::now())
                .await
            {
                Ok(true) => continue,
                Err(_) => eprintln!("Cancellation worker will retry after a database error"),
                Ok(false) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let expiry_pool = pool.clone();
    let expiry_job = tokio::spawn(async move {
        loop {
            match medi_cine_backend::jobs::hold_expiry::run_once(&expiry_pool, chrono::Utc::now())
                .await
            {
                Ok(true) => continue,
                Err(_) => eprintln!("Hold expiry worker will retry after a database error"),
                Ok(false) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let reconcile_pool = pool.clone();
    let reconcile_provider =
        medi_cine_backend::infrastructure::payment::PaymentProvider::from_env();
    let refund_pool = pool.clone();
    let refund_provider = reconcile_provider.clone();
    let refund_job = tokio::spawn(async move {
        loop {
            match medi_cine_backend::jobs::refund::run_once(
                &refund_pool,
                refund_provider.as_ref(),
                chrono::Utc::now(),
            )
            .await
            {
                Ok(true) => continue,
                Err(_) => eprintln!("Refund worker will retry after a database error"),
                Ok(false) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let reconcile_job = tokio::spawn(async move {
        loop {
            match medi_cine_backend::jobs::payment_reconcile::run_once(
                &reconcile_pool,
                reconcile_provider.as_ref(),
                chrono::Utc::now(),
            )
            .await
            {
                Ok(true) => continue,
                Err(_) => eprintln!("Payment reconciliation worker will retry after an error"),
                Ok(false) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let notification_store = PgNotificationStore::new(pool.clone());
    let notification_job = tokio::spawn(async move {
        loop {
            match notification_store
                .process_notification_events(chrono::Utc::now(), 25)
                .await
            {
                Ok(n) if n >= 25 => continue,
                Err(_) => eprintln!("Notification event worker will retry after an error"),
                Ok(_) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let reminder_store = PgNotificationStore::new(pool.clone());
    let reminder_job = tokio::spawn(async move {
        loop {
            if reminder_store
                .run_reminder_job(chrono::Utc::now())
                .await
                .is_err()
            {
                eprintln!("Reminder worker will retry after a database error");
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
    let release_pool = pool.clone();
    let release_job = tokio::spawn(async move {
        loop {
            if medi_cine_backend::jobs::movie_release::run_once(&release_pool, chrono::Utc::now())
                .await
                .is_err()
            {
                eprintln!("Movie release worker will retry after a database error");
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
    let push_pool = pool.clone();
    let push_config = medi_cine_backend::domain::push::PushConfig::from_env();
    let push_provider =
        medi_cine_backend::infrastructure::messaging::push::HttpPushProvider::from_env();
    let push_job = tokio::spawn(async move {
        loop {
            match medi_cine_backend::jobs::push_dispatch::run_once(
                &push_pool,
                push_provider.as_ref().map(|provider| {
                    provider as &dyn medi_cine_backend::infrastructure::messaging::push::PushTransport
                }),
                &push_config.allowed_hosts,
                chrono::Utc::now(),
            )
            .await
            {
                Ok(true) => continue,
                Err(_) => eprintln!("Push dispatch worker will retry after an error"),
                Ok(false) => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    let listener = TcpListener::bind(config.bind_addr).await?;

    println!("Listening on {}", listener.local_addr()?);
    let app = router::router_with_config(pool, &config);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    jobs.abort();
    ticket_job.abort();
    expiry_job.abort();
    reconcile_job.abort();
    refund_job.abort();
    notification_job.abort();
    reminder_job.abort();
    release_job.abort();
    push_job.abort();

    Ok(())
}
