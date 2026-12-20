use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::Duration,
};

use chrono::{DateTime, FixedOffset, Utc};
use reqwest::{Client, StatusCode, redirect};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

const MAX_CONCURRENT_AI_REQUESTS: usize = 8;

use crate::{
    domain::assistant::{AssistantConfig, CatalogueSnapshot, MAX_RECOMMENDATIONS, ProviderAnswer},
    http::auth::BoxFuture,
};

#[derive(Debug, Clone)]
pub struct AiRecommendationRequest {
    pub sanitized_query: String,
    pub catalogue: CatalogueSnapshot,
    pub now: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiProviderError {
    Timeout,
    QuotaOrRateLimited,
    UpstreamStatus(u16),
    Transport,
    InvalidResponse,
    Unconfigured,
}

/// External AI provider boundary (UC17, NFR-10).
/// Read-only discovery only: never exposes mutating tools or operational credentials.
pub trait AiProvider: Send + Sync {
    fn recommend<'a>(
        &'a self,
        request: &'a AiRecommendationRequest,
    ) -> BoxFuture<'a, Result<ProviderAnswer, AiProviderError>>;
}

/// Single external AI provider adapter targeting Groq's OpenAI-compatible
/// Chat Completions API (`https://api.groq.com/openai/v1/chat/completions`).
#[derive(Clone)]
pub struct GroqProvider {
    client: Client,
    api_url: String,
    api_key: String,
    model: String,
    max_output_tokens: u32,
    concurrency: Arc<Semaphore>,
}

impl GroqProvider {
    pub fn from_config(config: &AssistantConfig) -> Option<Self> {
        if !config.is_provider_configured() {
            return None;
        }
        let api_key = config.api_key.clone()?;
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_millis(config.timeout_ms))
            .pool_max_idle_per_host(4)
            .redirect(redirect::Policy::none())
            .build()
            .ok()?;

        Some(Self {
            client,
            api_url: config.api_url.clone(),
            api_key,
            model: config.model.clone(),
            max_output_tokens: config.max_output_tokens,
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_AI_REQUESTS)),
        })
    }

    #[cfg(test)]
    pub fn with_endpoint(
        api_url: impl Into<String>,
        api_key: impl Into<String>,
        model: impl Into<String>,
        timeout_ms: u64,
    ) -> Self {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_millis(timeout_ms))
            .pool_max_idle_per_host(4)
            .redirect(redirect::Policy::none())
            .build()
            .expect("reqwest client should build");
        Self {
            client,
            api_url: api_url.into(),
            api_key: api_key.into(),
            model: model.into(),
            max_output_tokens: 512,
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENT_AI_REQUESTS)),
        }
    }
}

#[derive(Serialize)]
struct ChatCompletionRequest<'a> {
    model: &'a str,
    temperature: f32,
    max_tokens: u32,
    response_format: ResponseFormat<'a>,
    messages: [ChatMessage<'a>; 2],
}

#[derive(Serialize)]
struct ResponseFormat<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
}

#[derive(Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Deserialize)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: ChatChoiceMessage,
}

#[derive(Deserialize)]
struct ChatChoiceMessage {
    content: Option<String>,
}

impl AiProvider for GroqProvider {
    fn recommend<'a>(
        &'a self,
        request: &'a AiRecommendationRequest,
    ) -> BoxFuture<'a, Result<ProviderAnswer, AiProviderError>> {
        Box::pin(async move {
            let _permit = self
                .concurrency
                .try_acquire()
                .map_err(|_| AiProviderError::QuotaOrRateLimited)?;
            let system_prompt = build_system_prompt(&request.catalogue, request.now);
            let payload = ChatCompletionRequest {
                model: &self.model,
                temperature: 0.2,
                max_tokens: self.max_output_tokens,
                response_format: ResponseFormat {
                    kind: "json_object",
                },
                messages: [
                    ChatMessage {
                        role: "system",
                        content: &system_prompt,
                    },
                    ChatMessage {
                        role: "user",
                        content: &request.sanitized_query,
                    },
                ],
            };

            let response = self
                .client
                .post(&self.api_url)
                .bearer_auth(&self.api_key)
                .json(&payload)
                .send()
                .await
                .map_err(|err| {
                    if err.is_timeout() {
                        AiProviderError::Timeout
                    } else {
                        AiProviderError::Transport
                    }
                })?;

            let status = response.status();
            if status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::PAYMENT_REQUIRED {
                return Err(AiProviderError::QuotaOrRateLimited);
            }
            if !status.is_success() {
                return Err(AiProviderError::UpstreamStatus(status.as_u16()));
            }

            let completion: ChatCompletionResponse = response
                .json()
                .await
                .map_err(|_| AiProviderError::InvalidResponse)?;
            let content = completion
                .choices
                .into_iter()
                .next()
                .and_then(|choice| choice.message.content)
                .ok_or(AiProviderError::InvalidResponse)?;

            parse_provider_content(&content).map(|answer| restore_ids(answer, &request.catalogue))
        })
    }
}

