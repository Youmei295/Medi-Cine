use std::{collections::BTreeMap, env, net::IpAddr};

use chrono::{DateTime, FixedOffset, Utc};
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256, Sha512};
use url::Url;
use uuid::Uuid;

const TRANSACTION_RESPONSE_FIELDS: [&str; 13] = [
    "vnp_ResponseId",
    "vnp_Command",
    "vnp_ResponseCode",
    "vnp_Message",
    "vnp_TmnCode",
    "vnp_TxnRef",
    "vnp_Amount",
    "vnp_BankCode",
    "vnp_PayDate",
    "vnp_TransactionNo",
    "vnp_TransactionType",
    "vnp_TransactionStatus",
    "vnp_OrderInfo",
];

#[derive(Clone)]
pub struct PaymentProvider {
    merchant: String,
    secret: String,
    sandbox: Option<(Url, Url, Url)>,
}

impl PaymentProvider {
    pub fn from_env() -> Option<Self> {
        if env::var("VNPAY_SANDBOX_VERIFIED").as_deref() != Ok("true") {
            return None;
        }
        let merchant = env::var("VNP_TMN_CODE").ok()?;
        let secret = env::var("VNP_HASH_SECRET").ok()?;
        let checkout = Url::parse(&env::var("VNP_URL").ok()?).ok()?;
        let return_url = Url::parse(&env::var("VNP_RETURN_URL").ok()?).ok()?;
        let query = Url::parse(&env::var("VNP_QUERYDR_URL").unwrap_or_else(|_| {
            "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction".to_owned()
        }))
        .ok()?;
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
        let valid_query =
            query.as_str() == "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction";
        if !sandbox_checkout
            || !valid_return
            || !valid_query
            || merchant.is_empty()
            || secret.is_empty()
        {
            return None;
        }
        Some(Self {
            merchant,
            secret,
            sandbox: Some((checkout, return_url, query)),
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

    #[cfg(test)]
    pub(crate) fn local_vnpay_fixture(merchant: &str, secret: &str, endpoint: Url) -> Self {
        Self {
            merchant: merchant.to_owned(),
            secret: secret.to_owned(),
            sandbox: Some((endpoint.clone(), endpoint.clone(), endpoint)),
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
        let Some((checkout, return_url, _)) = &self.sandbox else {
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
            raw_query: query.to_owned(),
            fields,
        })
    }

    pub(crate) async fn query_dr(
        &self,
        reference: &str,
        amount_vnd: i64,
        transaction_date: DateTime<Utc>,
        request_time: DateTime<Utc>,
    ) -> Result<Option<ProviderResult>, &'static str> {
        let raw = self
            .query_transaction(reference, transaction_date, request_time)
            .await?;
        self.verify_query_dr(&raw, reference, amount_vnd)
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
            "querydr".to_owned(),
            self.merchant.clone(),
            reference.to_owned(),
            provider_time(transaction_date),
            provider_time(request_time),
            provider_ip()?,
            format!("Medi-Cine payment query {reference}"),
        ];
        let request_names = [
            "vnp_RequestId",
            "vnp_Version",
            "vnp_Command",
            "vnp_TmnCode",
            "vnp_TxnRef",
            "vnp_TransactionDate",
            "vnp_CreateDate",
            "vnp_IpAddr",
            "vnp_OrderInfo",
        ];
        self.post_transaction(request_names, ordered).await
    }

    async fn post_transaction<const N: usize>(
        &self,
        request_names: [&str; N],
        ordered: [String; N],
    ) -> Result<String, &'static str> {
        let Some((_, _, endpoint)) = &self.sandbox else {
            return Err("VNPAY transactions are disabled for simulation providers");
        };
        let request_hmac = self.mac(&ordered.join("|"));
        let signature = hex::encode(request_hmac.finalize().into_bytes());
        let mut body = serde_json::Map::new();
        for (name, value) in request_names.into_iter().zip(ordered) {
            body.insert(name.to_owned(), value.into());
        }
        body.insert("vnp_SecureHash".to_owned(), signature.into());
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .map_err(|_| "VNPAY transaction client unavailable")?;
        let mut response = client
            .post(endpoint.clone())
            .header("Accept", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|_| "VNPAY transaction endpoint unavailable")?;
        if !response.status().is_success() {
            return Err("VNPAY transaction endpoint rejected the request");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "VNPAY transaction response unavailable")?
        {
            if chunk.len() > 8192 - bytes.len() {
                return Err("VNPAY transaction response exceeds the size limit");
            }
            bytes.extend_from_slice(&chunk);
        }
        String::from_utf8(bytes).map_err(|_| "VNPAY transaction response is not UTF-8")
    }

