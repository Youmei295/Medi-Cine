use std::{sync::Arc, time::Duration};
use tokio::sync::Semaphore;

const MAX_CONCURRENT_PUSH_REQUESTS: usize = 16;

use aes_gcm::{Aes128Gcm, KeyInit, Nonce, aead::Aead};
use base64::{
    Engine as _,
    engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD},
};
use chrono::Utc;
use hkdf::Hkdf;
use p256::{
    PublicKey, SecretKey,
    ecdh::diffie_hellman,
    ecdsa::{Signature, SigningKey, signature::Signer},
    elliptic_curve::sec1::ToEncodedPoint,
};
use sha2::Sha256;
use url::Url;

use crate::{
    domain::push::{PushConfig, PushPayload, validate_push_endpoint},
    http::auth::BoxFuture,
};

const WEB_PUSH_RECORD_SIZE: u32 = 4096;
const VAPID_JWT_LIFETIME_SECS: i64 = 12 * 60 * 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushDeliveryOutcome {
    Submitted {
        status_code: u16,
    },
    StaleEndpoint {
        status_code: u16,
    },
    TransientFailure {
        status_code: Option<u16>,
        reason: String,
    },
    PermanentFailure {
        status_code: u16,
        reason: String,
    },
}

pub trait PushTransport: Send + Sync {
    fn send<'a>(
        &'a self,
        endpoint: &'a str,
        p256dh: &'a str,
        auth: &'a str,
        payload: &'a PushPayload,
    ) -> BoxFuture<'a, PushDeliveryOutcome>;
}

#[derive(Clone)]
pub struct HttpPushProvider {
    client: reqwest::Client,
    config: PushConfig,
    concurrency: Arc<Semaphore>,
}

impl HttpPushProvider {
    pub fn new(config: PushConfig) -> Result<Self, String> {
        if !config.is_configured() {
            return Err("Push configuration is incomplete".to_owned());
        }

        // Validate VAPID private/public key material upfront.
        let _ = parse_vapid_signing_key(&config)?;

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(5))
            .pool_max_idle_per_host(8)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Failed to initialize push HTTP client".to_owned())?;

        Ok(Self {
            client,
            config,
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_PUSH_REQUESTS)),
        })
    }

    pub fn from_env() -> Option<Self> {
        let config = PushConfig::from_env();
        if !config.is_configured() {
            return None;
        }
        Self::new(config).ok()
    }

    pub fn config(&self) -> &PushConfig {
        &self.config
    }
}

impl PushTransport for HttpPushProvider {
    fn send<'a>(
        &'a self,
        endpoint: &'a str,
        p256dh: &'a str,
        auth: &'a str,
        payload: &'a PushPayload,
    ) -> BoxFuture<'a, PushDeliveryOutcome> {
        Box::pin(async move {
            if let Err(reason) = validate_push_endpoint(endpoint, &self.config.allowed_hosts) {
                return PushDeliveryOutcome::PermanentFailure {
                    status_code: 400,
                    reason: truncate_error(&reason),
                };
            }

            let plaintext = match serde_json::to_vec(payload) {
                Ok(bytes) => bytes,
                Err(err) => {
                    return PushDeliveryOutcome::PermanentFailure {
                        status_code: 400,
                        reason: truncate_error(&format!("Failed to serialize push payload: {err}")),
                    };
                }
            };

            let encrypted_body = match encrypt_web_push_payload(p256dh, auth, &plaintext) {
                Ok(body) => body,
                Err(reason) => {
                    return PushDeliveryOutcome::PermanentFailure {
                        status_code: 400,
                        reason: truncate_error(&reason),
                    };
                }
            };

            let authorization =
                match build_vapid_authorization(endpoint, &self.config, Utc::now().timestamp()) {
                    Ok(header) => header,
                    Err(reason) => {
                        return PushDeliveryOutcome::PermanentFailure {
                            status_code: 500,
                            reason: truncate_error(&reason),
                        };
                    }
                };

            let Ok(_permit) = self.concurrency.try_acquire() else {
                return PushDeliveryOutcome::TransientFailure {
                    status_code: Some(429),
                    reason: "Push concurrency limit reached".to_owned(),
                };
            };

            let response = match self
                .client
                .post(endpoint)
                .header("TTL", "300")
                .header("Content-Type", "application/octet-stream")
                .header("Content-Encoding", "aes128gcm")
                .header("Authorization", authorization)
                .body(encrypted_body)
                .send()
                .await
            {
                Ok(resp) => resp,
                Err(err) => {
                    return PushDeliveryOutcome::TransientFailure {
                        status_code: None,
                        reason: truncate_error(&format!("Push request error: {err}")),
                    };
                }
            };

            let status = response.status();
            let code = status.as_u16();
            if status.is_success() {
                PushDeliveryOutcome::Submitted { status_code: code }
            } else if code == 404 || code == 410 {
                PushDeliveryOutcome::StaleEndpoint { status_code: code }
            } else if code == 429 || status.is_server_error() {
                PushDeliveryOutcome::TransientFailure {
                    status_code: Some(code),
                    reason: format!("Push service returned HTTP {code}"),
                }
            } else {
                PushDeliveryOutcome::PermanentFailure {
                    status_code: code,
                    reason: format!("Push service rejected request with HTTP {code}"),
                }
            }
        })
    }
}

