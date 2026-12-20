//! Contract guards and durable command retries shared by UC06-09.
use crate::http::v1_error::ApiError;
use axum::{
    Json,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Postgres, Row, Transaction};
use std::sync::OnceLock;

pub type Result<T> = std::result::Result<T, ApiError>;
pub struct Input(pub Value);
impl<S: Send + Sync> axum::extract::FromRequest<S> for Input {
    type Rejection = ApiError;
    async fn from_request(req: axum::extract::Request, state: &S) -> Result<Self> {
        match Json::<Value>::from_request(req, state).await {
            Ok(Json(value)) => Ok(Self(value)),
            Err(e) if e.status() == StatusCode::PAYLOAD_TOO_LARGE => Err(ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "PAYLOAD_TOO_LARGE",
                "Request body exceeds the maximum allowed size",
            )),
            Err(_) => Err(ApiError::bad_request(
                "MALFORMED_REQUEST",
                "Expected a valid JSON body",
            )),
        }
    }
}
pub fn invalid(field: &str) -> ApiError {
    ApiError::validation_error("Input does not match the API contract", vec![])
        .with_detail(field, "Invalid or missing value")
}
pub fn conflict(code: &str) -> ApiError {
    ApiError::conflict(code, "Operation conflicts with current state")
}
pub fn id(value: &str) -> Result<uuid::Uuid> {
    uuid::Uuid::parse_str(value).map_err(|_| ApiError::not_found("Resource not found"))
}
pub fn normalized(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}
pub fn validate(name: &str, value: &Value) -> Result<()> {
    static SCHEMAS: OnceLock<Value> = OnceLock::new();
    let schemas = SCHEMAS.get_or_init(|| {
        serde_json::from_str(include_str!("request_schemas.json")).expect("exported schemas")
    });
    check(&schemas[name], value, schemas, "body")
}
fn check(s: &Value, v: &Value, all: &Value, field: &str) -> Result<()> {
    if let Some(r) = s["$ref"].as_str() {
        return check(&all[r.rsplit('/').next().unwrap()], v, all, field);
    }
    if let Some(choices) = s["anyOf"].as_array() {
        return if choices.iter().any(|c| check(c, v, all, field).is_ok()) {
            Ok(())
        } else {
            Err(invalid(field))
        };
    }
    if s.get("const").is_some_and(|c| c != v)
        || s["enum"].as_array().is_some_and(|a| !a.contains(v))
    {
        return Err(invalid(field));
    }
    match s["type"].as_str() {
        Some("object") => {
            let obj = v.as_object().ok_or_else(|| invalid(field))?;
            if s["minProperties"]
                .as_u64()
                .is_some_and(|m| obj.len() < m as usize)
            {
                return Err(invalid(field));
            }
            if let Some(req) = s["required"].as_array() {
                for key in req {
                    let k = key.as_str().unwrap();
                    if !obj.contains_key(k) {
                        return Err(invalid(k));
                    }
                }
            }
            for (k, val) in obj {
                if s["properties"].get(k).is_none() && s["additionalProperties"] == false {
                    return Err(invalid(k));
                }
                if let Some(child) = s["properties"].get(k) {
                    check(child, val, all, k)?;
                }
            }
        }
        Some("array") => {
            let a = v.as_array().ok_or_else(|| invalid(field))?;
            if s["minItems"].as_u64().is_some_and(|n| a.len() < n as usize)
                || s["maxItems"].as_u64().is_some_and(|n| a.len() > n as usize)
            {
                return Err(invalid(field));
            }
            for (i, item) in a.iter().enumerate() {
                if s["uniqueItems"] == true && a[..i].contains(item) {
                    return Err(invalid(field));
                }
                check(&s["items"], item, all, field)?;
            }
        }
        Some("string") => {
            let text = v.as_str().ok_or_else(|| invalid(field))?;
            let len = text.chars().count() as u64;
            if s["minLength"].as_u64().is_some_and(|n| len < n)
                || s["maxLength"].as_u64().is_some_and(|n| len > n)
            {
                return Err(invalid(field));
            }
            match s["format"].as_str() {
                Some("email")
                    if !email_address::EmailAddress::is_valid(text)
                        || text.contains(['<', '>']) =>
                {
                    return Err(invalid(field));
                }
                Some("date-time") if DateTime::parse_from_rfc3339(text).is_err() => {
                    return Err(invalid(field));
                }
                Some("uri")
                    if text.len() > 2048
                        || text.chars().any(char::is_control)
                        || !url::Url::parse(text).is_ok_and(|u| {
                            u.scheme() == "https"
                                && u.host().is_some()
                                && u.username().is_empty()
                                && u.password().is_none()
                        }) =>
                {
                    return Err(invalid(field));
                }
                _ => {}
            }
            if s["pattern"].as_str() == Some("^https://") && !text.starts_with("https://") {
                return Err(invalid(field));
            }
            if s["pattern"]
                .as_str()
                .is_some_and(|p| p.starts_with("^[A-Za-z0-9]"))
                && !crate::http::request_id::is_valid_opaque_id(text)
            {
                return Err(invalid(field));
            }
        }
        Some("integer") => {
            let n = v.as_i64().ok_or_else(|| invalid(field))?;
            if s["minimum"].as_i64().is_some_and(|m| n < m)
                || s["maximum"].as_i64().is_some_and(|m| n > m)
            {
                return Err(invalid(field));
            }
        }
        Some("boolean") if !v.is_boolean() => return Err(invalid(field)),
        Some("null") if !v.is_null() => return Err(invalid(field)),
        _ => {}
    }
    Ok(())
}

