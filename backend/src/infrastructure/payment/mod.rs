use std::{collections::BTreeMap, env, net::IpAddr};

use chrono::{DateTime, FixedOffset, Utc};
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256, Sha512};
use url::Url;

#[derive(Clone)]
pub struct PaymentProvider {
    merchant: String,
    secret: String,
    sandbox: Option<(Url, Url)>,
}

impl PaymentProvider {
    pub(crate) fn from_env() -> Option<Self> {
        if env::var("VNPAY_SANDBOX_VERIFIED").as_deref() != Ok("true") {
            return None;
        }
        let merchant = env::var("VNP_TMN_CODE").ok()?;
        let secret = env::var("VNP_HASH_SECRET").ok()?;
        let checkout = Url::parse(&env::var("VNP_URL").ok()?).ok()?;
        let return_url = Url::parse(&env::var("VNP_RETURN_URL").ok()?).ok()?;
        let sandbox_checkout = checkout.scheme() == "https"
            && matches!(
                checkout.host_str(),
                Some("sandbox.vnpayment.vn" | "sandbox.vnpaytest.vn")
            )
            && checkout.username().is_empty()
            && checkout.password().is_none()
            && checkout.query().is_none()
            && checkout.fragment().is_none();
        let local_return = return_url.scheme() == "http"
            && matches!(
                return_url.host_str(),
                Some("localhost" | "127.0.0.1" | "[::1]")
            );
        let valid_return = (return_url.scheme() == "https" || local_return)
            && return_url.host().is_some()
            && return_url.username().is_empty()
            && return_url.password().is_none()
            && return_url.fragment().is_none();
        if !sandbox_checkout || !valid_return || merchant.is_empty() || secret.is_empty() {
            return None;
        }
        Some(Self {
            merchant,
            secret,
            sandbox: Some((checkout, return_url)),
        })
    }

    /// Isolated integration tests can inject a synthetic merchant and secret.
    pub fn simulation(merchant: impl Into<String>, secret: impl Into<String>) -> Self {
        Self {
            merchant: merchant.into(),
            secret: secret.into(),
            sandbox: None,
        }
    }

    pub(crate) fn gateway(&self) -> &'static str {
        if self.sandbox.is_some() {
            "VNPAY"
        } else {
            "SIMULATION"
        }
    }

    pub(crate) fn merchant(&self) -> &str {
        &self.merchant
    }

    fn mac(&self, data: &str) -> Hmac<Sha512> {
        let mut mac = Hmac::<Sha512>::new_from_slice(self.secret.as_bytes())
            .expect("HMAC accepts any key length");
        mac.update(data.as_bytes());
        mac
    }

    pub(crate) fn checkout(
        &self,
        reference: &str,
        value: i64,
        created: DateTime<Utc>,
        expires: DateTime<Utc>,
        ip: Option<IpAddr>,
    ) -> Option<String> {
        let Some((checkout, return_url)) = &self.sandbox else {
            return Some(format!(
                "https://checkout.example.invalid/SIMULATION/{reference}"
            ));
        };
        let timezone = FixedOffset::east_opt(7 * 3600).expect("valid Sandbox timezone");
        let formatted = |time: DateTime<Utc>| {
            time.with_timezone(&timezone)
                .format("%Y%m%d%H%M%S")
                .to_string()
        };
        let fields = BTreeMap::from([
            ("vnp_Amount", value.checked_mul(100)?.to_string()),
            ("vnp_Command", "pay".to_owned()),
            ("vnp_CreateDate", formatted(created)),
            ("vnp_CurrCode", "VND".to_owned()),
            ("vnp_ExpireDate", formatted(expires)),
            ("vnp_IpAddr", ip?.to_string()),
            ("vnp_Locale", "vn".to_owned()),
            ("vnp_OrderInfo", "Medi-Cine booking".to_owned()),
            ("vnp_OrderType", "other".to_owned()),
            ("vnp_ReturnUrl", return_url.to_string()),
            ("vnp_TmnCode", self.merchant.clone()),
            ("vnp_TxnRef", reference.to_owned()),
            ("vnp_Version", "2.1.0".to_owned()),
        ]);
        let canonical = canonical_query(&fields);
        let signature = hex::encode(self.mac(&canonical).finalize().into_bytes());
        let url = format!("{checkout}?{canonical}&vnp_SecureHash={signature}");
        (url.len() <= 2048).then_some(url)
    }

    pub(crate) fn verify(&self, query: &str) -> Result<ProviderResult, &'static str> {
        if query.len() > 8192 {
            return Err("97");
        }
        if query.split('&').take(65).count() > 64 {
            return Err("97");
        }
        let mut fields = BTreeMap::new();
        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
            if fields
                .insert(key.into_owned(), value.into_owned())
                .is_some()
            {
                return Err("97");
            }
        }
        let signature = fields
            .remove("vnp_SecureHash")
            .and_then(|sig| hex::decode(sig).ok())
            .ok_or("97")?;
        fields.remove("vnp_SecureHashType");
        fields.retain(|key, _| key.starts_with("vnp_"));
        let canonical = canonical_query(&fields);
        self.mac(&canonical)
            .verify_slice(&signature)
            .map_err(|_| "97")?;
        if fields.get("vnp_TmnCode") != Some(&self.merchant) {
            return Err("97");
        }
        let reference = fields
            .get("vnp_TxnRef")
            .filter(|value| !value.is_empty() && value.len() <= 255)
            .cloned()
            .ok_or("01")?;
        let amount_hundredths = fields
            .get("vnp_Amount")
            .filter(|amount| amount.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|amount| amount.parse::<i64>().ok())
            .ok_or("04")?;
        let transaction = fields
            .get("vnp_TransactionNo")
            .filter(|value| !value.is_empty() && value.len() <= 255)
            .cloned()
            .ok_or("99")?;
        let code = |name| {
            fields
                .get(name)
                .filter(|code| code.len() == 2 && code.bytes().all(|b| b.is_ascii_digit()))
                .map(String::as_str)
                .ok_or("99")
        };
        let outcome = if code("vnp_ResponseCode")? == "00" && code("vnp_TransactionStatus")? == "00"
        {
            "SUCCESS"
        } else {
            "FAILED"
        };
        Ok(ProviderResult {
            reference,
            amount_hundredths,
            transaction,
            outcome,
            fingerprint: hex::encode(Sha256::digest(canonical)),
            fields,
        })
    }
}

fn canonical_query<K: AsRef<str>>(fields: &BTreeMap<K, String>) -> String {
    let encode = |value: &str| {
        url::form_urlencoded::byte_serialize(value.as_bytes())
            .collect::<String>()
            // Match the VNPAY canonical form used by the repository's Python verifier.
            .replace('*', "%2A")
            .replace("%7E", "~")
    };
    fields
        .iter()
        .map(|(name, value)| format!("{}={}", encode(name.as_ref()), encode(value)))
        .collect::<Vec<_>>()
        .join("&")
}

pub(crate) struct ProviderResult {
    pub reference: String,
    pub amount_hundredths: i64,
    pub transaction: String,
    pub outcome: &'static str,
    pub fingerprint: String,
    pub fields: BTreeMap<String, String>,
}
