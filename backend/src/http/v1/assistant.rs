use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
};

use axum::{
    Extension, Json, Router,
    extract::{ConnectInfo, State},
    http::StatusCode,
    routing::post,
};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use sqlx::{PgPool, Row};

use crate::{
    domain::assistant::{
        AssistantAnswerDto, AssistantConfig, AssistantInput, CatalogueSnapshot, FALLBACK_PATH,
        PublicMovieSummary, PublicShowtimeSummary, ground_provider_answer,
        validate_and_sanitize_query,
    },
    http::{
        auth::BoxFuture,
        extract::StrictJson,
        v1::pricing::unwrap_strict_json,
        v1_error::{ApiError, ErrorContext},
    },
    infrastructure::ai::{AiProvider, AiRecommendationRequest, GroqProvider},
    state::AppState,
};

const MAX_CATALOGUE_MOVIES: i64 = 100;
// A full day has more than 130 showtimes, and the development Groq key allows 8,000 tokens per
// minute. The prompt gets the first show of each movie, format and part of the day, nearest first.
const MAX_CATALOGUE_SHOWTIMES: i64 = 80;
const RATE_LIMIT_WINDOW_SECONDS: i64 = 60;

/// Read-only data boundary for UC17 catalogue grounding and feature flag lookup.
pub trait AssistantCatalogueSource: Send + Sync {
    fn is_db_ai_enabled<'a>(&'a self) -> BoxFuture<'a, Result<bool, ApiError>>;

    fn load_public_catalogue<'a>(
        &'a self,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<CatalogueSnapshot, ApiError>>;
}

/// PostgreSQL read-only catalogue loader using the exact visibility rules of
/// public `listMovies` and `listShowtimes` (`UC01`).
#[derive(Clone)]
pub struct PgAssistantCatalogueSource {
    pool: PgPool,
}

impl PgAssistantCatalogueSource {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl AssistantCatalogueSource for PgAssistantCatalogueSource {
    fn is_db_ai_enabled<'a>(&'a self) -> BoxFuture<'a, Result<bool, ApiError>> {
        Box::pin(async move {
            let value: Option<serde_json::Value> =
                sqlx::query_scalar("SELECT value FROM system_settings WHERE key = 'ai_enabled'")
                    .fetch_optional(&self.pool)
                    .await
                    .map_err(|_| ai_unavailable_error("AI assistant configuration unavailable"))?;

            Ok(value == Some(serde_json::Value::Bool(true)))
        })
    }

    fn load_public_catalogue<'a>(
        &'a self,
        now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<CatalogueSnapshot, ApiError>> {
        Box::pin(async move {
            let movie_rows = sqlx::query(
                r#"
                SELECT
                    m.public_id::text AS id,
                    m.title,
                    m.duration_min,
                    m.age_rating,
                    m.status,
                    m.supported_formats,
                    COALESCE(
                        (
                            SELECT array_agg(g.name ORDER BY g.name)
                            FROM movie_genres mg
                            JOIN genres g ON g.id = mg.genre_id
                            WHERE mg.movie_id = m.id
                        ),
                        ARRAY[]::text[]
                    ) AS genres,
                    (SELECT avg(r.rating)::float8 FROM reviews r WHERE r.movie_id = m.id) AS average_rating,
                    (SELECT count(*) FROM reviews r WHERE r.movie_id = m.id) AS review_count
                FROM movies m
                WHERE m.status IN ('NOW_SHOWING', 'COMING_SOON')
                ORDER BY m.created_at DESC, m.id DESC
                LIMIT $1
                "#,
            )
            .bind(MAX_CATALOGUE_MOVIES)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| ai_unavailable_error("Public movie catalogue is temporarily unavailable"))?;

            let mut movies = Vec::with_capacity(movie_rows.len());
            for row in movie_rows {
                movies.push(PublicMovieSummary {
                    id: row
                        .try_get("id")
                        .map_err(|_| ai_unavailable_error("Failed to read movie id"))?,
                    title: row
                        .try_get("title")
                        .map_err(|_| ai_unavailable_error("Failed to read movie title"))?,
                    genres: row
                        .try_get("genres")
                        .map_err(|_| ai_unavailable_error("Failed to read movie genres"))?,
                    duration_minutes: row
                        .try_get("duration_min")
                        .map_err(|_| ai_unavailable_error("Failed to read movie duration"))?,
                    age_rating: row
                        .try_get("age_rating")
                        .map_err(|_| ai_unavailable_error("Failed to read movie age rating"))?,
                    status: row
                        .try_get("status")
                        .map_err(|_| ai_unavailable_error("Failed to read movie status"))?,
                    supported_formats: row
                        .try_get("supported_formats")
                        .map_err(|_| ai_unavailable_error("Failed to read movie formats"))?,
                    average_rating: row
                        .try_get("average_rating")
                        .map_err(|_| ai_unavailable_error("Failed to read movie rating"))?,
                    review_count: row
                        .try_get("review_count")
                        .map_err(|_| ai_unavailable_error("Failed to read review count"))?,
                });
            }

            let showtime_rows = sqlx::query(
                r#"
                SELECT id, movie_id, start_time, format, pricing_category
                FROM (
                SELECT
                    sh.id AS showtime_key,
                    sh.public_id::text AS id,
                    m.public_id::text AS movie_id,
                    sh.start_time,
                    r.format,
                    sh.pricing_category,
                    row_number() OVER (
                        PARTITION BY m.id, r.format, l.local_time::date,
                            CASE WHEN extract(hour FROM l.local_time) < 12 THEN 1
                                 WHEN extract(hour FROM l.local_time) < 18 THEN 2
                                 ELSE 3 END
                        ORDER BY sh.start_time, sh.id
                    ) AS position
                FROM showtimes sh
                CROSS JOIN LATERAL (
                    SELECT sh.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh' AS local_time
                ) l
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                WHERE sh.status = 'ACTIVE'
                  AND sh.start_time > $1
                  AND r.status = 'ACTIVE'
                  AND m.status IN ('NOW_SHOWING', 'COMING_SOON')
                ) ranked
                WHERE position = 1
                ORDER BY start_time ASC, showtime_key ASC
                LIMIT $2
                "#,
            )
            .bind(now)
            .bind(MAX_CATALOGUE_SHOWTIMES)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| {
                ai_unavailable_error("Public showtime schedule is temporarily unavailable")
            })?;

            let mut showtimes = Vec::with_capacity(showtime_rows.len());
            for row in showtime_rows {
                showtimes.push(PublicShowtimeSummary {
                    id: row
                        .try_get("id")
                        .map_err(|_| ai_unavailable_error("Failed to read showtime id"))?,
                    movie_id: row
                        .try_get("movie_id")
                        .map_err(|_| ai_unavailable_error("Failed to read showtime movie id"))?,
                    starts_at: row
                        .try_get("start_time")
                        .map_err(|_| ai_unavailable_error("Failed to read showtime start time"))?,
                    format: row
                        .try_get("format")
                        .map_err(|_| ai_unavailable_error("Failed to read showtime format"))?,
                    pricing_category: row.try_get("pricing_category").map_err(|_| {
                        ai_unavailable_error("Failed to read showtime pricing category")
                    })?,
                });
            }

            Ok(CatalogueSnapshot { movies, showtimes })
        })
    }
}

