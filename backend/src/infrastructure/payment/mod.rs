use std::{collections::BTreeMap, env, net::IpAddr, sync::Arc};

use chrono::{DateTime, FixedOffset, Utc};
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use url::Url;
use uuid::Uuid;

use crate::shared::redact::Redacted;

const MAX_CONCURRENT_GATEWAY_REQUESTS: usize = 16;
const DEFAULT_KEY_ID: &str = "default";

const TRANSACTION_RESPONSE_FIELDS: [&str; 13] = [
    "responseId",
    "command",
    "responseCode",
    "message",
    "accountId",
    "providerRef",
    "amount",
    "bankCode",
    "paidAt",
    "transactionId",
    "transactionType",
    "statusCode",
    "orderInfo",
];

fn build_gateway_client() -> Result<reqwest::Client, &'static str> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(15))
        .pool_max_idle_per_host(8)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| "Mock gateway client unavailable")
}

fn parse_key_ring(raw: &str) -> Option<(String, BTreeMap<String, Redacted<String>>)> {
    let mut keys = BTreeMap::new();
    let mut active = None;
    for entry in raw.split(',') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (kid, secret) = trimmed.split_once(':')?;
        let kid = kid.trim();
        let secret = secret.trim();
        if kid.is_empty()
            || kid.len() > 64
            || !kid
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || secret.is_empty()
        {
            return None;
        }
        if active.is_none() {
            active = Some(kid.to_owned());
        }
        keys.insert(kid.to_owned(), Redacted::new(secret.to_owned()));
    }
    Some((active?, keys))
}

#[derive(Clone)]
pub struct PaymentProvider {
    merchant: String,
    active_key_id: String,
    secrets: BTreeMap<String, Redacted<String>>,
    client: reqwest::Client,
    concurrency: Arc<Semaphore>,
    remote: Option<(Url, Url, Url)>,
}