/// Builds an RFC 8292 `Authorization: vapid t=<jwt>, k=<public_key>` header signed with ES256.
pub fn build_vapid_authorization(
    endpoint: &str,
    config: &PushConfig,
    now_unix_secs: i64,
) -> Result<String, String> {
    let url = Url::parse(endpoint).map_err(|_| "Invalid push endpoint URL".to_owned())?;
    let host = url
        .host_str()
        .ok_or_else(|| "Push endpoint missing host".to_owned())?;
    let audience = format!("{}://{host}", url.scheme());

    let subject = config
        .vapid_subject
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing VAPID subject".to_owned())?;

    let (signing_key, public_key_b64) = parse_vapid_signing_key(config)?;

    let header_json = serde_json::json!({
        "typ": "JWT",
        "alg": "ES256"
    });
    let claims_json = serde_json::json!({
        "aud": audience,
        "exp": now_unix_secs + VAPID_JWT_LIFETIME_SECS,
        "sub": subject,
    });

    let header_b64 = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&header_json).map_err(|_| "Failed to encode VAPID header".to_owned())?,
    );
    let claims_b64 = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&claims_json).map_err(|_| "Failed to encode VAPID claims".to_owned())?,
    );
    let signing_input = format!("{header_b64}.{claims_b64}");

    let signature: Signature = signing_key.sign(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(signature.to_bytes());

    Ok(format!(
        "vapid t={signing_input}.{sig_b64}, k={public_key_b64}"
    ))
}

/// Encrypts a Web Push payload using RFC 8291 (`aes128gcm`) with the subscriber's `p256dh` & `auth`.
pub fn encrypt_web_push_payload(
    p256dh_b64: &str,
    auth_b64: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|_| "Failed to generate random salt".to_owned())?;

    let as_secret = loop {
        let mut raw = [0u8; 32];
        getrandom::fill(&mut raw)
            .map_err(|_| "Failed to generate ephemeral P-256 key".to_owned())?;
        if let Ok(key) = SecretKey::from_slice(&raw) {
            break key;
        }
    };

    encrypt_web_push_payload_with_ephemeral(p256dh_b64, auth_b64, plaintext, &as_secret, &salt)
}

