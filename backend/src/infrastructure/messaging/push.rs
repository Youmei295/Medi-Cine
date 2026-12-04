use std::time::Duration;

use crate::{
    domain::push::{PushConfig, PushPayload, validate_push_endpoint},
    http::auth::BoxFuture,
};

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
}

impl HttpPushProvider {
    pub fn new(config: PushConfig) -> Result<Self, String> {
        if !config.is_configured() {
            return Err("Push configuration is incomplete".to_owned());
        }

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Failed to initialize push HTTP client".to_owned())?;

        Ok(Self { client, config })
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
        _p256dh: &'a str,
        _auth: &'a str,
        payload: &'a PushPayload,
    ) -> BoxFuture<'a, PushDeliveryOutcome> {
        Box::pin(async move {
            if let Err(reason) = validate_push_endpoint(endpoint, &self.config.allowed_hosts) {
                return PushDeliveryOutcome::PermanentFailure {
                    status_code: 400,
                    reason: truncate_error(&reason),
                };
            }

            let response = match self
                .client
                .post(endpoint)
                .header("TTL", "300")
                .json(payload)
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

fn truncate_error(raw: &str) -> String {
    raw.chars().take(280).collect()
}

#[cfg(test)]
mod tests {
    use crate::domain::notifications::{NotificationType, RelatedResourceType};

    use super::*;

    #[tokio::test]
    async fn http_push_provider_blocks_disallowed_egress_without_fetching() {
        let provider =
            HttpPushProvider::new(PushConfig::for_testing(vec!["fcm.googleapis.com".into()]))
                .expect("configured provider");

        let payload = PushPayload {
            notification_id: "ntf_test_01".to_owned(),
            notification_type: NotificationType::ETicket,
            title: "Ticket ready".to_owned(),
            summary: "Your ticket is ready.".to_owned(),
            related_type: RelatedResourceType::Ticket,
            related_id: "tkt_test_01".to_owned(),
        };

        let outcome = provider
            .send("https://127.0.0.1/steal", "p256dh", "auth", &payload)
            .await;

        assert!(matches!(
            outcome,
            PushDeliveryOutcome::PermanentFailure {
                status_code: 400,
                ..
            }
        ));
    }
}