impl PaymentProvider {
    pub fn from_env() -> Option<Self> {
        let (active_key_id, secrets) = if let Ok(raw) = env::var("MOCK_GATEWAY_WEBHOOK_SECRETS") {
            if !raw.trim().is_empty() {
                parse_key_ring(&raw)?
            } else {
                let secret = env::var("MOCK_GATEWAY_WEBHOOK_SECRET").ok()?;
                if secret.trim().is_empty() {
                    return None;
                }
                (
                    DEFAULT_KEY_ID.to_owned(),
                    BTreeMap::from([(DEFAULT_KEY_ID.to_owned(), Redacted::new(secret))]),
                )
            }
        } else {
            let secret = env::var("MOCK_GATEWAY_WEBHOOK_SECRET").ok()?;
            if secret.trim().is_empty() {
                return None;
            }
            (
                DEFAULT_KEY_ID.to_owned(),
                BTreeMap::from([(DEFAULT_KEY_ID.to_owned(), Redacted::new(secret))]),
            )
        };
        let base = Url::parse(&env::var("MOCK_GATEWAY_BASE_URL").ok()?).ok()?;
        let local = base.scheme() == "http"
            && matches!(base.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if !(base.scheme() == "https" || local)
            || base.host().is_none()
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
            || base.path() != "/"
        {
            return None;
        }
        let client = build_gateway_client().ok()?;
        Some(Self {
            merchant: "medi-cine".to_owned(),
            active_key_id,
            secrets,
            client,
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_GATEWAY_REQUESTS)),
            remote: Some((base.join("checkout").ok()?, base.clone(), base)),
        })
    }

    /// Isolated integration tests can inject a synthetic merchant and secret.
    pub fn simulation(merchant: impl Into<String>, secret: impl Into<String>) -> Self {
        Self {
            merchant: merchant.into(),
            active_key_id: DEFAULT_KEY_ID.to_owned(),
            secrets: BTreeMap::from([(DEFAULT_KEY_ID.to_owned(), Redacted::new(secret.into()))]),
            client: build_gateway_client().expect("reqwest client builds"),
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_GATEWAY_REQUESTS)),
            remote: None,
        }
    }

    /// Isolated integration tests can inject a key ring for webhook key rotation checks.
    pub fn with_key_ring(
        merchant: impl Into<String>,
        active_key_id: impl Into<String>,
        keys: impl IntoIterator<Item = (String, String)>,
    ) -> Self {
        let active_key_id = active_key_id.into();
        let secrets = keys
            .into_iter()
            .map(|(k, v)| (k, Redacted::new(v)))
            .collect();
        Self {
            merchant: merchant.into(),
            active_key_id,
            secrets,
            client: build_gateway_client().expect("reqwest client builds"),
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_GATEWAY_REQUESTS)),
            remote: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn local_gateway_fixture(merchant: &str, secret: &str, endpoint: Url) -> Self {
        Self {
            merchant: merchant.to_owned(),
            active_key_id: DEFAULT_KEY_ID.to_owned(),
            secrets: BTreeMap::from([(
                DEFAULT_KEY_ID.to_owned(),
                Redacted::new(secret.to_owned()),
            )]),
            client: build_gateway_client().expect("reqwest client builds"),
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_GATEWAY_REQUESTS)),
            remote: Some((endpoint.clone(), endpoint.clone(), endpoint)),
        }
    }

    pub(crate) fn gateway(&self) -> &'static str {
        if self.remote.is_some() {
            "MOCK_GATEWAY"
        } else {
            "SIMULATION"
        }
    }

    pub(crate) fn merchant(&self) -> &str {
        &self.merchant
    }

    fn mac_with_secret(secret: &str, data: &str) -> Hmac<Sha256> {
        let mut mac =
            Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
        mac.update(data.as_bytes());
        mac
    }

    fn mac(&self, data: &str) -> Hmac<Sha256> {
        let secret = self
            .secrets
            .get(&self.active_key_id)
            .or_else(|| self.secrets.values().next())
            .expect("payment provider has at least one configured secret");
        Self::mac_with_secret(secret.expose(), data)
    }

    fn verify_with_key_id(
        &self,
        canonical: &str,
        signature: &[u8],
        key_id: Option<&str>,
    ) -> Result<(), &'static str> {
        if let Some(kid) = key_id {
            let secret = self.secrets.get(kid).ok_or("97")?;
            return Self::mac_with_secret(secret.expose(), canonical)
                .verify_slice(signature)
                .map_err(|_| "97");
        }
        // Without keyId, accept active or any retained previous secret during rotation window.
        for secret in self.secrets.values() {
            if Self::mac_with_secret(secret.expose(), canonical)
                .verify_slice(signature)
                .is_ok()
            {
                return Ok(());
            }
        }
        Err("97")
    }

    async fn initiate(
        &self,
        reference: &str,
        amount: i64,
        created: DateTime<Utc>,
        expires: DateTime<Utc>,
        ip: Option<IpAddr>,
    ) -> Option<String> {
        let url = self.checkout(reference, amount, created, expires, ip)?;
        if let Some((_, _, endpoint)) = &self.remote {
            let _permit = self.concurrency.try_acquire().ok()?;
            let checkout = Url::parse(&url).ok()?;
            let fields: BTreeMap<String, String> = checkout.query_pairs().into_owned().collect();
            let response = self
                .client
                .post(endpoint.join("payments").ok()?)
                .json(&fields)
                .send()
                .await
                .ok()?;
            if !response.status().is_success() {
                return None;
            }
        }
        Some(url)
    }

    pub(crate) fn checkout(
        &self,
        reference: &str,
        value: i64,
        created: DateTime<Utc>,
        expires: DateTime<Utc>,
        ip: Option<IpAddr>,
    ) -> Option<String> {
        let Some((checkout, return_url, _)) = &self.remote else {
            return Some(format!(
                "https://checkout.example.invalid/SIMULATION/{reference}"
            ));
        };
        let formatted = |time: DateTime<Utc>| time.to_rfc3339();
        let fields = BTreeMap::from([
            ("amount", value.to_string()),
            ("command", "pay".to_owned()),
            ("createdAt", formatted(created)),
            ("currency", "VND".to_owned()),
            ("expiresAt", formatted(expires)),
            ("ipAddress", ip.map(|ip| ip.to_string()).unwrap_or_default()),
            ("locale", "vn".to_owned()),
            ("orderInfo", "Medi-Cine booking".to_owned()),
            ("orderType", "other".to_owned()),
            ("returnUrl", return_url.to_string()),
            ("accountId", self.merchant.clone()),
            ("providerRef", reference.to_owned()),
            ("version", "2.1.0".to_owned()),
        ]);
        let canonical = canonical_query(&fields);
        let signature = hex::encode(self.mac(&canonical).finalize().into_bytes());
        let url = format!("{checkout}?{canonical}&signature={signature}");
        (url.len() <= 2048).then_some(url)
    }

    fn verify(&self, query: &str) -> Result<ProviderResult, &'static str> {
        if query.len() > 8192 {
            return Err("97");
        }
        let UniqueFields(mut fields) = serde_json::from_str(query).map_err(|_| "97")?;
        let signature = fields
            .remove("signature")
            .and_then(|sig| hex::decode(sig).ok())
            .ok_or("97")?;

        let key_id = fields.get("keyId").cloned();
        if let Some(kid) = key_id.as_deref()
            && (kid.is_empty()
                || kid.len() > 64
                || !kid
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        {
            return Err("97");
        }

        let canonical = canonical_query(&fields);
        self.verify_with_key_id(&canonical, &signature, key_id.as_deref())?;
        if fields.get("accountId") != Some(&self.merchant) {
            return Err("97");
        }
        let provider_event_id = match fields.get("eventId") {
            Some(eid) => {
                if eid.is_empty()
                    || eid.len() > 128
                    || !eid.bytes().all(|b| (0x21..=0x7e).contains(&b))
                {
                    return Err("99");
                }
                Some(eid.clone())
            }
            None => None,
        };
        let sent_at = match fields.get("sentAt") {
            Some(raw_ts) => Some(
                DateTime::parse_from_rfc3339(raw_ts)
                    .map(|dt| dt.with_timezone(&Utc))
                    .map_err(|_| "99")?,
            ),
            None => None,
        };
        let reference = fields
            .get("providerRef")
            .filter(|value| !value.is_empty() && value.len() <= 255)
            .cloned()
            .ok_or("01")?;
        let amount_vnd = fields
            .get("amount")
            .filter(|amount| amount.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|amount| amount.parse::<i64>().ok())
            .ok_or("04")?;
        let transaction = fields
            .get("transactionId")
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
        let outcome = match (code("responseCode")?, code("statusCode")?) {
            ("00", "00" | "20") => "SUCCESS",
            (_, "02" | "08" | "09" | "11") => "FAILED",
            _ => return Err("99"),
        };
        Ok(ProviderResult {
            reference,
            amount_vnd,
            transaction,
            outcome,
            fingerprint: hex::encode(Sha256::digest(canonical)),
            provider_event_id,
            key_id,
            sent_at,
            raw_body: query.to_owned(),
            fields,
        })
    }

    async fn query_status(
        &self,
        reference: &str,
        amount_vnd: i64,
        transaction_date: DateTime<Utc>,
        request_time: DateTime<Utc>,
    ) -> Result<Option<ProviderResult>, &'static str> {
        let raw = self
            .query_transaction(reference, transaction_date, request_time)
            .await?;
        self.verify_payment_status(&raw, reference, amount_vnd)
    }

    async fn query_transaction(
        &self,
        reference: &str,
        transaction_date: DateTime<Utc>,
        request_time: DateTime<Utc>,
    ) -> Result<String, &'static str> {
        let ordered = [
            Uuid::new_v4().simple().to_string(),
            "2.1.0".to_owned(),
            "query-status".to_owned(),
            self.merchant.clone(),
            reference.to_owned(),
            provider_time(transaction_date),
            provider_time(request_time),
            provider_ip()?,
            format!("Medi-Cine payment query {reference}"),
        ];
        let request_names = [
            "requestId",
            "version",
            "command",
            "accountId",
            "providerRef",
            "transactionDate",
            "createdAt",
            "ipAddress",
            "orderInfo",
        ];
        self.post_transaction(request_names, ordered).await
    }

    async fn post_transaction<const N: usize>(
        &self,
        request_names: [&str; N],
        ordered: [String; N],
    ) -> Result<String, &'static str> {
        let Some((_, _, endpoint)) = &self.remote else {
            return Err("MOCK_GATEWAY transactions are disabled for simulation providers");
        };
        let request_hmac = self.mac(&ordered.join("|"));
        let signature = hex::encode(request_hmac.finalize().into_bytes());
        let mut body = serde_json::Map::new();
        for (name, value) in request_names.into_iter().zip(ordered) {
            body.insert(name.to_owned(), value.into());
        }
        body.insert("signature".to_owned(), signature.into());
        let _permit = self
            .concurrency
            .try_acquire()
            .map_err(|_| "Mock gateway concurrency limit reached")?;
        let command = body["command"].as_str().unwrap_or_default().to_owned();
        let allow_retry = command == "query-status";
        let max_attempts = if allow_retry { 2 } else { 1 };
        let mut last_err = "Mock gateway endpoint unavailable";
        let mut response_opt = None;
        for attempt in 0..max_attempts {
            let request = if command == "query-status" {
                let reference = body["providerRef"]
                    .as_str()
                    .ok_or("Missing provider reference")?;
                let mut url = endpoint
                    .join("payments/")
                    .map_err(|_| "Invalid gateway URL")?;
                url.path_segments_mut()
                    .map_err(|_| "Invalid gateway URL")?
                    .pop_if_empty()
                    .push(reference);
                self.client.get(url).query(&body)
            } else {
                self.client
                    .post(
                        endpoint
                            .join("refunds")
                            .map_err(|_| "Invalid gateway URL")?,
                    )
                    .json(&body)
            };
            match request.header("Accept", "application/json").send().await {
                Ok(resp) => {
                    response_opt = Some(resp);
                    break;
                }
                Err(_) if attempt + 1 < max_attempts => {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                Err(_) => {
                    last_err = "Mock gateway endpoint unavailable";
                }
            }
        }
        let mut response = response_opt.ok_or(last_err)?;
        if !response.status().is_success() {
            return Err("MOCK_GATEWAY transaction endpoint rejected the request");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "MOCK_GATEWAY transaction response unavailable")?
        {
            if chunk.len() > 8192 - bytes.len() {
                return Err("MOCK_GATEWAY transaction response exceeds the size limit");
            }
            bytes.extend_from_slice(&chunk);
        }
        String::from_utf8(bytes).map_err(|_| "MOCK_GATEWAY transaction response is not UTF-8")
    }

    fn verify_transaction_response<'a>(
        &self,
        raw: &str,
        response_names: impl IntoIterator<Item = &'a str>,
    ) -> Result<BTreeMap<String, String>, &'static str> {
        let value: serde_json::Value =
            serde_json::from_str(raw).map_err(|_| "MOCK_GATEWAY returned invalid JSON")?;
        let object = value
            .as_object()
            .ok_or("MOCK_GATEWAY returned invalid JSON")?;
        let response_value = |name: &str| -> String {
            object
                .get(name)
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .unwrap_or_default()
        };
        let fields: Vec<_> = response_names
            .into_iter()
            .map(|name| (name.to_owned(), response_value(name)))
            .collect();
        let signed_values: Vec<_> = fields.iter().map(|(_, value)| value.as_str()).collect();
        let supplied = object
            .get("signature")
            .and_then(serde_json::Value::as_str)
            .and_then(|value| hex::decode(value).ok())
            .ok_or("MOCK_GATEWAY signature is missing or invalid")?;
        let response_hmac = self.mac(&signed_values.join("|"));
        response_hmac
            .verify_slice(&supplied)
            .map_err(|_| "MOCK_GATEWAY signature mismatch")?;
        Ok(fields.into_iter().collect())
    }

    fn verify_payment_status(
        &self,
        raw: &str,
        reference: &str,
        expected_amount: i64,
    ) -> Result<Option<ProviderResult>, &'static str> {
        let fields = self.verify_transaction_response(
            raw,
            TRANSACTION_RESPONSE_FIELDS
                .into_iter()
                .chain(["promotionCode", "promotionAmount"]),
        )?;
        if fields.get("command").map(String::as_str) != Some("query-status")
            || fields.get("responseCode").map(String::as_str) != Some("00")
            || fields.get("accountId") != Some(&self.merchant)
            || fields.get("providerRef").map(String::as_str) != Some(reference)
            || fields.get("transactionType").map(String::as_str) != Some("01")
        {
            return Err("gateway status query response does not match the payment");
        }
        let amount_vnd = fields
            .get("amount")
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or("gateway status query amount is invalid")?;
        if amount_vnd != expected_amount {
            return Err("gateway status query amount mismatch");
        }
        let transaction_status = fields
            .get("statusCode")
            .filter(|status| status.len() == 2 && status.bytes().all(|byte| byte.is_ascii_digit()))
            .map(String::as_str)
            .ok_or("gateway status query transaction status is invalid")?;
        let outcome = match transaction_status {
            "00" | "20" => "SUCCESS",
            "02" | "08" | "11" => "FAILED",
            _ => return Ok(None),
        };
        let transaction = fields
            .get("transactionId")
            .filter(|value| {
                (1..=15).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit())
            })
            .cloned()
            .ok_or("gateway status query transaction number is invalid")?;
        let fingerprint = hex::encode(Sha256::digest(raw.as_bytes()));
        Ok(Some(ProviderResult {
            reference: reference.to_owned(),
            amount_vnd,
            transaction,
            outcome,
            fingerprint,
            provider_event_id: None,
            key_id: None,
            sent_at: None,
            raw_body: raw.to_owned(),
            fields,
        }))
    }

    async fn submit_refund(
        &self,
        request: RefundRequest<'_>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str> {
        let order_info = format!("Medi-Cine refund {}", request.id.simple());
        let amount = request.amount;
        let request_names = [
            "requestId",
            "version",
            "command",
            "accountId",
            "transactionType",
            "providerRef",
            "amount",
            "transactionId",
            "transactionDate",
            "createdBy",
            "createdAt",
            "ipAddress",
            "orderInfo",
        ];
        let values = [
            request.id.simple().to_string(),
            "2.1.0".to_owned(),
            "refund".to_owned(),
            self.merchant.clone(),
            "02".to_owned(),
            request.payment_reference.to_owned(),
            amount.to_string(),
            request.payment_transaction.to_owned(),
            provider_time(request.payment_created_at),
            format!("medi-cine-admin-{}", request.approved_by),
            provider_time(now),
            provider_ip()?,
            order_info.clone(),
        ];
        let raw = self.post_transaction(request_names, values).await?;
        let response =
            self.verify_refund_response(raw, request.payment_reference, amount, &order_info)?;
        if matches!(
            &response.outcome,
            RefundOutcome::Confirmed(transaction) | RefundOutcome::Unresolved(Some(transaction))
                if transaction == request.payment_transaction
        ) {
            return Err(
                "MOCK_GATEWAY refund response returned the original payment transaction number",
            );
        }
        Ok(response)
    }

    fn verify_refund_response(
        &self,
        raw: String,
        reference: &str,
        amount: i64,
        order_info: &str,
    ) -> Result<RefundResponse, &'static str> {
        let fields = self.verify_transaction_response(&raw, TRANSACTION_RESPONSE_FIELDS)?;
        if !matches!(fields["command"].as_str(), "" | "refund")
            || !self.matches_full_refund(&fields, reference, amount)
            || (!fields["orderInfo"].is_empty() && fields["orderInfo"] != order_info)
        {
            return Err("MOCK_GATEWAY refund response does not match the approved refund");
        }
        Self::refund_outcome(raw, &fields)
    }

    async fn query_refund(
        &self,
        request: RefundRequest<'_>,
        known_transaction: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str> {
        let raw = self
            .query_transaction(request.payment_reference, request.payment_created_at, now)
            .await?;
        self.verify_refund_query(raw, request, known_transaction)
    }

    fn verify_refund_query(
        &self,
        raw: String,
        request: RefundRequest<'_>,
        known_transaction: Option<&str>,
    ) -> Result<RefundResponse, &'static str> {
        let fields = self.verify_transaction_response(
            &raw,
            TRANSACTION_RESPONSE_FIELDS
                .into_iter()
                .chain(["promotionCode", "promotionAmount"]),
        )?;
        let amount = request.amount;
        let order_info = format!("Medi-Cine refund {}", request.id.simple());
        let refund_transaction = &fields["transactionId"];
        if !matches!(fields["command"].as_str(), "" | "query-status")
            || fields["responseCode"] != "00"
            || !self.matches_full_refund(&fields, request.payment_reference, amount)
            || refund_transaction == request.payment_transaction
            || match known_transaction {
                Some(known) => refund_transaction != known,
                None => fields["orderInfo"] != order_info,
            }
        {
            return Err("gateway status query did not identify the approved refund");
        }
        Self::refund_outcome(raw, &fields)
    }

    fn matches_full_refund(
        &self,
        fields: &BTreeMap<String, String>,
        reference: &str,
        amount: i64,
    ) -> bool {
        fields["accountId"] == self.merchant
            && fields["providerRef"] == reference
            && fields["amount"].parse::<i64>().ok() == Some(amount)
            && fields["transactionType"] == "02"
    }

    fn refund_outcome(
        raw: String,
        fields: &BTreeMap<String, String>,
    ) -> Result<RefundResponse, &'static str> {
        let response_code = fields["responseCode"].as_str();
        let status = fields["statusCode"].as_str();
        let transaction = &fields["transactionId"];
        let valid_transaction = (1..=15).contains(&transaction.len())
            && transaction.bytes().all(|byte| byte.is_ascii_digit())
            && transaction.bytes().any(|byte| byte != b'0');
        let outcome = match (response_code, status) {
            ("00", "00") if valid_transaction => RefundOutcome::Confirmed(transaction.clone()),
            ("00", "00") => return Err("Confirmed refund reference is invalid"),
            ("00", "09") => RefundOutcome::Rejected,
            ("00", _) if valid_transaction => RefundOutcome::Unresolved(Some(transaction.clone())),
            _ => RefundOutcome::Unresolved(None),
        };
        Ok(RefundResponse { raw, outcome })
    }
}