/// Maps the short ids of `build_system_prompt` back to catalogue ids. Anything else is left as it
/// is and fails the grounding check that follows.
fn restore_ids(mut answer: ProviderAnswer, catalogue: &CatalogueSnapshot) -> ProviderAnswer {
    fn position(id: &str, prefix: char) -> Option<usize> {
        id.trim()
            .strip_prefix(prefix)?
            .parse::<usize>()
            .ok()?
            .checked_sub(1)
    }
    for item in &mut answer.recommendations {
        if let Some(movie) =
            position(&item.movie_id, 'm').and_then(|index| catalogue.movies.get(index))
        {
            item.movie_id.clone_from(&movie.id);
        }
        if let Some(id) = &mut item.showtime_id
            && let Some(showtime) =
                position(id, 's').and_then(|index| catalogue.showtimes.get(index))
        {
            id.clone_from(&showtime.id);
        }
    }
    answer
}

pub fn build_system_prompt(catalogue: &CatalogueSnapshot, now: DateTime<Utc>) -> String {
    let vn_offset = FixedOffset::east_opt(7 * 3600).expect("UTC+7 offset is valid");
    let as_of_vn = now
        .with_timezone(&vn_offset)
        // The weekday is spelled out so the model does not guess it ("this Friday" questions).
        .format("%A %Y-%m-%d %H:%M (UTC+7)")
        .to_string();

    // Short ids (m1, s1) and one text line per movie and per movie-day keep the prompt small: a UUID
    // alone costs more than 20 tokens. `restore_ids` turns the answer back into real ids.
    let movies: Vec<String> = catalogue
        .movies
        .iter()
        .enumerate()
        .map(|(index, m)| {
            let mut line = format!(
                "m{} | {} | {} | {} | {}",
                index + 1,
                m.title,
                m.genres.join(", "),
                m.age_rating,
                if m.status == "COMING_SOON" {
                    "coming soon"
                } else {
                    "now showing"
                },
            );
            if let Some(minutes) = m.duration_minutes {
                line.push_str(&format!(" | {minutes} min"));
            }
            if let Some(rating) = m.average_rating {
                line.push_str(&format!(
                    " | rated {rating:.1}/5 by {} viewers",
                    m.review_count
                ));
            }
            line
        })
        .collect();

    let movie_numbers: HashMap<&str, usize> = catalogue
        .movies
        .iter()
        .enumerate()
        .map(|(index, m)| (m.id.as_str(), index + 1))
        .collect();
    // Day -> movie -> its shows. ISO days sort in order, so the weekday follows the date.
    let mut days: BTreeMap<String, BTreeMap<usize, Vec<String>>> = BTreeMap::new();
    for (index, s) in catalogue.showtimes.iter().enumerate() {
        let Some(&movie) = movie_numbers.get(s.movie_id.as_str()) else {
            continue;
        };
        let local = s.starts_at.with_timezone(&vn_offset);
        let early = if s.pricing_category == "EARLY" {
            " early-price"
        } else {
            ""
        };
        days.entry(local.format("%Y-%m-%d %A").to_string())
            .or_default()
            .entry(movie)
            .or_default()
            .push(format!(
                "s{} {} {}{early}",
                index + 1,
                local.format("%H:%M"),
                s.format
            ));
    }
    let showtimes: BTreeMap<String, Vec<String>> = days
        .into_iter()
        .map(|(day, movies)| {
            let lines = movies
                .into_iter()
                .map(|(movie, shows)| format!("m{movie}: {}", shows.join(", ")))
                .collect();
            (day, lines)
        })
        .collect();

    let catalogue_json = serde_json::json!({
        "asOfVietnamTime": as_of_vn,
        "movies": movies,
        "startsAtVietnamTime": showtimes,
    });

    format!(
        "You are MEDI-CINE's read-only movie and showtime discovery assistant.\n\
         Rules:\n\
         1. Only recommend movies and upcoming showtimes present in the AUTHORITATIVE_CATALOGUE JSON below.\n\
         2. NEVER invent, guess, or alter any movieId or showtimeId. If a movie has no matching upcoming showtime, set showtimeId to null.\n\
         A movies line is \"movieId | title | genres | age rating | status | length\". startsAtVietnamTime lists, per day, \"movieId: showtimeId start format, ...\"; it is a sample, more showtimes are on the movie's page.\n\
         3. You cannot hold seats, create bookings, process payments, or modify any data.\n\
         4. If no movie in AUTHORITATIVE_CATALOGUE matches the user's request, return an empty recommendations array [].\n\
         5. When mentioning showtime hours, use Vietnam local time (UTC+7, e.g. 21:10) from startsAtVietnamTime. Morning ends at 12:00, afternoon at 18:00, then evening.\n\
         6. Never show internal codes such as NOW_SHOWING, COMING_SOON, WEEKDAY or any id in the message or reasons; describe them in plain words.\n\
         7. Reply in the same language as the user's query (Vietnamese or English) and return ONLY a valid JSON object matching this exact structure (at most {MAX_RECOMMENDATIONS} recommendations):\n\
         {{\"message\":\"<concise answer>\",\"recommendations\":[{{\"movieId\":\"<exact id>\",\"showtimeId\":\"<exact id or null>\",\"reason\":\"<short reason grounded in catalogue>\"}}]}}\n\
         AUTHORITATIVE_CATALOGUE:\n\
         {catalogue_json}"
    )
}

