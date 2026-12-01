mod config;
mod db;

use std::error::Error;

use config::Config;
use medi_cine_backend::http;
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let config = Config::from_env()?;
    let pool = db::connect_lazy(&config.database_url)?;
    let listener = TcpListener::bind(config.bind_addr).await?;

    println!("Listening on {}", listener.local_addr()?);
    let app = http::router(pool, config.session_ttl);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;

    Ok(())
}