/// Adapter boundary: booking/payment state transitions remain in the domain handlers.
#[allow(async_fn_in_trait)]
pub trait PaymentGatewayClient {
    async fn initiate_payment(
        &self,
        reference: &str,
        amount: i64,
        created: DateTime<Utc>,
        expires: DateTime<Utc>,
        ip: Option<IpAddr>,
    ) -> Option<String>;
    async fn query_payment_status(
        &self,
        reference: &str,
        amount: i64,
        created: DateTime<Utc>,
        now: DateTime<Utc>,
    ) -> Result<Option<ProviderResult>, &'static str>;
    fn verify_webhook_signature(&self, payload: &str) -> Result<ProviderResult, &'static str>;
    async fn submit_full_refund(
        &self,
        request: RefundRequest<'_>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str>;
    async fn reconcile_refund(
        &self,
        request: RefundRequest<'_>,
        known_transaction: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str>;
}

impl PaymentGatewayClient for PaymentProvider {
    async fn initiate_payment(
        &self,
        reference: &str,
        amount: i64,
        created: DateTime<Utc>,
        expires: DateTime<Utc>,
        ip: Option<IpAddr>,
    ) -> Option<String> {
        self.initiate(reference, amount, created, expires, ip).await
    }
    async fn query_payment_status(
        &self,
        reference: &str,
        amount: i64,
        created: DateTime<Utc>,
        now: DateTime<Utc>,
    ) -> Result<Option<ProviderResult>, &'static str> {
        self.query_status(reference, amount, created, now).await
    }
    fn verify_webhook_signature(&self, payload: &str) -> Result<ProviderResult, &'static str> {
        self.verify(payload)
    }
    async fn submit_full_refund(
        &self,
        request: RefundRequest<'_>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str> {
        self.submit_refund(request, now).await
    }
    async fn reconcile_refund(
        &self,
        request: RefundRequest<'_>,
        known_transaction: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str> {
        self.query_refund(request, known_transaction, now).await
    }
}

struct UniqueFields(BTreeMap<String, String>);
impl<'de> serde::Deserialize<'de> for UniqueFields {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct FieldsVisitor;
        impl<'de> serde::de::Visitor<'de> for FieldsVisitor {
            type Value = UniqueFields;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("unique signed webhook fields")
            }
            fn visit_map<M: serde::de::MapAccess<'de>>(
                self,
                mut map: M,
            ) -> Result<Self::Value, M::Error> {
                let mut fields = BTreeMap::new();
                while let Some((key, value)) = map.next_entry::<String, serde_json::Value>()? {
                    if ![
                        "accountId",
                        "providerRef",
                        "amount",
                        "responseCode",
                        "statusCode",
                        "transactionId",
                        "paidAt",
                        "eventId",
                        "sentAt",
                        "keyId",
                        "signature",
                    ]
                    .contains(&key.as_str())
                    {
                        return Err(serde::de::Error::custom("unknown webhook field"));
                    }
                    let value = if key == "amount" {
                        value
                            .as_i64()
                            .filter(|n| *n > 0 && *n <= 9_000_000_000_000)
                            .map(|n| n.to_string())
                    } else {
                        value.as_str().map(str::to_owned)
                    }
                    .ok_or_else(|| serde::de::Error::custom("invalid webhook field type"))?;
                    if fields.insert(key, value).is_some() {
                        return Err(serde::de::Error::custom("duplicate webhook field"));
                    }
                }
                Ok(UniqueFields(fields))
            }
        }
        d.deserialize_map(FieldsVisitor)
    }
}