/// Deterministic in-memory catalogue source for pure unit/HTTP tests.
#[derive(Clone)]
pub struct InMemoryAssistantCatalogue {
    pub db_ai_enabled: bool,
    pub snapshot: CatalogueSnapshot,
}

impl AssistantCatalogueSource for InMemoryAssistantCatalogue {
    fn is_db_ai_enabled<'a>(&'a self) -> BoxFuture<'a, Result<bool, ApiError>> {
        let enabled = self.db_ai_enabled;
        Box::pin(async move { Ok(enabled) })
    }

    fn load_public_catalogue<'a>(
        &'a self,
        _now: DateTime<Utc>,
    ) -> BoxFuture<'a, Result<CatalogueSnapshot, ApiError>> {
        let snapshot = self.snapshot.clone();
        Box::pin(async move { Ok(snapshot) })
    }
}

/// Simple per-IP sliding-window rate limiter + daily global cost cap (in-memory, local-safe).
#[derive(Debug, Default)]
struct LimiterState {
    per_ip: HashMap<String, VecDeque<DateTime<Utc>>>,
    daily_date: Option<NaiveDate>,
    daily_count: u32,
}

#[derive(Debug)]
struct AssistantLimiter {
    rate_limit_per_minute: u32,
    daily_max_requests: u32,
    state: Mutex<LimiterState>,
}

impl AssistantLimiter {
    fn new(rate_limit_per_minute: u32, daily_max_requests: u32) -> Self {
        Self {
            rate_limit_per_minute: rate_limit_per_minute.max(1),
            daily_max_requests: daily_max_requests.max(1),
            state: Mutex::new(LimiterState::default()),
        }
    }

    fn check_and_record(&self, client_key: &str, now: DateTime<Utc>) -> Result<(), ApiError> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| ai_unavailable_error("Assistant rate limiter unavailable"))?;

        // 1. Per-IP sliding window check
        let window_start = now - Duration::seconds(RATE_LIMIT_WINDOW_SECONDS);
        let bucket = guard.per_ip.entry(client_key.to_owned()).or_default();
        while bucket.front().is_some_and(|&ts| ts <= window_start) {
            bucket.pop_front();
        }
        if bucket.len() >= self.rate_limit_per_minute as usize {
            let retry_after = bucket
                .front()
                .map(|&oldest| {
                    let wait =
                        (oldest + Duration::seconds(RATE_LIMIT_WINDOW_SECONDS) - now).num_seconds();
                    wait.clamp(1, 300) as u32
                })
                .unwrap_or(60);
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "RATE_LIMITED",
                "Too many assistant queries. Please wait before trying again or browse /movies directly.",
            )
            .with_context(ErrorContext {
                reason: Some(FALLBACK_PATH.to_owned()),
                ..ErrorContext::default()
            })
            .with_retry_after(retry_after));
        }

        // 2. Daily global request budget cap (cost protection)
        let today = now.date_naive();
        if guard.daily_date != Some(today) {
            guard.daily_date = Some(today);
            guard.daily_count = 0;
        }
        if guard.daily_count >= self.daily_max_requests {
            return Err(ai_unavailable_error(
                "AI assistant daily quota reached. Browse movies directly at /movies.",
            ));
        }

        guard.daily_count += 1;
        guard
            .per_ip
            .entry(client_key.to_owned())
            .or_default()
            .push_back(now);

        // Keep memory bounded if many distinct IPs appear
        if guard.per_ip.len() > 1_024 {
            guard.per_ip.retain(|_, timestamps| {
                while timestamps.front().is_some_and(|&ts| ts <= window_start) {
                    timestamps.pop_front();
                }
                !timestamps.is_empty()
            });
        }

        Ok(())
    }
}

