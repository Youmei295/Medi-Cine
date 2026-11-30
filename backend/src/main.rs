use std::error::Error;

use medi_cine_backend::{config::Config, db, http, state::AppState};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let config = Config::from_env()?;
    let pool = db::connect_lazy(&config.database_url)?;
    let state = AppState::new(pool);
    let listener = TcpListener::bind(config.bind_addr).await?;

    println!("Listening on {}", listener.local_addr()?);
    axum::serve(listener, http::router(state)).await?;

    Ok(())
}
