mod authorize;
mod callbacks;
mod checkout;
mod payment;
mod protocol;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;

use futures_util::StreamExt;
use http::StatusCode;
use payment::{Payment, now_ms};
use protocol::{Fields, signed_response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use worker::*;

#[derive(Debug)]
struct Error(StatusCode, &'static str);

impl Error {
    fn status(code: u16, message: &'static str) -> Self {
        Self(StatusCode::from_u16(code).unwrap(), message)
    }

    fn bad(message: &'static str) -> Self {
        Self(StatusCode::BAD_REQUEST, message)
    }

    fn response(self) -> worker::Result<Response> {
        Ok(json_response(json!({"error": self.1}))?.with_status(self.0.as_u16()))
    }
}

#[derive(Serialize, Deserialize)]
struct Command {
    fields: BTreeMap<String, String>,
    scenario: Option<String>,
    delay: Option<String>,
    origin: String,
}

#[event(fetch)]
async fn main(req: Request, env: Env, _ctx: Context) -> worker::Result<Response> {
    match route(req, env).await {
        Ok(response) => Ok(response),
        Err(err) => {
            console_error!("Gateway request failed: {err}");
            Error::status(503, "Gateway unavailable").response()
        }
    }
}

async fn route(mut req: Request, env: Env) -> worker::Result<Response> {
    let path = req.path();
    if req.method() == Method::Get && path == "/health" {
        return match secret(&env) {
            Ok(_) => json_response(json!({"status": "ok", "runtime": "cloudflare-workers-rust"})),
            Err(err) => err.response(),
        };
    }
    let url = req.url()?;
    if req.method() == Method::Get && path.starts_with("/checkout-assets/assets/") {
        let mut asset = url;
        asset.set_path(path.trim_start_matches("/checkout-assets"));
        return env
            .service("CHECKOUT_ASSETS")?
            .fetch_request(Request::new(asset.as_str(), Method::Get)?)
            .await;
    }
    let secret = match secret(&env) {
        Ok(secret) => secret,
        Err(err) => return err.response(),
    };
    let mut body = Vec::new();
    if req.method() == Method::Post {
        let mut chunks = req.stream()?;
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk?;
            if body.len() + chunk.len() > 8192 {
                return Error::status(413, "Payload too large").response();
            }
            body.extend_from_slice(&chunk);
        }
    }
    let auth = match authorize::request(
        &secret,
        req.method().as_ref(),
        &path,
        url.query().unwrap_or_default(),
        &body,
    ) {
        Ok(auth) => auth,
        Err(err) => return err.response(),
    };
    let stub = env
        .durable_object("PAYMENTS")?
        .get_by_name(auth.fields.get("providerRef"))?;
    let payload = Command {
        fields: auth.fields.0,
        scenario: auth.scenario,
        delay: auth.delay,
        origin: url.origin().ascii_serialization(),
    };
    let internal = json_request(&format!("https://gateway.internal{path}"), &payload)?;
    let mut response = stub.fetch_with_request(internal).await?;
    if matches!(path.as_str(), "/checkout" | "/checkout/mobile") && response.status_code() == 200 {
        let data: Value = response.json().await?;
        let mut template = env
            .service("CHECKOUT_ASSETS")?
            .fetch_request(Request::new(
                &format!("{}/index.html", url.origin().ascii_serialization()),
                Method::Get,
            )?)
            .await?;
        if template.status_code() != 200 {
            return Error::status(503, "Checkout build unavailable").response();
        }
        let template = template.text().await?;
        if !template.contains("__GATEWAY_DATA__") {
            return Error::status(503, "Checkout build unavailable").response();
        }
        let mut html = Response::from_html(checkout::render(&template, &data))?;
        html.headers_mut().set("cache-control", "no-store")?;
        html.headers_mut().set("referrer-policy", "no-referrer")?;
        html.headers_mut()
            .set("x-content-type-options", "nosniff")?;
        return Ok(html);
    }
    Ok(response)
}

#[durable_object]
pub struct GatewayPayment {
    state: State,
    env: Env,
}

impl DurableObject for GatewayPayment {
    fn new(state: State, env: Env) -> Self {
        Self { state, env }
    }

    async fn fetch(&self, mut req: Request) -> worker::Result<Response> {
        let path = req.path();
        let command: Command = req.json().await?;
        let secret = match secret(&self.env) {
            Ok(secret) => secret,
            Err(err) => return err.response(),
        };
        let returns: Vec<_> = setting(&self.env, "CHECKOUT_RETURN_ORIGINS")
            .unwrap_or_default()
            .split(',')
            .filter_map(|part| Url::parse(part.trim()).ok())
            .filter(valid_origin)
            .map(|url| url.origin().ascii_serialization())
            .collect();
        let origin = setting(&self.env, "CHECKOUT_PUBLIC_ORIGIN").unwrap_or(command.origin.clone());
        let storage = self.state.storage();
        self.state
            .block_concurrency_while(async move {
                Ok(handle_payment(storage, &path, command, &secret, &origin, &returns).await)
            })
            .await?
    }

    async fn alarm(&self) -> worker::Result<Response> {
        callbacks::drain(&self.state, &self.env).await?;
        Response::empty()
    }
}

async fn handle_payment(
    storage: Storage,
    path: &str,
    command: Command,
    secret: &str,
    origin: &str,
    returns: &[String],
) -> worker::Result<Response> {
    let existing = storage.get::<Payment>("payment").await?;
    let fields = Fields(command.fields);
    if path == "/payments" {
        let payment = match Payment::register(&fields, existing) {
            Ok(payment) => payment,
            Err(err) => return err.response(),
        };
        storage.put("payment", &payment).await?;
        return json_response(json!({"providerRef": payment.reference}));
    }
    let Some(mut payment) = existing.filter(|p| {
        p.account_id == fields.get("accountId") && p.reference == fields.get("providerRef")
    }) else {
        return Error::status(404, "Unknown payment").response();
    };
    if path.starts_with("/checkout/") && payment.expires_at != fields.get("expiresAt") {
        return Error::status(401, "Invalid checkout session").response();
    }
    let change = match path {
        "/checkout" | "/checkout/mobile" => {
            let Some(origin) = Url::parse(origin).ok().filter(valid_origin) else {
                return Error::status(503, "Invalid checkout origin").response();
            };
            return match checkout::data(
                secret,
                &payment,
                path == "/checkout/mobile",
                &origin,
                returns,
            ) {
                Ok(value) => json_response(value),
                Err(err) => err.response(),
            };
        }
        "/checkout/status" => return json_response(payment.checkout_status()),
        "/events" => return json_response(json!(payment.events)),
        "/checkout/confirm" => payment.confirm(
            command.scenario.as_deref().unwrap_or("success"),
            command.delay.as_deref(),
        ),
        "/refunds" => payment
            .refund(&fields)
            .map(|()| signed_response(secret, &payment, "refund")),
        "/replay" => {
            for event in payment
                .events
                .iter_mut()
                .filter(|event| !event.delivered && event.payload.is_some())
            {
                event.due = now_ms();
            }
            Ok(json!({"queued": true}))
        }
        "/webhook/payment" => {
            if fields.get("action") != "scenario" {
                return Error::bad("Invalid action").response();
            }
            let scenario = command
                .scenario
                .as_deref()
                .unwrap_or_else(|| fields.get("scenario"));
            let delay = command
                .delay
                .as_deref()
                .or_else(|| fields.0.get("delaySeconds").map(String::as_str));
            payment.simulate(scenario, delay)
        }
        _ => return json_response(signed_response(secret, &payment, "query-status")),
    };
    match change {
        Ok(value) => {
            store(&storage, &payment).await?;
            json_response(value)
        }
        Err(err) => err.response(),
    }
}

async fn store(storage: &Storage, payment: &Payment) -> worker::Result<()> {
    // Arm before saving so a restart cannot leave committed evidence without a wake-up.
    if let Some(due) = payment.next_due() {
        storage.set_alarm((due - now_ms()).max(1)).await?;
    }
    storage.put("payment", payment).await
}

fn setting(env: &Env, name: &str) -> Option<String> {
    env.var(name)
        .ok()
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
}

fn secret(env: &Env) -> Result<String, Error> {
    env.secret("MOCK_GATEWAY_WEBHOOK_SECRET")
        .ok()
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| Error::status(503, "Gateway secret is not configured"))
}

fn valid_origin(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
}

fn json_response(value: Value) -> worker::Result<Response> {
    let mut response = Response::from_json(&value)?;
    response.headers_mut().set("cache-control", "no-store")?;
    Ok(response)
}

fn json_request(url: &str, payload: &impl Serialize) -> worker::Result<Request> {
    let headers = Headers::new();
    headers.set("content-type", "application/json")?;
    Request::new_with_init(
        url,
        RequestInit::new()
            .with_method(Method::Post)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual)
            .with_body(Some(serde_json::to_string(payload)?.into())),
    )
}