pub struct RefundRequest<'a> {
    pub id: Uuid,
    pub payment_reference: &'a str,
    pub payment_transaction: &'a str,
    pub payment_created_at: DateTime<Utc>,
    pub amount: i64,
    pub approved_by: i64,
}

pub enum RefundOutcome {
    Confirmed(String),
    Rejected,
    Unresolved(Option<String>),
}

pub struct RefundResponse {
    pub raw: String,
    pub outcome: RefundOutcome,
}

fn provider_time(value: DateTime<Utc>) -> String {
    value
        .with_timezone(&FixedOffset::east_opt(7 * 3600).expect("GMT+7"))
        .format("%Y%m%d%H%M%S")
        .to_string()
}

fn provider_ip() -> Result<String, &'static str> {
    env::var("MOCK_GATEWAY_CLIENT_IP")
        .unwrap_or_else(|_| "127.0.0.1".to_owned())
        .parse::<IpAddr>()
        .map(|ip| ip.to_string())
        .map_err(|_| "MOCK_GATEWAY transaction client IP address is invalid")
}

fn canonical_query<K: AsRef<str>>(fields: &BTreeMap<K, String>) -> String {
    let encode = |value: &str| {
        url::form_urlencoded::byte_serialize(value.as_bytes())
            .collect::<String>()
            // Match the MOCK_GATEWAY canonical form used by the repository's Python verifier.
            .replace('*', "%2A")
            .replace("%7E", "~")
    };
    fields
        .iter()
        .map(|(name, value)| format!("{}={}", encode(name.as_ref()), encode(value)))
        .collect::<Vec<_>>()
        .join("&")
}