fn encrypt_web_push_payload_with_ephemeral(
    p256dh_b64: &str,
    auth_b64: &str,
    plaintext: &[u8],
    as_secret: &SecretKey,
    salt: &[u8; 16],
) -> Result<Vec<u8>, String> {
    let ua_public_bytes = decode_base64url(p256dh_b64)
        .map_err(|_| "Invalid subscriber p256dh base64url encoding".to_owned())?;
    let ua_public = PublicKey::from_sec1_bytes(&ua_public_bytes)
        .map_err(|_| "Invalid subscriber p256dh P-256 public key".to_owned())?;
    let ua_uncompressed = ua_public.to_encoded_point(false);
    if ua_uncompressed.as_bytes().len() != 65 {
        return Err(
            "Subscriber p256dh must decode to a 65-byte uncompressed P-256 point".to_owned(),
        );
    }

    let auth_secret = decode_base64url(auth_b64)
        .map_err(|_| "Invalid subscriber auth base64url encoding".to_owned())?;
    if auth_secret.len() != 16 {
        return Err("Subscriber auth secret must be 16 bytes".to_owned());
    }

    let as_uncompressed = as_secret.public_key().to_encoded_point(false);
    let shared_secret = diffie_hellman(as_secret.to_nonzero_scalar(), ua_public.as_affine());

    // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, IKM=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
    let mut key_info = Vec::with_capacity(14 + 65 + 65);
    key_info.extend_from_slice(b"WebPush: info\0");
    key_info.extend_from_slice(ua_uncompressed.as_bytes());
    key_info.extend_from_slice(as_uncompressed.as_bytes());

    let prk_key = Hkdf::<Sha256>::new(Some(&auth_secret), shared_secret.raw_secret_bytes());
    let mut ikm = [0u8; 32];
    prk_key
        .expand(&key_info, &mut ikm)
        .map_err(|_| "HKDF expand failed for Web Push IKM".to_owned())?;

    // RFC 8188 §2.2 & §2.3: derive CEK (16 bytes) and NONCE (12 bytes)
    let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let mut cek = [0u8; 16];
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek)
        .map_err(|_| "HKDF expand failed for CEK".to_owned())?;
    let mut nonce_bytes = [0u8; 12];
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce_bytes)
        .map_err(|_| "HKDF expand failed for nonce".to_owned())?;

    // RFC 8188 §2: plaintext || 0x02 (final record delimiter)
    let mut padded = Vec::with_capacity(plaintext.len() + 1);
    padded.extend_from_slice(plaintext);
    padded.push(0x02);

    let cipher = Aes128Gcm::new_from_slice(&cek)
        .map_err(|_| "Failed to initialize AES-128-GCM".to_owned())?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), padded.as_ref())
        .map_err(|_| "Failed to encrypt Web Push payload".to_owned())?;

    // RFC 8188 header: salt(16) || rs(4, BE) || idlen(1=65) || as_public(65)
    let mut body = Vec::with_capacity(16 + 4 + 1 + 65 + ciphertext.len());
    body.extend_from_slice(salt);
    body.extend_from_slice(&WEB_PUSH_RECORD_SIZE.to_be_bytes());
    body.push(as_uncompressed.as_bytes().len() as u8);
    body.extend_from_slice(as_uncompressed.as_bytes());
    body.extend_from_slice(&ciphertext);
    Ok(body)
}

fn parse_vapid_signing_key(config: &PushConfig) -> Result<(SigningKey, String), String> {
    let private_b64 = config
        .vapid_private_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing VAPID private key".to_owned())?;
    let private_bytes = decode_base64url(private_b64)
        .map_err(|_| "Invalid VAPID private key base64url encoding".to_owned())?;
    let signing_key = SigningKey::from_slice(&private_bytes)
        .map_err(|_| "Invalid VAPID P-256 private key".to_owned())?;
    let derived_pub = signing_key.verifying_key().to_encoded_point(false);
    let derived_pub_b64 = URL_SAFE_NO_PAD.encode(derived_pub.as_bytes());

    if let Some(configured_pub) = config
        .vapid_public_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let configured_bytes = decode_base64url(configured_pub)
            .map_err(|_| "Invalid VAPID public key base64url encoding".to_owned())?;
        if configured_bytes != derived_pub.as_bytes() {
            return Err("Configured VAPID public key does not match private key".to_owned());
        }
    }

    Ok((signing_key, derived_pub_b64))
}

fn decode_base64url(input: &str) -> Result<Vec<u8>, base64::DecodeError> {
    URL_SAFE_NO_PAD
        .decode(input.trim())
        .or_else(|_| URL_SAFE.decode(input.trim()))
}