/// Orchestrates UC17 read-only discovery with strict grounding, PII scrubbing,
/// feature flag gating, and cost/rate limits.
#[derive(Clone)]
pub struct AssistantService {
    config: AssistantConfig,
    catalogue: Arc<dyn AssistantCatalogueSource>,
    provider: Option<Arc<dyn AiProvider>>,
    limiter: Arc<AssistantLimiter>,
}

impl AssistantService {
    pub fn from_env(pool: PgPool) -> Self {
        let config = AssistantConfig::from_env();
        let provider: Option<Arc<dyn AiProvider>> =
            GroqProvider::from_config(&config).map(|p| Arc::new(p) as Arc<dyn AiProvider>);
        let limiter = Arc::new(AssistantLimiter::new(
            config.rate_limit_per_minute,
            config.daily_max_requests,
        ));
        Self {
            config,
            catalogue: Arc::new(PgAssistantCatalogueSource::new(pool)),
            provider,
            limiter,
        }
    }

    pub fn new(
        config: AssistantConfig,
        catalogue: Arc<dyn AssistantCatalogueSource>,
        provider: Option<Arc<dyn AiProvider>>,
    ) -> Self {
        let limiter = Arc::new(AssistantLimiter::new(
            config.rate_limit_per_minute,
            config.daily_max_requests,
        ));
        Self {
            config,
            catalogue,
            provider,
            limiter,
        }
    }

    pub fn effective_ai_enabled(&self, db_ai_enabled: bool) -> bool {
        self.config.is_feature_enabled(db_ai_enabled) && self.provider.is_some()
    }

    async fn ask(
        &self,
        input: &AssistantInput,
        client_key: &str,
        now: DateTime<Utc>,
    ) -> Result<AssistantAnswerDto, ApiError> {
        let db_enabled = self.catalogue.is_db_ai_enabled().await?;
        if !self.config.is_feature_enabled(db_enabled) {
            return Err(feature_disabled_error());
        }

        let Some(provider) = &self.provider else {
            return Err(ai_unavailable_error(
                "AI assistant provider is not configured. Browse movies directly at /movies.",
            ));
        };

        let sanitized = validate_and_sanitize_query(&input.query)?;

        self.limiter.check_and_record(client_key, now)?;

        let snapshot = self.catalogue.load_public_catalogue(now).await?;
        if snapshot.movies.is_empty() {
            return Ok(AssistantAnswerDto {
                message: "Hiện chưa có phim công khai nào trong danh mục. Vui lòng quay lại trang Phim (/movies) sau.".to_owned(),
                recommendations: Vec::new(),
                as_of: now,
                fallback_path: FALLBACK_PATH.to_owned(),
            });
        }

        let request = AiRecommendationRequest {
            sanitized_query: sanitized.text,
            catalogue: snapshot.clone(),
            now,
        };

        let provider_answer = provider.recommend(&request).await.map_err(|_| {
            ai_unavailable_error(
                "AI assistant is temporarily unavailable. Browse movies directly at /movies.",
            )
        })?;

        Ok(ground_provider_answer(&snapshot, provider_answer, now))
    }
}

pub fn router() -> Router<AppState> {
    Router::new().route("/assistant/queries", post(ask_assistant))
}

async fn ask_assistant(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    body: Result<StrictJson<AssistantInput>, ApiError>,
) -> Result<Json<AssistantAnswerDto>, ApiError> {
    let input = unwrap_strict_json(body)?;
    let client_key = connect_info
        .map(|Extension(ConnectInfo(addr))| addr.ip().to_string())
        .unwrap_or_else(|| IpAddr::from([127, 0, 0, 1]).to_string());
    let now = state.clock.now();

    let answer = state.assistant.ask(&input, &client_key, now).await?;
    Ok(Json(answer))
}

fn feature_disabled_error() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "FEATURE_DISABLED",
        "AI assistant is currently disabled. Browse movies directly at /movies.",
    )
    .with_context(ErrorContext {
        reason: Some(FALLBACK_PATH.to_owned()),
        ..ErrorContext::default()
    })
}

fn ai_unavailable_error(message: &str) -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "AI_UNAVAILABLE", message).with_context(
        ErrorContext {
            reason: Some(FALLBACK_PATH.to_owned()),
            ..ErrorContext::default()
        },
    )
}