    fn verify_transaction_response<'a>(
        &self,
        raw: &str,
        response_names: impl IntoIterator<Item = &'a str>,
    ) -> Result<BTreeMap<String, String>, &'static str> {
        let value: serde_json::Value =
            serde_json::from_str(raw).map_err(|_| "VNPAY returned invalid JSON")?;
        let object = value.as_object().ok_or("VNPAY returned invalid JSON")?;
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
            .get("vnp_SecureHash")
            .and_then(serde_json::Value::as_str)
            .and_then(|value| hex::decode(value).ok())
            .ok_or("VNPAY signature is missing or invalid")?;
        let response_hmac = self.mac(&signed_values.join("|"));
        response_hmac
            .verify_slice(&supplied)
            .map_err(|_| "VNPAY signature mismatch")?;
        Ok(fields.into_iter().collect())
    }

    fn verify_query_dr(
        &self,
        raw: &str,
        reference: &str,
        amount_vnd: i64,
    ) -> Result<Option<ProviderResult>, &'static str> {
        let fields = self.verify_transaction_response(
            raw,
            TRANSACTION_RESPONSE_FIELDS
                .into_iter()
                .chain(["vnp_PromotionCode", "vnp_PromotionAmount"]),
        )?;
        if fields.get("vnp_Command").map(String::as_str) != Some("querydr")
            || fields.get("vnp_ResponseCode").map(String::as_str) != Some("00")
            || fields.get("vnp_TmnCode") != Some(&self.merchant)
            || fields.get("vnp_TxnRef").map(String::as_str) != Some(reference)
            || fields.get("vnp_TransactionType").map(String::as_str) != Some("01")
        {
            return Err("QueryDr response does not match the payment");
        }
        let amount_hundredths = fields
            .get("vnp_Amount")
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or("QueryDr amount is invalid")?;
        if amount_vnd.checked_mul(100) != Some(amount_hundredths) {
            return Err("QueryDr amount mismatch");
        }
        let transaction_status = fields
            .get("vnp_TransactionStatus")
            .filter(|status| status.len() == 2 && status.bytes().all(|byte| byte.is_ascii_digit()))
            .map(String::as_str)
            .ok_or("QueryDr transaction status is invalid")?;
        let outcome = match transaction_status {
            "00" | "20" => "SUCCESS",
            "02" | "08" | "11" => "FAILED",
            _ => return Ok(None),
        };
        let transaction = fields
            .get("vnp_TransactionNo")
            .filter(|value| {
                (1..=15).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit())
            })
            .cloned()
            .ok_or("QueryDr transaction number is invalid")?;
        let fingerprint = hex::encode(Sha256::digest(raw.as_bytes()));
        Ok(Some(ProviderResult {
            reference: reference.to_owned(),
            amount_hundredths,
            transaction,
            outcome,
            fingerprint,
            raw_query: raw.to_owned(),
            fields,
        }))
    }

    pub(crate) async fn submit_full_refund(
        &self,
        request: RefundRequest<'_>,
        now: DateTime<Utc>,
    ) -> Result<RefundResponse, &'static str> {
        let order_info = format!("Medi-Cine refund {}", request.id.simple());
        let amount = request
            .amount
            .checked_mul(100)
            .ok_or("Invalid refund amount")?;
        let request_names = [
            "vnp_RequestId",
            "vnp_Version",
            "vnp_Command",
            "vnp_TmnCode",
            "vnp_TransactionType",
            "vnp_TxnRef",
            "vnp_Amount",
            "vnp_TransactionNo",
            "vnp_TransactionDate",
            "vnp_CreateBy",
            "vnp_CreateDate",
            "vnp_IpAddr",
            "vnp_OrderInfo",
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
            return Err("VNPAY refund response returned the original payment transaction number");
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
        if !matches!(fields["vnp_Command"].as_str(), "" | "refund")
            || !self.matches_full_refund(&fields, reference, amount)
            || (!fields["vnp_OrderInfo"].is_empty() && fields["vnp_OrderInfo"] != order_info)
        {
            return Err("VNPAY refund response does not match the approved refund");
        }
        Self::refund_outcome(raw, &fields)
    }

    pub(crate) async fn reconcile_refund(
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
                .chain(["vnp_PromotionCode", "vnp_PromotionAmount"]),
        )?;
        let amount = request
            .amount
            .checked_mul(100)
            .ok_or("Invalid refund amount")?;
        let order_info = format!("Medi-Cine refund {}", request.id.simple());
        let refund_transaction = &fields["vnp_TransactionNo"];
        if !matches!(fields["vnp_Command"].as_str(), "" | "querydr")
            || fields["vnp_ResponseCode"] != "00"
            || !self.matches_full_refund(&fields, request.payment_reference, amount)
            || refund_transaction == request.payment_transaction
            || match known_transaction {
                Some(known) => refund_transaction != known,
                None => fields["vnp_OrderInfo"] != order_info,
            }
        {
            return Err("QueryDr did not identify the approved refund");
        }
        Self::refund_outcome(raw, &fields)
    }

    fn matches_full_refund(
        &self,
        fields: &BTreeMap<String, String>,
        reference: &str,
        amount: i64,
    ) -> bool {
        fields["vnp_TmnCode"] == self.merchant
            && fields["vnp_TxnRef"] == reference
            && fields["vnp_Amount"].parse::<i64>().ok() == Some(amount)
            && fields["vnp_TransactionType"] == "02"
    }

    fn refund_outcome(
        raw: String,
        fields: &BTreeMap<String, String>,
    ) -> Result<RefundResponse, &'static str> {
        let response_code = fields["vnp_ResponseCode"].as_str();
        let status = fields["vnp_TransactionStatus"].as_str();
        let transaction = &fields["vnp_TransactionNo"];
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

