use futures_util::StreamExt;
use serde_json::Value;
use worker::{AbortSignal, Env, Fetch, State};

use crate::{
    json_request,
    payment::{Delivery, Payment, now_iso, now_ms},
    secret, setting, store,
};

pub async fn drain(state: &State, env: &Env) -> worker::Result<()> {
    let Ok(secret) = secret(env) else {
        return Ok(());
    };
    let webhook_url = setting(env, "BACKEND_WEBHOOK_URL");
    let key_id = setting(env, "MOCK_GATEWAY_WEBHOOK_KEY_ID");
    // Bound each alarm's work. The alarm for any remaining events is already armed.
    for _ in 0..8 {
        let storage = state.storage();
        let secret = secret.clone();
        let key_id = key_id.clone();
        let attempt = state
            .block_concurrency_while(async move {
                Ok(async move {
                    let Some(mut payment) = storage.get::<Payment>("payment").await? else {
                        return Ok(None);
                    };
                    let now = now_ms();
                    let Some(index) = payment
                        .events
                        .iter()
                        .position(|event| !event.delivered && event.due <= now)
                    else {
                        // An idle alarm can remain after the last delivery completes.
                        if let Some(due) = payment.next_due() {
                            storage.set_alarm((due - now).max(1)).await?;
                        }
                        return Ok(None);
                    };
                    let payload = payment.prepare_callback(index, &secret, key_id.as_deref());
                    let retry_at = now + 30_000;
                    payment.events[index].due = retry_at;
                    store(&storage, &payment).await?;
                    Ok::<_, worker::Error>(Some((index, payload, retry_at)))
                }
                .await)
            })
            .await??;
        let Some((index, payload, retry_at)) = attempt else {
            break;
        };
        let Some(url) = &webhook_url else { continue };

        let (delivered, mut delivery) = send(url, &payload).await;
        let storage = state.storage();
        state
            .block_concurrency_while(async move {
                Ok(async move {
                    if let Some(mut payment) = storage.get::<Payment>("payment").await? {
                        let event = &mut payment.events[index];
                        delivery.attempts = event.delivery.attempts + 1;
                        event.delivery = delivery;
                        event.delivered = delivered;
                        if !delivered && event.due == retry_at {
                            event.due = now_ms() + 30_000;
                        }
                        store(&storage, &payment).await?;
                    }
                    Ok::<_, worker::Error>(())
                }
                .await)
            })
            .await??;
    }
    Ok(())
}

async fn send(url: &str, payload: &Value) -> (bool, Delivery) {
    let mut delivery = Delivery {
        last_ack: Some("unreachable".into()),
        last_attempt_at: Some(now_iso()),
        ..Delivery::default()
    };
    let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(10_000));
    let response = async {
        let request = json_request(url, payload)?;
        let mut response = Fetch::Request(request).send_with_signal(&signal).await?;
        delivery.last_http_status = Some(response.status_code());
        let mut body = Vec::new();
        let mut chunks = response.stream()?;
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk?;
            let remaining = 8192 - body.len();
            body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            if body.len() == 8192 {
                break;
            }
        }
        Ok::<_, worker::Error>(body)
    }
    .await;
    let Ok(body) = response else {
        delivery.last_error = Some(
            if signal.aborted() {
                "TIMEOUT"
            } else {
                "FETCH_ERROR"
            }
            .into(),
        );
        return (false, delivery);
    };
    let ack = match serde_json::from_slice::<Value>(&body) {
        Ok(value) => value["RspCode"].as_str().map(str::to_owned),
        Err(_) => {
            delivery.last_error = Some("NON_JSON_RESPONSE".into());
            delivery.last_response_preview = Some(
                String::from_utf8_lossy(&body)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(240)
                    .collect(),
            );
            None
        }
    };
    let successful_http = delivery
        .last_http_status
        .is_some_and(|code| (200..300).contains(&code));
    let delivered = successful_http && matches!(ack.as_deref(), Some("00" | "02"));
    if !delivered && delivery.last_error.is_none() {
        delivery.last_error = Some(
            if !successful_http {
                "HTTP_ERROR"
            } else if ack.is_some() {
                "BACKEND_REJECTED"
            } else {
                "INVALID_ACK"
            }
            .into(),
        );
    }
    if ack.is_some() {
        delivery.last_ack = ack;
    }
    (delivered, delivery)
}
