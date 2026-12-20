use hmac::{Hmac, KeyInit, Mac};
use serde::{
    Deserialize, Deserializer,
    de::{self, MapAccess, Visitor},
};
use serde_json::{Value, json};
use sha2::Sha256;
use std::{collections::BTreeMap, fmt};
use uuid::Uuid;

use crate::payment::Payment;

pub const QUERY_FIELDS: &[&str] = &[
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
pub const REFUND_FIELDS: &[&str] = &[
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
pub const RESPONSE_FIELDS: &[&str] = &[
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

#[derive(Default)]
pub struct Fields(pub BTreeMap<String, String>);

impl Fields {
    pub fn get(&self, name: &str) -> &str {
        self.0.get(name).map(String::as_str).unwrap_or_default()
    }

    pub fn canonical(&self) -> String {
        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        serializer.extend_pairs(self.0.iter().filter(|(key, _)| *key != "signature"));
        serializer.finish().replace('*', "%2A").replace("%7E", "~")
    }

    pub fn ordered(&self, names: &[&str]) -> String {
        names
            .iter()
            .map(|name| self.get(name))
            .collect::<Vec<_>>()
            .join("|")
    }
}

impl<'de> Deserialize<'de> for Fields {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct UniqueFields;

        impl<'de> Visitor<'de> for UniqueFields {
            type Value = Fields;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object with unique scalar fields")
            }

            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Fields, M::Error> {
                let mut fields = BTreeMap::new();
                while let Some((key, value)) = map.next_entry::<String, Value>()? {
                    let value =
                        scalar(&value).ok_or_else(|| de::Error::custom("Invalid field value"))?;
                    if fields.insert(key, value).is_some() {
                        return Err(de::Error::custom("Duplicate field"));
                    }
                }
                Ok(Fields(fields))
            }
        }

        deserializer.deserialize_map(UniqueFields)
    }
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(_) | Value::Bool(_) => Some(value.to_string()),
        _ => None,
    }
}

fn mac(secret: &str, value: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(value.as_bytes());
    mac
}

pub fn sign(secret: &str, value: &str) -> String {
    hex::encode(mac(secret, value).finalize().into_bytes())
}

pub fn verify(secret: &str, value: &str, signature: &str) -> bool {
    let mut decoded = [0; 32];
    hex::decode_to_slice(signature, &mut decoded).is_ok()
        && mac(secret, value).verify_slice(&decoded).is_ok()
}

fn object_fields(body: &Value) -> Fields {
    serde_json::from_value(body.clone()).expect("gateway replies contain only unique scalars")
}

pub fn signed_response(secret: &str, payment: &Payment, command: &str) -> Value {
    let mut body = json!({
        "responseId": Uuid::new_v4(),
        "command": command,
        "responseCode": "00",
        "message": "Mock result",
        "accountId": payment.account_id,
        "providerRef": payment.reference,
        "amount": payment.amount,
        "bankCode": "MOCK",
        "paidAt": payment.paid_at,
        "transactionId": payment.transaction_id,
        "transactionType": "01",
        "statusCode": payment.status,
        "orderInfo": payment.order_info,
    });
    if let Some(refund) = &payment.refund {
        body["requestId"] = json!(refund.request_id);
        body["transactionType"] = json!("02");
        body["transactionId"] = json!(refund.transaction_id);
        body["paidAt"] = json!(refund.paid_at);
        body["statusCode"] = json!("00");
        body["orderInfo"] = json!(refund.order_info);
    }
    let mut canonical = object_fields(&body).ordered(RESPONSE_FIELDS);
    if command == "query-status" {
        canonical.push_str("||");
    }
    body["signature"] = json!(sign(secret, &canonical));
    body
}

pub fn webhook(
    secret: &str,
    payment: &Payment,
    status: &str,
    paid_at: &str,
    key_id: Option<&str>,
) -> Value {
    let mut body = json!({
        "accountId": payment.account_id,
        "providerRef": payment.reference,
        "amount": payment.amount,
        "transactionId": payment.transaction_id,
        "responseCode": if status == "00" { "00" } else { "24" },
        "statusCode": status,
        "paidAt": paid_at,
        "eventId": Uuid::new_v4().to_string(),
        "sentAt": paid_at,
    });
    if let Some(kid) = key_id.map(str::trim).filter(|k| !k.is_empty()) {
        body["keyId"] = json!(kid);
    }
    body["signature"] = json!(sign(secret, &object_fields(&body).canonical()));
    body
}
