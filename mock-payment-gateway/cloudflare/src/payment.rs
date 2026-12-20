use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Error,
    protocol::{Fields, webhook},
};

#[derive(Serialize, Deserialize)]
pub struct Payment {
    pub reference: String,
    pub account_id: String,
    pub amount: i64,
    created_at: String,
    pub expires_at: String,
    pub transaction_id: String,
    pub order_info: String,
    pub status: String,
    pub paid_at: String,
    pub refund: Option<Refund>,
    pub submitted: bool,
    pub events: Vec<Event>,
}

impl Payment {
    pub fn prepare_callback(&mut self, index: usize, secret: &str, key_id: Option<&str>) -> Value {
        let event = &self.events[index];
        if let Some(payload) = &event.payload {
            return payload.clone();
        }
        let duplicate = if event.duplicate {
            self.events
                .iter()
                .filter(|prior| prior.batch == event.batch)
                .find_map(|prior| prior.payload.clone())
        } else {
            None
        };
        let status = event.status.clone();
        let payload =
            duplicate.unwrap_or_else(|| webhook(secret, self, &status, &now_iso(), key_id));
        if !event.evidence_only {
            self.status = status;
            self.paid_at = payload["paidAt"].as_str().unwrap_or_default().to_owned();
        }
        self.events[index].payload = Some(payload.clone());
        payload
    }

    pub fn register(fields: &Fields, existing: Option<Self>) -> Result<Self, Error> {
        let amount = amount(fields).ok_or(Error::bad("Invalid payment"))?;
        let expires_at = fields.get("expiresAt");
        let account_id = fields.get("accountId");
        let created_at = fields.get("createdAt");
        if account_id != "medi-cine" || timestamp(expires_at) <= now_ms() {
            return Err(Error::bad("Invalid payment"));
        }
        if let Some(payment) = existing {
            if payment.amount != amount
                || payment.account_id != account_id
                || payment.created_at != created_at
                || payment.expires_at != expires_at
            {
                return Err(Error::status(
                    409,
                    "Reference already registered with different payment",
                ));
            }
            return Ok(payment);
        }
        Ok(Self {
            reference: fields.get("providerRef").to_owned(),
            account_id: account_id.to_owned(),
            amount,
            created_at: created_at.to_owned(),
            expires_at: expires_at.to_owned(),
            transaction_id: numeric_id(),
            order_info: fields.get("orderInfo").to_owned(),
            status: "01".into(),
            paid_at: String::new(),
            refund: None,
            submitted: false,
            events: Vec::new(),
        })
    }

    pub fn refund(&mut self, fields: &Fields) -> Result<(), Error> {
        let request_id = fields.get("requestId");
        if fields.get("command") != "refund"
            || fields.get("transactionType") != "02"
            || request_id.is_empty()
            || self.status != "00"
            || fields.get("transactionId") != self.transaction_id
            || amount(fields) != Some(self.amount)
        {
            return Err(Error::status(
                409,
                "Refund does not match collected payment",
            ));
        }
        if let Some(refund) = &self.refund {
            if refund.request_id != request_id {
                return Err(Error::status(409, "Already refunded"));
            }
            return Ok(());
        }
        let mut transaction_id = numeric_id();
        if transaction_id == self.transaction_id {
            transaction_id.push('1');
        }
        self.refund = Some(Refund {
            request_id: request_id.to_owned(),
            transaction_id,
            paid_at: now_iso(),
            order_info: fields.get("orderInfo").to_owned(),
        });
        Ok(())
    }

    pub fn checkout_status(&self) -> Value {
        let authoritative = self
            .events
            .iter()
            .find(|event| event.payload.is_some() && !event.evidence_only);
        json!({
            "statusCode": self.status,
            "expiresAt": self.expires_at,
            "serverTime": now_iso(),
            "submitted": self.submitted,
            "acknowledged": authoritative.is_some_and(|event| event.delivered),
        })
    }

    pub fn confirm(&mut self, scenario: &str, delay: Option<&str>) -> Result<Value, Error> {
        if self.submitted || self.status != "01" || !self.events.is_empty() {
            return Ok(json!({ "accepted": true, "reused": true }));
        }
        let now = now_ms();
        let expiry = timestamp(&self.expires_at);
        if expiry <= now {
            return Err(Error::status(410, "CHECKOUT_EXPIRED"));
        }
        let due = if scenario == "late" {
            expiry + 5_000
        } else {
            now + delay_seconds(delay)? * 1_000
        };
        let result = self.schedule(scenario, now, due)?;
        self.submitted = true;
        Ok(result)
    }

    pub fn simulate(&mut self, scenario: &str, delay: Option<&str>) -> Result<Value, Error> {
        let now = now_ms();
        self.schedule(scenario, now, now + delay_seconds(delay)? * 1_000)
    }

    fn schedule(&mut self, scenario: &str, now: i64, due: i64) -> Result<Value, Error> {
        let plan: &[(i64, &str, bool)] = match scenario {
            "success" => &[(now, "00", false)],
            "fail" => &[(now, "02", false)],
            "duplicate" => &[(now, "00", false), (now, "00", false)],
            "late" | "delay" => &[(due, "00", false)],
            "timeout" => &[],
            "conflict" => &[(now, "00", false), (now + 1_000, "02", true)],
            _ => return Err(Error::bad("Unknown scenario")),
        };
        let batch = Uuid::new_v4();
        for &(due, status, evidence_only) in plan {
            self.events.push(Event {
                delay: (due - now + 999) / 1_000,
                status: status.to_owned(),
                batch,
                duplicate: scenario == "duplicate",
                evidence_only,
                due,
                ..Event::default()
            });
        }
        Ok(json!({ "queued": plan.len(), "scenario": scenario }))
    }

    pub fn next_due(&self) -> Option<i64> {
        self.events
            .iter()
            .filter(|event| !event.delivered)
            .map(|event| event.due)
            .min()
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Refund {
    pub request_id: String,
    pub transaction_id: String,
    pub paid_at: String,
    pub order_info: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub delay: i64,
    pub status: String,
    pub batch: Uuid,
    pub duplicate: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub evidence_only: bool,
    pub due: i64,
    pub delivered: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    #[serde(flatten)]
    pub delivery: Delivery,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    #[serde(default, skip_serializing_if = "is_zero")]
    pub attempts: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_attempt_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_http_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_response_preview: Option<String>,
}

fn is_zero(value: &u64) -> bool {
    *value == 0
}

fn delay_seconds(delay: Option<&str>) -> Result<i64, Error> {
    delay
        .filter(|value| !value.is_empty())
        .unwrap_or("0")
        .parse::<i64>()
        .ok()
        .filter(|value| (0..=86_400).contains(value))
        .ok_or(Error::bad("Invalid delay"))
}

fn amount(fields: &Fields) -> Option<i64> {
    fields
        .get("amount")
        .parse()
        .ok()
        .filter(|value| (1..=9_000_000_000_000).contains(value))
}

fn timestamp(value: &str) -> i64 {
    DateTime::parse_from_rfc3339(value).map_or(i64::MIN, |date| date.timestamp_millis())
}

fn numeric_id() -> String {
    let bytes = Uuid::new_v4().into_bytes();
    (u64::from(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])) + 1).to_string()
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