/// Defensively extracts and parses JSON from an LLM completion, handling optional
/// `<think>...</think>` blocks or markdown code fences emitted by open-weight models.
pub fn parse_provider_content(raw: &str) -> Result<ProviderAnswer, AiProviderError> {
    let stripped = strip_think_blocks(raw);
    let trimmed = stripped.trim();

    if let Ok(parsed) = serde_json::from_str::<ProviderAnswer>(trimmed) {
        return Ok(parsed);
    }

    let unfenced = strip_code_fences(trimmed);
    if let Ok(parsed) = serde_json::from_str::<ProviderAnswer>(unfenced) {
        return Ok(parsed);
    }

    if let (Some(start), Some(end)) = (unfenced.find('{'), unfenced.rfind('}'))
        && start < end
        && let Ok(parsed) = serde_json::from_str::<ProviderAnswer>(&unfenced[start..=end])
    {
        return Ok(parsed);
    }

    Err(AiProviderError::InvalidResponse)
}

fn strip_think_blocks(raw: &str) -> String {
    let mut text = raw.to_owned();
    while let Some(start) = text.find("<think>") {
        if let Some(end_rel) = text[start..].find("</think>") {
            let end = start + end_rel + "</think>".len();
            text.replace_range(start..end, "");
        } else {
            text.truncate(start);
            break;
        }
    }
    text
}