pub struct ProviderResult {
    pub reference: String,
    pub amount_vnd: i64,
    pub transaction: String,
    pub outcome: &'static str,
    pub fingerprint: String,
    pub provider_event_id: Option<String>,
    pub key_id: Option<String>,
    pub sent_at: Option<DateTime<Utc>>,
    pub raw_body: String,
    pub fields: BTreeMap<String, String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webhook_uses_cross_language_sha256_vector_and_unscaled_vnd() {
        let provider = PaymentProvider::simulation("medi-cine", "test-only-gateway-secret");
        // Independent Node crypto vector also exercised by the Worker tests.
        let body = r#"{"accountId":"medi-cine","providerRef":"abc","amount":190000,"responseCode":"00","statusCode":"00","transactionId":"42","signature":"424160955e181b2eeb743e0203a25c7ad7549c6843d7dd93345ccce507200cee"}"#;
        let evidence = provider.verify_webhook_signature(body).unwrap();
        assert_eq!(evidence.amount_vnd, 190000);
        assert_eq!(evidence.outcome, "SUCCESS");
        assert!(
            provider
                .verify_webhook_signature(&body.replace("190000", "190001"))
                .is_err()
        );
        assert!(
            provider
                .verify_webhook_signature(&body.replace("190000", "19000000"))
                .is_err()
        );
        assert!(
            provider
                .verify_webhook_signature(&body.replace("190000", "\"190000\""))
                .is_err()
        );
        assert!(
            provider
                .verify_webhook_signature(&body.replace("190000", "190000.5"))
                .is_err()
        );
        assert!(
            provider
                .verify_webhook_signature(&body.replace("{", "{\"amount\":190000,"))
                .is_err()
        );
        assert!(
            provider
                .verify_webhook_signature(&body.replace("{", "{\"unknown\":\"value\","))
                .is_err()
        );
        assert!(
            provider
                .verify_webhook_signature(&body.replace("signature", "missingSignature"))
                .is_err()
        );
        assert!(
            PaymentProvider::simulation("medi-cine", "wrong-secret")
                .verify_webhook_signature(body)
                .is_err()
        );
    }

