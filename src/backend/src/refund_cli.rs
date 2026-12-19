use std::{
    error::Error,
    ffi::OsString,
    io::{self, BufRead, Read},
};

use medi_cine_backend::{
    http::auth::{AuthVerifier, DbSessionVerifier},
    infrastructure::database,
    jobs::refund,
};
use uuid::Uuid;

const USAGE: &str =
    "Usage: medi-cine-backend approve-refund <refund-uuid> (admin session token on stdin)";

pub async fn run(
    command: OsString,
    mut args: impl Iterator<Item = OsString>,
) -> Result<(), Box<dyn Error>> {
    if (command == "--help" || command == "-h") && args.next().is_none() {
        println!("{USAGE}");
        return Ok(());
    }
    if command != "approve-refund" {
        return Err(USAGE.into());
    }
    let refund_id = args
        .next()
        .and_then(|value| value.into_string().ok())
        .and_then(|value| Uuid::parse_str(&value).ok())
        .filter(|_| args.next().is_none())
        .ok_or(USAGE)?;
    let database_url = std::env::var("DATABASE_URL")
        .map_err(|_| "Set DATABASE_URL to a PostgreSQL connection URL")?;
    let pool = database::connect_lazy(&database_url)?;

    let mut token = String::new();
    io::BufReader::new(io::stdin().lock().take(1025)).read_line(&mut token)?;
    let token = token.trim_end_matches(['\r', '\n']);
    if token.is_empty() || token.len() > 1024 || token.bytes().any(|byte| !byte.is_ascii_graphic())
    {
        return Err("Provide an admin session token on stdin".into());
    }
    let actor = DbSessionVerifier::new(pool.clone())
        .verify_bearer(token)
        .await
        .map_err(|error| error.message)?;
    if !refund::approve(&pool, refund_id, actor.user_id).await? {
        return Err("Refund approval denied or refund is no longer eligible".into());
    }
    println!("Refund {refund_id} approved and queued (PENDING)");
    Ok(())
}