fn strip_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(after_open) = trimmed.strip_prefix("```") {
        let after_lang = after_open
            .find('\n')
            .map(|idx| &after_open[idx + 1..])
            .unwrap_or(after_open);
        after_lang
            .trim_end()
            .strip_suffix("```")
            .unwrap_or(after_lang)
            .trim()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::{
        Json, Router,
        extract::State,
        http::{HeaderMap, StatusCode as AxumStatusCode},
        routing::post,
    };
    use serde_json::{Value, json};
    use tokio::net::TcpListener;

    use super::*;
    use crate::domain::assistant::{PublicMovieSummary, PublicShowtimeSummary};

    fn sample_request() -> AiRecommendationRequest {
        let now = Utc::now();
        AiRecommendationRequest {
            sanitized_query: "Phim khoa học viễn tưởng tối nay".to_owned(),
            catalogue: CatalogueSnapshot {
                movies: vec![PublicMovieSummary {
                    id: "mov_demo_01".to_owned(),
                    title: "Interstellar Dawn".to_owned(),
                    genres: vec!["Sci-Fi".to_owned()],
                    duration_minutes: Some(148),
                    age_rating: "T13".to_owned(),
                    status: "NOW_SHOWING".to_owned(),
                    supported_formats: vec!["IMAX".to_owned()],
                    average_rating: Some(4.8),
                    review_count: 12,
                }],
                showtimes: vec![PublicShowtimeSummary {
                    id: "shw_demo_01".to_owned(),
                    movie_id: "mov_demo_01".to_owned(),
                    starts_at: now + chrono::Duration::hours(2),
                    format: "IMAX".to_owned(),
                    pricing_category: "WEEKEND".to_owned(),
                }],
            },
            now,
        }
    }

    async fn spawn_mock_provider(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}/openai/v1/chat/completions")
    }

    #[test]
    fn parses_plain_fenced_and_think_wrapped_json() {
        let plain = r#"{"message":"OK","recommendations":[{"movieId":"mov_1","showtimeId":null,"reason":"Drama"}]}"#;
        let parsed = parse_provider_content(plain).unwrap();
        assert_eq!(parsed.recommendations.len(), 1);

        let fenced = "<think>reasoning</think>\n```json\n{\"message\":\"Xin chào\",\"recommendations\":[]}\n```";
        let parsed2 = parse_provider_content(fenced).unwrap();
        assert_eq!(parsed2.message, "Xin chào");
        assert!(parsed2.recommendations.is_empty());

        assert_eq!(
            parse_provider_content("not json at all"),
            Err(AiProviderError::InvalidResponse)
        );
    }

    #[test]
    fn prompt_uses_short_ids_that_map_back_to_the_catalogue() {
        let request = sample_request();
        let prompt = build_system_prompt(&request.catalogue, request.now);
        assert!(prompt.contains("m1 | Interstellar Dawn") && prompt.contains("m1: s1 "));
        assert!(!prompt.contains("mov_demo_01") && !prompt.contains("shw_demo_01"));

        let answer = parse_provider_content(
            r#"{"message":"OK","recommendations":[
                {"movieId":"m1","showtimeId":"s1","reason":"a"},
                {"movieId":"m9","showtimeId":"s0","reason":"b"},
                {"movieId":"m1","showtimeId":null,"reason":"c"}]}"#,
        )
        .unwrap();
        let found = restore_ids(answer, &request.catalogue).recommendations;
        assert_eq!(found[0].movie_id, "mov_demo_01");
        assert_eq!(found[0].showtime_id.as_deref(), Some("shw_demo_01"));
        // Ids outside the catalogue stay unknown, so grounding drops them.
        assert_eq!(found[1].movie_id, "m9");
        assert_eq!(found[1].showtime_id.as_deref(), Some("s0"));
        assert_eq!(found[2].showtime_id, None);
    }

    #[tokio::test]
    async fn groq_adapter_sends_stateless_read_only_chat_request_and_parses_completion() {
        #[derive(Clone, Default)]
        struct Capture {
            auth: Arc<Mutex<Option<String>>>,
            body: Arc<Mutex<Option<Value>>>,
        }

        let capture = Capture::default();
        let app = Router::new()
            .route(
                "/openai/v1/chat/completions",
                post(
                    |State(cap): State<Capture>, headers: HeaderMap, Json(payload): Json<Value>| async move {
                        *cap.auth.lock().unwrap() = headers
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .map(ToOwned::to_owned);
                        *cap.body.lock().unwrap() = Some(payload);
                        Json(json!({
                            "choices": [{
                                "message": {
                                    "content": "<think>checking catalogue</think>\n```json\n{\"message\":\"Gợi ý tối nay\",\"recommendations\":[{\"movieId\":\"mov_demo_01\",\"showtimeId\":\"shw_demo_01\",\"reason\":\"Sci-Fi IMAX\"}]}\n```"
                                }
                            }]
                        }))
                    },
                ),
            )
            .with_state(capture.clone());

        let url = spawn_mock_provider(app).await;
        let provider =
            GroqProvider::with_endpoint(url, "gsk_test_secret_token", "qwen/qwen3.8-27b", 2_000);

        let answer = provider.recommend(&sample_request()).await.unwrap();
        assert_eq!(answer.message, "Gợi ý tối nay");
        assert_eq!(answer.recommendations.len(), 1);
        assert_eq!(answer.recommendations[0].movie_id, "mov_demo_01");
        assert_eq!(
            answer.recommendations[0].showtime_id.as_deref(),
            Some("shw_demo_01")
        );

        // Verify Authorization header and strictly read-only, tool-free payload.
        assert_eq!(
            capture.auth.lock().unwrap().as_deref(),
            Some("Bearer gsk_test_secret_token")
        );
        let body = capture.body.lock().unwrap().clone().unwrap();
        assert!(body.get("tools").is_none());
        assert!(body.get("functions").is_none());
        assert_eq!(body["model"], "qwen/qwen3.8-27b");
        assert_eq!(body["messages"].as_array().unwrap().len(), 2);
        assert_eq!(body["messages"][0]["role"], "system");
        let sys_prompt = body["messages"][0]["content"].as_str().unwrap();
        assert!(sys_prompt.contains("AUTHORITATIVE_CATALOGUE"));
        assert!(sys_prompt.contains("startsAtVietnamTime"));
        assert!(
            [
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday"
            ]
            .iter()
            .any(|day| sys_prompt.contains(day)),
            "the prompt names the current weekday"
        );
        assert_eq!(body["messages"][1]["role"], "user");
        assert_eq!(
            body["messages"][1]["content"],
            "Phim khoa học viễn tưởng tối nay"
        );
    }

    #[tokio::test]
    async fn groq_adapter_maps_timeout_quota_upstream_and_malformed_errors() {
        // 1. Timeout
        let slow_app = Router::new().route(
            "/openai/v1/chat/completions",
            post(|| async {
                tokio::time::sleep(Duration::from_millis(250)).await;
                Json(json!({ "choices": [] }))
            }),
        );
        let slow_url = spawn_mock_provider(slow_app).await;
        let slow_provider =
            GroqProvider::with_endpoint(slow_url, "gsk_test", "qwen/qwen3.8-27b", 50);
        assert_eq!(
            slow_provider.recommend(&sample_request()).await,
            Err(AiProviderError::Timeout)
        );

        // 2. Quota / Rate limited (429 and 402)
        for status in [
            AxumStatusCode::TOO_MANY_REQUESTS,
            AxumStatusCode::PAYMENT_REQUIRED,
        ] {
            let quota_app = Router::new().route(
                "/openai/v1/chat/completions",
                post(move || async move { (status, "quota exceeded") }),
            );
            let url = spawn_mock_provider(quota_app).await;
            let provider = GroqProvider::with_endpoint(url, "gsk_test", "qwen/qwen3.8-27b", 2_000);
            assert_eq!(
                provider.recommend(&sample_request()).await,
                Err(AiProviderError::QuotaOrRateLimited)
            );
        }

        // 3. Upstream 500
        let err_app = Router::new().route(
            "/openai/v1/chat/completions",
            post(|| async { (AxumStatusCode::INTERNAL_SERVER_ERROR, "upstream down") }),
        );
        let err_url = spawn_mock_provider(err_app).await;
        let err_provider =
            GroqProvider::with_endpoint(err_url, "gsk_test", "qwen/qwen3.8-27b", 2_000);
        assert_eq!(
            err_provider.recommend(&sample_request()).await,
            Err(AiProviderError::UpstreamStatus(500))
        );

        // 4. Malformed non-JSON completion
        let bad_json_app = Router::new().route(
            "/openai/v1/chat/completions",
            post(|| async {
                Json(json!({
                    "choices": [{
                        "message": { "content": "Sorry, here are some movies without JSON" }
                    }]
                }))
            }),
        );
        let bad_url = spawn_mock_provider(bad_json_app).await;
        let bad_provider =
            GroqProvider::with_endpoint(bad_url, "gsk_test", "qwen/qwen3.8-27b", 2_000);
        assert_eq!(
            bad_provider.recommend(&sample_request()).await,
            Err(AiProviderError::InvalidResponse)
        );
    }
}