fn truncate_error(raw: &str) -> String {
    raw.chars().take(280).collect()
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::{VerifyingKey, signature::Verifier};

    use crate::domain::notifications::{NotificationType, RelatedResourceType};

    use super::*;

    fn sample_payload() -> PushPayload {
        PushPayload {
            notification_id: "ntf_test_01".to_owned(),
            notification_type: NotificationType::ETicket,
            title: "Ticket ready".to_owned(),
            summary: "Your ticket is ready.".to_owned(),
            related_type: RelatedResourceType::Ticket,
            related_id: "tkt_test_01".to_owned(),
        }
    }

    #[tokio::test]
    async fn http_push_provider_blocks_disallowed_egress_without_fetching() {
        let provider =
            HttpPushProvider::new(PushConfig::for_testing(vec!["fcm.googleapis.com".into()]))
                .expect("configured provider");

        let outcome = provider
            .send(
                "https://127.0.0.1/steal",
                "p256dh",
                "auth",
                &sample_payload(),
            )
            .await;

        assert!(matches!(
            outcome,
            PushDeliveryOutcome::PermanentFailure {
                status_code: 400,
                ..
            }
        ));
    }

    #[test]
    fn vapid_authorization_signs_valid_es256_jwt_with_expected_claims() {
        let config = PushConfig::for_testing(vec!["fcm.googleapis.com".into()]);
        let now = 1_800_000_000i64;
        let auth =
            build_vapid_authorization("https://fcm.googleapis.com/fcm/send/sub-123", &config, now)
                .expect("VAPID header");

        assert!(auth.starts_with("vapid t="));
        let rest = auth.strip_prefix("vapid t=").unwrap();
        let (jwt, pub_b64) = rest.split_once(", k=").unwrap();
        assert_eq!(pub_b64, config.vapid_public_key.as_deref().unwrap());

        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);

        let header: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header["alg"], "ES256");
        assert_eq!(header["typ"], "JWT");

        let claims: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        assert_eq!(claims["sub"], "mailto:push@medi-cine.local");
        assert_eq!(claims["exp"], now + VAPID_JWT_LIFETIME_SECS);

        let pub_bytes = URL_SAFE_NO_PAD.decode(pub_b64).unwrap();
        let verifying_key = VerifyingKey::from_sec1_bytes(&pub_bytes).unwrap();
        let sig_bytes = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        let signature = Signature::from_slice(&sig_bytes).unwrap();
        let signing_input = format!("{}.{}", parts[0], parts[1]);
        verifying_key
            .verify(signing_input.as_bytes(), &signature)
            .expect("valid ES256 VAPID signature");
    }

    #[test]
    fn rfc8291_aes128gcm_payload_roundtrips_with_subscriber_keys() {
        let ua_secret = SecretKey::from_slice(&[9u8; 32]).unwrap();
        let ua_public = ua_secret.public_key().to_encoded_point(false);
        let p256dh_b64 = URL_SAFE_NO_PAD.encode(ua_public.as_bytes());
        let auth_secret = [0x42u8; 16];
        let auth_b64 = URL_SAFE_NO_PAD.encode(auth_secret);

        let payload = sample_payload();
        let plaintext = serde_json::to_vec(&payload).unwrap();

        let body =
            encrypt_web_push_payload(&p256dh_b64, &auth_b64, &plaintext).expect("encrypted body");
        // Header is 16 (salt) + 4 (rs) + 1 (idlen=65) + 65 (as_pub) = 86 bytes
        assert!(body.len() > 86);
        assert_eq!(body[20], 65);

        let salt = &body[0..16];
        let as_pub_bytes = &body[21..86];
        let ciphertext = &body[86..];

        // Subscriber-side decryption per RFC 8291 + RFC 8188
        let as_public = PublicKey::from_sec1_bytes(as_pub_bytes).unwrap();
        let shared = diffie_hellman(ua_secret.to_nonzero_scalar(), as_public.as_affine());

        let mut key_info = Vec::new();
        key_info.extend_from_slice(b"WebPush: info\0");
        key_info.extend_from_slice(ua_public.as_bytes());
        key_info.extend_from_slice(as_pub_bytes);

        let prk_key = Hkdf::<Sha256>::new(Some(&auth_secret), shared.raw_secret_bytes());
        let mut ikm = [0u8; 32];
        prk_key.expand(&key_info, &mut ikm).unwrap();

        let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
        let mut cek = [0u8; 16];
        prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek)
            .unwrap();
        let mut nonce = [0u8; 12];
        prk.expand(b"Content-Encoding: nonce\0", &mut nonce)
            .unwrap();

        let cipher = Aes128Gcm::new_from_slice(&cek).unwrap();
        let decrypted = cipher
            .decrypt(Nonce::from_slice(&nonce), ciphertext)
            .expect("subscriber decryption succeeds");
        assert_eq!(decrypted.last().copied(), Some(0x02));
        let decoded: PushPayload =
            serde_json::from_slice(&decrypted[..decrypted.len() - 1]).unwrap();
        assert_eq!(decoded, payload);
    }
}