    #[tokio::test]
    async fn initiation_retries_the_same_reference_with_signed_integer_vnd_fields() {
        use axum::{Json, Router, extract::State, routing::post};
        use std::sync::{Arc, Mutex};
        type PaymentFields = BTreeMap<String, String>;
        type PaymentCalls = Arc<Mutex<Vec<PaymentFields>>>;
        let calls: PaymentCalls = Arc::new(Mutex::new(Vec::new()));
        async fn initiate(
            State(calls): State<PaymentCalls>,
            Json(fields): Json<PaymentFields>,
        ) -> axum::http::StatusCode {
            calls.lock().unwrap().push(fields);
            axum::http::StatusCode::OK
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint: Url = format!("http://{}/", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        let server = tokio::spawn(
            axum::serve(
                listener,
                Router::new()
                    .route("/payments", post(initiate))
                    .with_state(calls.clone()),
            )
            .into_future(),
        );
        let provider = PaymentProvider::local_gateway_fixture(
            "medi-cine",
            "test-only-gateway-secret",
            endpoint,
        );
        let now = Utc::now();
        let expires = now + chrono::Duration::minutes(10);
        let first = provider
            .initiate_payment("same-reference", 190000, now, expires, None)
            .await
            .unwrap();
        let second = provider
            .initiate_payment("same-reference", 190000, now, expires, None)
            .await
            .unwrap();
        assert_eq!(first, second);
        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0], calls[1]);
        assert_eq!(calls[0]["amount"], "190000");
        assert_eq!(calls[0]["providerRef"], "same-reference");
        let mut fields = calls[0].clone();
        let signature = hex::decode(fields.remove("signature").unwrap()).unwrap();
        provider
            .mac(&canonical_query(&fields))
            .verify_slice(&signature)
            .unwrap();
        server.abort();
    }