pub(crate) struct RefundRequest<'a> {
    pub id: Uuid,
    pub payment_reference: &'a str,
    pub payment_transaction: &'a str,
    pub payment_created_at: DateTime<Utc>,
    pub amount: i64,
    pub approved_by: i64,
}

pub(crate) enum RefundOutcome {
    Confirmed(String),
    Rejected,
    Unresolved(Option<String>),
}

pub(crate) struct RefundResponse {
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
    env::var("VNP_QUERY_IP_ADDR")
        .unwrap_or_else(|_| "127.0.0.1".to_owned())
        .parse::<IpAddr>()
        .map(|ip| ip.to_string())
        .map_err(|_| "VNPAY transaction client IP address is invalid")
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
    pub raw_query: String,
    pub fields: BTreeMap<String, String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn querydr_only_finalizes_verified_terminal_payment_statuses() {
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
                "reply|querydr|00|Success|TEST0001|booking-1|19000000|NCB|20261203120000|123456|01|{status}|Order||"
            );
            let signature = hex::encode(provider.mac(&signed).finalize().into_bytes());
            let mut response = serde_json::json!({
                "vnp_ResponseId": "reply",
                "vnp_Command": "querydr",
                "vnp_ResponseCode": "00",
                "vnp_Message": "Success",
                "vnp_TmnCode": "TEST0001",
                "vnp_TxnRef": "booking-1",
                "vnp_Amount": 19000000,
                "vnp_BankCode": "NCB",
                "vnp_PayDate": "20261203120000",
                "vnp_TransactionNo": 123456,
                "vnp_TransactionType": "01",
                "vnp_TransactionStatus": status,
                "vnp_OrderInfo": "Order",
                "vnp_SecureHash": signature,
            });
            let raw = response.to_string();
            let result = provider.verify_query_dr(&raw, "booking-1", 190000);
            assert_eq!(
                result.unwrap().map(|evidence| evidence.outcome),
                expected,
                "{status}"
            );
            assert!(provider.verify_query_dr(&raw, "booking-1", 190001).is_err());
            response["vnp_TransactionStatus"] = "03".into();
            assert!(matches!(
                provider.verify_query_dr(&response.to_string(), "booking-1", 190000),
                Err("VNPAY signature mismatch")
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
                "reply|refund|{code}|Refund result|TEST0001|booking-1|19000000|NCB|20261203120000|654321|02|{status}|{order_info}"
            );
            let signature = hex::encode(provider.mac(&signed).finalize().into_bytes());
            let mut response = serde_json::json!({
                "vnp_ResponseId": "reply",
                "vnp_Command": "refund",
                "vnp_ResponseCode": code,
                "vnp_Message": "Refund result",
                "vnp_TmnCode": "TEST0001",
                "vnp_TxnRef": "booking-1",
                "vnp_Amount": 19000000,
                "vnp_BankCode": "NCB",
                "vnp_PayDate": "20261203120000",
                "vnp_TransactionNo": 654321,
                "vnp_TransactionType": "02",
                "vnp_TransactionStatus": status,
                "vnp_OrderInfo": order_info,
                "vnp_SecureHash": signature,
            });
            let raw = response.to_string();
            let verified = provider
                .verify_refund_response(raw.clone(), "booking-1", 19000000, order_info)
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
                    .verify_refund_response(raw, "booking-1", 19000001, order_info)
                    .is_err()
            );
            response["vnp_SecureHash"] = "synthetic-invalid-hash".into();
            assert!(
                provider
                    .verify_refund_response(response.to_string(), "booking-1", 19000000, order_info)
                    .is_err()
            );
        }
    }
}