pub struct Reply {
    pub status: StatusCode,
    pub body: Value,
    pub replay: bool,
}
impl Reply {
    pub fn new(status: u16, body: Value) -> Self {
        Self {
            status: StatusCode::from_u16(status).unwrap(),
            body,
            replay: false,
        }
    }
}
impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        let mut r = if self.status == StatusCode::NO_CONTENT {
            self.status.into_response()
        } else {
            (self.status, Json(self.body)).into_response()
        };
        if self.replay {
            r.headers_mut()
                .insert("idempotency-replayed", "true".parse().unwrap());
        }
        r
    }
}

pub struct Command {
    pub tx: Transaction<'static, Postgres>,
    pub replay: Option<Reply>,
    scope: String,
    operation: String,
    key: String,
    fingerprint: String,
    now: DateTime<Utc>,
}
impl Command {
    pub async fn begin(
        pool: &PgPool,
        headers: &HeaderMap,
        scope: &str,
        operation: &str,
        path: &str,
        body: &Value,
        now: DateTime<Utc>,
    ) -> Result<Self> {
        let mut values = headers.get_all("idempotency-key").iter();
        let key = values
            .next()
            .and_then(|h| h.to_str().ok())
            .filter(|s| (16..=128).contains(&s.len()) && s.bytes().all(|b| (33..=126).contains(&b)))
            .ok_or_else(|| {
                ApiError::bad_request("MALFORMED_REQUEST", "A valid Idempotency-Key is required")
            })?
            .to_owned();
        if values.next().is_some() {
            return Err(ApiError::bad_request(
                "MALFORMED_REQUEST",
                "Duplicate Idempotency-Key",
            ));
        }
        let mut tx = pool.begin().await?;
        let lock = hex::encode(Sha256::digest(format!("{scope}\0{operation}\0{key}")));
        let acquired: bool = sqlx::query_scalar(
            "SELECT pg_try_advisory_xact_lock(('x'||left($1,16))::bit(64)::bigint)",
        )
        .bind(lock)
        .fetch_one(&mut *tx)
        .await?;
        if !acquired {
            return Err(conflict("IDEMPOTENCY_IN_PROGRESS").with_retry_after(1));
        }
        let secret: Vec<u8> =
            sqlx::query_scalar("SELECT secret FROM idempotency_secret WHERE singleton")
                .fetch_one(&mut *tx)
                .await?;
        // HMAC-SHA256: fingerprints cannot be used for offline password guessing without the private key.
        let mut inner = vec![0x36; 64];
        let mut outer = vec![0x5c; 64];
        for (i, b) in secret.iter().enumerate() {
            inner[i] ^= b;
            outer[i] ^= b;
        }
        inner.extend_from_slice(format!("{operation}\0{path}\0{body}").as_bytes());
        outer.extend_from_slice(&Sha256::digest(inner));
        let fingerprint = hex::encode(Sha256::digest(outer));
        sqlx::query("DELETE FROM idempotency_keys WHERE scope=$1 AND operation_id=$2 AND idempotency_key=$3 AND expires_at<=$4").bind(scope).bind(operation).bind(&key).bind(now).execute(&mut *tx).await?;
        let row=sqlx::query("SELECT request_hash,response_status,response_body FROM idempotency_keys WHERE scope=$1 AND operation_id=$2 AND idempotency_key=$3").bind(scope).bind(operation).bind(&key).fetch_optional(&mut *tx).await?;
        let replay = if let Some(row) = row {
            if row.get::<String, _>("request_hash") != fingerprint {
                return Err(conflict("IDEMPOTENCY_KEY_REUSED"));
            }
            Some(Reply {
                status: StatusCode::from_u16(row.get::<i32, _>("response_status") as u16).unwrap(),
                body: row.get("response_body"),
                replay: true,
            })
        } else {
            None
        };
        sqlx::query("SAVEPOINT command_work")
            .execute(&mut *tx)
            .await?;
        Ok(Self {
            tx,
            replay,
            scope: scope.into(),
            operation: operation.into(),
            key,
            fingerprint,
            now,
        })
    }
    pub async fn finish(mut self, result: Result<Reply>) -> Result<Reply> {
        let (status, body) = match &result {
            Ok(r) => (r.status.as_u16(), r.body.clone()),
            Err(e) if e.status.is_client_error() => {
                sqlx::query("ROLLBACK TO SAVEPOINT command_work")
                    .execute(&mut *self.tx)
                    .await?;
                (
                    e.status.as_u16(),
                    json!({"code":e.code,"message":e.message,"details":e.details,"context":e.context}),
                )
            }
            Err(_) => return result,
        };
        sqlx::query("INSERT INTO idempotency_keys(scope,operation_id,idempotency_key,request_hash,status,response_status,response_body,created_at,expires_at) VALUES($1,$2,$3,$4,'COMPLETED',$5,$6,$7,$7+interval '24 hours')")
            .bind(self.scope).bind(self.operation).bind(self.key).bind(self.fingerprint).bind(status as i32).bind(body).bind(self.now).execute(&mut *self.tx).await?;
        self.tx.commit().await?;
        result
    }
    pub fn take_replay(&mut self) -> Result<Option<Reply>> {
        if let Some(r) = self.replay.take() {
            if r.status.is_client_error() {
                let mut e = ApiError::new(
                    r.status,
                    r.body["code"].as_str().unwrap_or("VALIDATION_ERROR"),
                    r.body["message"].as_str().unwrap_or("Request rejected"),
                );
                e.details = serde_json::from_value(r.body["details"].clone()).unwrap_or_default();
                e.context = serde_json::from_value(r.body["context"].clone()).ok();
                return Err(e);
            }
            return Ok(Some(r));
        }
        Ok(None)
    }
}
pub async fn audit(
    db: &mut PgConnection,
    actor: i64,
    entity: &str,
    entity_id: i64,
    operation: &str,
    value: &Value,
) -> Result<()> {
    sqlx::query("INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,new_value) VALUES($1,$2,$3,$4,$5)")
        .bind(actor).bind(entity).bind(entity_id).bind(operation).bind(json!({"value":value,"requestId":crate::http::request_id::current_request_id()})).execute(db).await?;
    Ok(())
}