    #[test]
    fn gateway_status_only_finalizes_verified_terminal_payment_statuses() {
        let provider = PaymentProvider::simulation("TEST0001", "synthetic-secret");
        for (status, expected) in [
            ("00", Some("SUCCESS")),
            ("20", Some("SUCCESS")),
            ("02", Some("FAILED")),
            ("08", Some("FAILED")),
            ("11", Some("FAILED")),
            ("01", None),
            ("04", None),
            ("07", None),
            ("99", None),
        ] {
            let signed = format!(
                "reply|query-status|00|Success|TEST0001|booking-1|190000|NCB|20261203120000|123456|01|{status}|Order||"
            );
            let signature = hex::encode(provider.mac(&signed).finalize().into_bytes());
            let mut response = serde_json::json!({
                "responseId": "reply",
                "command": "query-status",
                "responseCode": "00",
                "message": "Success",
                "accountId": "TEST0001",
                "providerRef": "booking-1",
                "amount": 190000,
                "bankCode": "NCB",
                "paidAt": "20261203120000",
                "transactionId": 123456,
                "transactionType": "01",
                "statusCode": status,
                "orderInfo": "Order",
                "signature": signature,
            });
            let raw = response.to_string();
            let result = provider.verify_payment_status(&raw, "booking-1", 190000);
            assert_eq!(
                result.unwrap().map(|evidence| evidence.outcome),
                expected,
                "{status}"
            );
            assert!(
                provider
                    .verify_payment_status(&raw, "booking-1", 190001)
                    .is_err()
            );
            response["statusCode"] = "03".into();
            assert!(matches!(
                provider.verify_payment_status(&response.to_string(), "booking-1", 190000),
                Err("MOCK_GATEWAY signature mismatch")
            ));
        }
    }

