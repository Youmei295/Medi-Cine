//! Print an Argon2id PHC hash for deployment provisioning. Password comes from stdin.
use argon2::{Argon2, PasswordHasher, password_hash::SaltString};
use std::io::{self, Read};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut password = String::new();
    io::stdin().read_to_string(&mut password)?;
    let password = password.trim_end_matches(['\r', '\n']);
    if !(12..=128).contains(&password.chars().count()) {
        return Err("Password must contain 12-128 characters".into());
    }
    let mut salt = [0; 16];
    getrandom::fill(&mut salt)?;
    println!(
        "{}",
        Argon2::default()
            .hash_password(
                password.as_bytes(),
                &SaltString::encode_b64(&salt).map_err(|e| e.to_string())?
            )
            .map_err(|e| e.to_string())?
    );
    Ok(())
}