    #[test]
    fn refund_requires_signed_final_result_for_the_full_amount() {
        let provider = PaymentProvider::simulation("TEST0001", "synthetic-secret");
        let order_info = "Medi-Cine refund example";
        for (code, status) in [
            ("00", "00"),
            ("00", "05"),
            ("00", "06"),
            ("00", "09"),
            ("94", "01"),
        ] {
            let signed = format!(
                "reply|refund|{code}|Refund result|TEST0001|booking-1|190000|NCB|20261203120000|654321|02|{status}|{order_info}"
            );
            let signature = hex::encode(provider.mac(&signed).finalize().into_bytes());
            let mut response = serde_json::json!({
                "responseId": "reply",
                "command": "refund",
                "responseCode": code,
                "message": "Refund result",
                "accountId": "TEST0001",
                "providerRef": "booking-1",
                "amount": 190000,
                "bankCode": "NCB",
                "paidAt": "20261203120000",
                "transactionId": 654321,
                "transactionType": "02",
                "statusCode": status,
                "orderInfo": order_info,
                "signature": signature,
            });
            let raw = response.to_string();
            let verified = provider
                .verify_refund_response(raw.clone(), "booking-1", 190000, order_info)
                .unwrap();
            match (code, status, verified.outcome) {
                ("00", "00", RefundOutcome::Confirmed(reference)) => {
                    assert_eq!(reference, "654321")
                }
                ("00", "09", RefundOutcome::Rejected) => {}
                ("00", "05" | "06", RefundOutcome::Unresolved(Some(_)))
                | ("94", "01", RefundOutcome::Unresolved(None)) => {}
                _ => panic!("Unexpected result for {code}/{status}"),
            }
            assert_eq!(verified.raw, raw);
            assert!(
                provider
                    .verify_refund_response(raw, "booking-1", 190001, order_info)
                    .is_err()
            );
            response["signature"] = "synthetic-invalid-hash".into();
            assert!(
                provider
                    .verify_refund_response(response.to_string(), "booking-1", 190000, order_info)
                    .is_err()
            );
        }
    }
}
