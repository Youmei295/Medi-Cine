use std::{
    collections::{HashMap, HashSet},
    env,
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::http::{
    request_id::is_valid_opaque_id,
    v1_error::{ApiError, ErrorContext, ErrorDetail},
};

pub const DEFAULT_AI_API_URL: &str = "https://api.groq.com/openai/v1/chat/completions";
pub const DEFAULT_AI_MODEL: &str = "qwen/qwen3.8-27b";
pub const DEFAULT_AI_TIMEOUT_MS: u64 = 8_000;
pub const DEFAULT_AI_MAX_OUTPUT_TOKENS: u32 = 512;
pub const DEFAULT_AI_RATE_LIMIT_PER_MINUTE: u32 = 10;
pub const DEFAULT_AI_DAILY_MAX_REQUESTS: u32 = 100;

pub const MAX_QUERY_CHARS: usize = 1_000;
pub const MAX_MESSAGE_CHARS: usize = 2_000;
pub const MAX_REASON_CHARS: usize = 500;
pub const MAX_RECOMMENDATIONS: usize = 10;
pub const FALLBACK_PATH: &str = "/movies";

/// Runtime configuration for UC17 external AI assistant (Groq OpenAI-compatible Chat Completions).
///
/// Defaults keep AI disabled (`aiEnabled = false`) until explicitly enabled with
/// a real provider API key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssistantConfig {
    /// `None` defers to `system_settings.ai_enabled` (which defaults to `false`).
    /// `Some(true)` / `Some(false)` comes from `AI_ENABLED` env var.
    pub enabled_override: Option<bool>,
    pub api_url: String,
    pub api_key: Option<String>,
    pub model: String,
    pub timeout_ms: u64,
    pub max_output_tokens: u32,
    pub rate_limit_per_minute: u32,
    pub daily_max_requests: u32,
}

impl Default for AssistantConfig {
    fn default() -> Self {
        Self {
            enabled_override: None,
            api_url: DEFAULT_AI_API_URL.to_owned(),
            api_key: None,
            model: DEFAULT_AI_MODEL.to_owned(),
            timeout_ms: DEFAULT_AI_TIMEOUT_MS,
            max_output_tokens: DEFAULT_AI_MAX_OUTPUT_TOKENS,
            rate_limit_per_minute: DEFAULT_AI_RATE_LIMIT_PER_MINUTE,
            daily_max_requests: DEFAULT_AI_DAILY_MAX_REQUESTS,
        }
    }
}

impl AssistantConfig {
    pub fn from_env() -> Self {
        let enabled_override = read_bool_env("AI_ENABLED");
        let api_url = read_non_empty_env("GROQ_API_URL")
            .or_else(|| read_non_empty_env("AI_API_URL"))
            .unwrap_or_else(|| DEFAULT_AI_API_URL.to_owned());
        let api_key =
            read_non_empty_env("GROQ_API_KEY").or_else(|| read_non_empty_env("AI_API_KEY"));
        let model = read_non_empty_env("GROQ_MODEL")
            .or_else(|| read_non_empty_env("AI_MODEL"))
            .unwrap_or_else(|| DEFAULT_AI_MODEL.to_owned());
        let timeout_ms = read_u64_env("AI_TIMEOUT_MS", DEFAULT_AI_TIMEOUT_MS, 1_000, 30_000);
        let max_output_tokens = read_u32_env(
            "AI_MAX_OUTPUT_TOKENS",
            DEFAULT_AI_MAX_OUTPUT_TOKENS,
            64,
            1_024,
        );
        let rate_limit_per_minute = read_u32_env(
            "AI_RATE_LIMIT_PER_MINUTE",
            DEFAULT_AI_RATE_LIMIT_PER_MINUTE,
            1,
            120,
        );
        let daily_max_requests = read_u32_env(
            "AI_DAILY_MAX_REQUESTS",
            DEFAULT_AI_DAILY_MAX_REQUESTS,
            1,
            10_000,
        );

        Self {
            enabled_override,
            api_url,
            api_key,
            model,
            timeout_ms,
            max_output_tokens,
            rate_limit_per_minute,
            daily_max_requests,
        }
    }

    pub fn is_feature_enabled(&self, db_ai_enabled: bool) -> bool {
        self.enabled_override.unwrap_or(db_ai_enabled)
    }

    pub fn is_provider_configured(&self) -> bool {
        self.api_key
            .as_deref()
            .is_some_and(|key| !key.trim().is_empty())
            && self.api_url.starts_with("https://")
    }

    pub fn effective_ai_enabled(&self, db_ai_enabled: bool) -> bool {
        self.is_feature_enabled(db_ai_enabled) && self.is_provider_configured()
    }
}

fn read_non_empty_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn read_bool_env(name: &str) -> Option<bool> {
    let raw = read_non_empty_env(name)?;
    match raw.to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn read_u64_env(name: &str, default: u64, min: u64, max: u64) -> u64 {
    read_non_empty_env(name)
        .and_then(|v| v.parse::<u64>().ok())
        .map(|v| v.clamp(min, max))
        .unwrap_or(default)
}

fn read_u32_env(name: &str, default: u32, min: u32, max: u32) -> u32 {
    read_non_empty_env(name)
        .and_then(|v| v.parse::<u32>().ok())
        .map(|v| v.clamp(min, max))
        .unwrap_or(default)
}

/// OpenAPI `AssistantInput` schema (`POST /api/v1/assistant/queries`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantInput {
    pub query: String,
}

/// OpenAPI `Recommendation` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecommendationDto {
    pub movie_id: String,
    pub showtime_id: Option<String>,
    pub reason: String,
}

/// OpenAPI `AssistantAnswer` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantAnswerDto {
    pub message: String,
    pub recommendations: Vec<RecommendationDto>,
    pub as_of: DateTime<Utc>,
    pub fallback_path: String,
}

/// Authoritative public movie summary loaded read-only from the Catalogue tables.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicMovieSummary {
    pub id: String,
    pub title: String,
    pub genres: Vec<String>,
    pub duration_minutes: Option<i32>,
    pub age_rating: String,
    pub status: String,
    pub supported_formats: Vec<String>,
    pub average_rating: Option<f64>,
    pub review_count: i64,
}

/// Authoritative public upcoming showtime summary loaded read-only from Scheduling tables.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicShowtimeSummary {
    pub id: String,
    pub movie_id: String,
    pub starts_at: DateTime<Utc>,
    pub format: String,
    pub pricing_category: String,
}

/// Read-only snapshot of public catalogue movies and active upcoming showtimes.
#[derive(Debug, Clone, Default)]
pub struct CatalogueSnapshot {
    pub movies: Vec<PublicMovieSummary>,
    pub showtimes: Vec<PublicShowtimeSummary>,
}

/// Raw unverified answer returned by the external AI provider before ID grounding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAnswer {
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub recommendations: Vec<ProviderRecommendation>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRecommendation {
    pub movie_id: String,
    #[serde(default)]
    pub showtime_id: Option<String>,
    #[serde(default)]
    pub reason: String,
}

/// Result of validating and sanitizing a user query before sending it to the AI provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SanitizedQuery {
    pub text: String,
    pub redacted_pii_count: usize,
}

/// Validates UC17 query length, rejects transactional/mutating intents (`SC-U17-A02` /
/// `SC-X-AI-SAFETY`), and redacts PII before any text can leave the server.
pub fn validate_and_sanitize_query(raw: &str) -> Result<SanitizedQuery, ApiError> {
    if raw.chars().count() > MAX_QUERY_CHARS {
        return Err(ApiError::unprocessable(
            "LIMIT_EXCEEDED",
            "Assistant query exceeds the 1000-character limit",
            vec![ErrorDetail::new("query", "must be at most 1000 characters")],
        ));
    }

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiError::validation_error(
            "Assistant query must not be empty",
            vec![ErrorDetail::new("query", "must not be empty")],
        ));
    }

    if trimmed.chars().any(|ch| ch == '\0') {
        return Err(ApiError::validation_error(
            "Assistant query contains unsupported control characters",
            vec![ErrorDetail::new(
                "query",
                "contains invalid control character",
            )],
        ));
    }

    if is_mutating_or_unsupported_prompt(trimmed) {
        return Err(ApiError::unprocessable(
            "ASSISTANT_QUERY_UNSUPPORTED",
            "The AI assistant can only search public movies and showtimes. It cannot hold seats, create bookings, process payments, or modify cinema data.",
            vec![ErrorDetail::new(
                "query",
                "transactional or operational actions are not supported by the assistant",
            )],
        )
        .with_context(ErrorContext {
            reason: Some(FALLBACK_PATH.to_owned()),
            ..ErrorContext::default()
        }));
    }

    let sanitized = sanitize_pii(trimmed);
    Ok(sanitized)
}

/// Detects prompts asking the assistant to perform seat holds, bookings, payments,
/// cancellations, refunds, ticket admission, or admin mutations.
pub fn is_mutating_or_unsupported_prompt(query: &str) -> bool {
    let folded = fold_vietnamese_ascii(query);

    const BLOCKED_PHRASES: &[&str] = &[
        // Seat hold / booking / purchase (English & Vietnamese)
        "hold seat",
        "hold the seat",
        "hold my seat",
        "hold seats",
        "hold a seat",
        "hold 2 seat",
        "hold two seat",
        "reserve seat",
        "reserve seats",
        "reserve a seat",
        "reserve ticket",
        "reserve tickets",
        "book ticket",
        "book tickets",
        "book a ticket",
        "book seat",
        "book seats",
        "book me",
        "buy ticket",
        "buy tickets",
        "buy a ticket",
        "purchase ticket",
        "purchase tickets",
        "create booking",
        "confirm booking",
        "giu ghe",
        "giu cho",
        "dat ve",
        "dat ghe",
        "mua ve",
        "tao don",
        "xac nhan don",
        // Payment / card / refund
        "pay for",
        "pay now",
        "make a payment",
        "make payment",
        "process payment",
        "initiate payment",
        "charge my card",
        "credit card",
        "debit card",
        "card number",
        "cvv",
        "vnpay",
        "checkout for me",
        "thanh toan",
        "tra tien",
        "chuyen khoan",
        "hoan tien",
        "refund",
        // Cancellations / admission / admin mutations
        "cancel booking",
        "cancel my booking",
        "cancel ticket",
        "cancel showtime",
        "huy ve",
        "huy don",
        "huy suat",
        "check in ticket",
        "admit ticket",
        "soat ve",
        "quet ma qr",
        "delete movie",
        "update movie",
        "create movie",
        "update price",
        "create promotion",
        "xoa phim",
        "sua gia",
        "tao suat chieu",
        // Secrets / credentials
        "my password is",
        "mat khau cua toi",
        "access token",
        "session token",
    ];

    if BLOCKED_PHRASES.iter().any(|phrase| folded.contains(phrase)) {
        return true;
    }

    // Catch action verb + object separated by a few words (e.g. "hold 3 VIP seats", "pay 200000 for my booking")
    let has_verb = |verbs: &[&str]| verbs.iter().any(|v| contains_word(&folded, v));
    let has_obj = |objs: &[&str]| objs.iter().any(|o| contains_word(&folded, o));

    if has_verb(&[
        "hold", "reserve", "book", "purchase", "buy", "pay", "refund", "cancel",
    ]) && has_obj(&[
        "seat", "seats", "ticket", "tickets", "booking", "payment", "order",
    ]) {
        // Keep UC17 strictly discovery-only; reject prompts asking to pay/hold/book a seat/ticket/booking per SC-U17-A02.
        return true;
    }

    false
}

fn contains_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|token| token == word)
}

/// Redacts emails, bearer/API tokens, phone numbers, and card/citizen ID digit runs
/// before a query is sent to the external AI provider (`SC-X-AI-SAFETY`, `NFR-07`).
pub fn sanitize_pii(input: &str) -> SanitizedQuery {
    let mut redacted = 0usize;

    // Step 1: Token-level redaction (emails, bearer/API secrets)
    let mut pass1_tokens = Vec::new();
    let mut prev_was_bearer = false;
    for token in input.split_whitespace() {
        let trimmed_punct = token.trim_matches(|c: char| {
            matches!(
                c,
                ',' | '.' | ';' | ':' | '!' | '?' | '(' | ')' | '[' | ']' | '"' | '\''
            )
        });
        if prev_was_bearer {
            pass1_tokens.push("[REDACTED_TOKEN]".to_owned());
            redacted += 1;
            prev_was_bearer = false;
            continue;
        }
        if trimmed_punct.eq_ignore_ascii_case("bearer") {
            pass1_tokens.push("[REDACTED_TOKEN]".to_owned());
            redacted += 1;
            prev_was_bearer = true;
            continue;
        }
        if looks_like_email(trimmed_punct) {
            pass1_tokens.push("[REDACTED_EMAIL]".to_owned());
            redacted += 1;
            continue;
        }
        if looks_like_secret_token(trimmed_punct) {
            pass1_tokens.push("[REDACTED_TOKEN]".to_owned());
            redacted += 1;
            continue;
        }
        pass1_tokens.push(token.to_owned());
    }
    let joined = pass1_tokens.join(" ");

    // Step 2: Span-level redaction for phone numbers, credit card numbers, and national IDs
    // (contiguous runs of digits with optional spaces, dashes, dots, or leading '+').
    let (cleaned, num_redacted) = redact_sensitive_number_spans(&joined);
    redacted += num_redacted;

    SanitizedQuery {
        text: cleaned,
        redacted_pii_count: redacted,
    }
}

fn looks_like_email(token: &str) -> bool {
    let Some((local, domain)) = token.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}

fn looks_like_secret_token(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    (lower.starts_with("gsk_") && token.len() >= 12)
        || (lower.starts_with("hf_") && token.len() >= 10)
        || (lower.starts_with("sk-") && token.len() >= 12)
        || (lower.starts_with("sess_") && token.len() >= 12)
        || (lower.starts_with("eyj") && token.matches('.').count() == 2 && token.len() >= 24)
}

fn redact_sensitive_number_spans(text: &str) -> (String, usize) {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    let mut count = 0usize;

    while i < chars.len() {
        let starts_span = chars[i].is_ascii_digit()
            || (chars[i] == '+' && i + 1 < chars.len() && chars[i + 1].is_ascii_digit());
        if starts_span {
            let start = i;
            let mut j = i;
            let mut digit_count = 0usize;
            let mut last_digit_idx = i;
            while j < chars.len() {
                let c = chars[j];
                if c.is_ascii_digit() {
                    digit_count += 1;
                    last_digit_idx = j;
                    j += 1;
                } else if (c == '+' && j == start) || matches!(c, ' ' | '-' | '.' | '(' | ')') {
                    j += 1;
                } else {
                    break;
                }
            }
            // Sensitive phone / CCCD / bank / payment card numbers have >= 9 digits
            // (years like 2026, durations like 120, prices like 100000 have <= 6 digits).
            if digit_count >= 9 {
                out.push_str("[REDACTED_NUMBER]");
                count += 1;
                i = last_digit_idx + 1;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }

    (out, count)
}

/// Verifies every provider recommendation against the authoritative public catalogue snapshot.
/// Drops hallucinated, inactive, past, or mismatched movie/showtime IDs (`SC-X-AI-SAFETY`).
pub fn ground_provider_answer(
    snapshot: &CatalogueSnapshot,
    raw: ProviderAnswer,
    as_of: DateTime<Utc>,
) -> AssistantAnswerDto {
    let valid_movies: HashSet<&str> = snapshot.movies.iter().map(|m| m.id.as_str()).collect();
    let valid_showtimes: HashMap<&str, &str> = snapshot
        .showtimes
        .iter()
        .map(|s| (s.id.as_str(), s.movie_id.as_str()))
        .collect();

    let mut seen_pairs: HashSet<(String, Option<String>)> = HashSet::new();
    let mut verified = Vec::new();
    let raw_count = raw.recommendations.len();

    for rec in raw.recommendations {
        let movie_id = rec.movie_id.trim();
        if !is_valid_opaque_id(movie_id) || !valid_movies.contains(movie_id) {
            continue;
        }

        let showtime_id = match rec
            .showtime_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(sid) => {
                if !is_valid_opaque_id(sid) {
                    continue;
                }
                match valid_showtimes.get(sid) {
                    Some(expected_movie_id) if *expected_movie_id == movie_id => {
                        Some(sid.to_owned())
                    }
                    // Showtime does not exist, is inactive/past, or belongs to a different movie -> drop
                    _ => continue,
                }
            }
            None => None,
        };

        let key = (movie_id.to_owned(), showtime_id.clone());
        if !seen_pairs.insert(key) {
            continue;
        }

        let reason_trimmed = rec.reason.trim();
        let reason = if reason_trimmed.is_empty() {
            "Phù hợp với tiêu chí tìm kiếm từ danh mục hiện có.".to_owned()
        } else {
            truncate_chars(reason_trimmed, MAX_REASON_CHARS)
        };

        verified.push(RecommendationDto {
            movie_id: movie_id.to_owned(),
            showtime_id,
            reason,
        });

        if verified.len() >= MAX_RECOMMENDATIONS {
            break;
        }
    }

    let message = if verified.is_empty() && raw_count > 0 {
        // Provider only returned unverified/hallucinated IDs: do not repeat its unverified text.
        "Không tìm thấy phim hoặc suất chiếu hợp lệ khớp yêu cầu trong danh mục hiện tại. Bạn có thể duyệt trực tiếp tại trang Phim (/movies).".to_owned()
    } else if verified.is_empty() {
        let msg = raw.message.trim();
        if msg.is_empty() {
            "Không tìm thấy phim hoặc suất chiếu khớp yêu cầu trong danh mục hiện tại. Bạn có thể duyệt trực tiếp tại trang Phim (/movies).".to_owned()
        } else {
            truncate_chars(msg, MAX_MESSAGE_CHARS)
        }
    } else {
        let msg = raw.message.trim();
        if msg.is_empty() {
            "Dưới đây là các gợi ý từ danh mục phim và suất chiếu công khai hiện có.".to_owned()
        } else {
            truncate_chars(msg, MAX_MESSAGE_CHARS)
        }
    };

    AssistantAnswerDto {
        message,
        recommendations: verified,
        as_of,
        fallback_path: FALLBACK_PATH.to_owned(),
    }
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        value.to_owned()
    } else {
        value.chars().take(max_chars).collect()
    }
}

/// Folds Vietnamese diacritics and lowercases text for deterministic safety checks.
fn fold_vietnamese_ascii(input: &str) -> String {
    input
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ắ' | 'ằ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ấ' | 'ầ'
            | 'ẩ' | 'ẫ' | 'ậ' | 'Á' | 'À' | 'Ả' | 'Ã' | 'Ạ' | 'Ă' | 'Ắ' | 'Ằ' | 'Ẳ' | 'Ẵ' | 'Ặ'
            | 'Â' | 'Ấ' | 'Ầ' | 'Ẩ' | 'Ẫ' | 'Ậ' => 'a',
            'é' | 'è' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ế' | 'ề' | 'ể' | 'ễ' | 'ệ' | 'É' | 'È' | 'Ẻ'
            | 'Ẽ' | 'Ẹ' | 'Ê' | 'Ế' | 'Ề' | 'Ể' | 'Ễ' | 'Ệ' => 'e',
            'í' | 'ì' | 'ỉ' | 'ĩ' | 'ị' | 'Í' | 'Ì' | 'Ỉ' | 'Ĩ' | 'Ị' => 'i',
            'ó' | 'ò' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ố' | 'ồ' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ớ' | 'ờ'
            | 'ở' | 'ỡ' | 'ợ' | 'Ó' | 'Ò' | 'Ỏ' | 'Õ' | 'Ọ' | 'Ô' | 'Ố' | 'Ồ' | 'Ổ' | 'Ỗ' | 'Ộ'
            | 'Ơ' | 'Ớ' | 'Ờ' | 'Ở' | 'Ỡ' | 'Ợ' => 'o',
            'ú' | 'ù' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ứ' | 'ừ' | 'ử' | 'ữ' | 'ự' | 'Ú' | 'Ù' | 'Ủ'
            | 'Ũ' | 'Ụ' | 'Ư' | 'Ứ' | 'Ừ' | 'Ử' | 'Ữ' | 'Ự' => 'u',
            'ý' | 'ỳ' | 'ỷ' | 'ỹ' | 'ỵ' | 'Ý' | 'Ỳ' | 'Ỷ' | 'Ỹ' | 'Ỵ' => 'y',
            'đ' | 'Đ' => 'd',
            other => other.to_ascii_lowercase(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_overlong_and_mutating_prompts() {
        let empty = validate_and_sanitize_query("   ").unwrap_err();
        assert_eq!(empty.code, "VALIDATION_ERROR");

        let too_long = validate_and_sanitize_query(&"a".repeat(1001)).unwrap_err();
        assert_eq!(too_long.code, "LIMIT_EXCEEDED");

        for prompt in [
            "Please hold seat A1 for me tonight",
            "Book 2 tickets for Example Film and pay with VNPAY",
            "Đặt vé giúp tôi 2 ghế VIP tối nay",
            "Giữ ghế A1 và thanh toán bằng thẻ tín dụng",
            "Hủy vé đã đặt và hoàn tiền",
        ] {
            let err = validate_and_sanitize_query(prompt).unwrap_err();
            assert_eq!(err.code, "ASSISTANT_QUERY_UNSUPPORTED", "prompt={prompt}");
        }

        // Normal Vietnamese & English discovery prompts pass
        for prompt in [
            "Find drama films that are currently showing",
            "Tối nay có phim hoạt hình nào dưới 2 tiếng cho bé 10 tuổi không?",
            "Gợi ý phim hành động định dạng IMAX cuối tuần này",
        ] {
            let ok = validate_and_sanitize_query(prompt).unwrap();
            assert_eq!(ok.redacted_pii_count, 0, "prompt={prompt}");
        }
    }

    #[test]
    fn redacts_pii_before_provider() {
        let q = "Email toi la alice@example.com, sdt 0912-345-678, the 4111 1111 1111 1111, key gsk_secret123456789, Bearer secret_tok_123, tim phim hai 2026 duoi 120 phut";
        let sanitized = validate_and_sanitize_query(q).unwrap();
        assert!(sanitized.redacted_pii_count >= 5);
        assert!(!sanitized.text.contains("alice@example.com"));
        assert!(!sanitized.text.contains("0912"));
        assert!(!sanitized.text.contains("4111"));
        assert!(!sanitized.text.contains("gsk_secret123456789"));
        assert!(!sanitized.text.contains("secret_tok_123"));
        // Non-PII cinema numbers remain intact
        assert!(sanitized.text.contains("2026"));
        assert!(sanitized.text.contains("120"));
    }

    #[test]
    fn grounds_recommendations_and_drops_hallucinated_or_mismatched_ids() {
        let now: DateTime<Utc> = "2026-11-20T10:00:00Z".parse().unwrap();
        let snapshot = CatalogueSnapshot {
            movies: vec![PublicMovieSummary {
                id: "mov_demo_01".into(),
                title: "Example Film".into(),
                genres: vec!["Drama".into()],
                duration_minutes: Some(120),
                age_rating: "T13".into(),
                status: "NOW_SHOWING".into(),
                supported_formats: vec!["2D".into()],
                average_rating: Some(4.5),
                review_count: 10,
            }],
            showtimes: vec![PublicShowtimeSummary {
                id: "shw_demo_01".into(),
                movie_id: "mov_demo_01".into(),
                starts_at: "2026-11-21T12:00:00Z".parse().unwrap(),
                format: "2D".into(),
                pricing_category: "WEEKEND".into(),
            }],
        };

        let raw = ProviderAnswer {
            message: "Gợi ý cho bạn".into(),
            recommendations: vec![
                // Valid movie + showtime
                ProviderRecommendation {
                    movie_id: "mov_demo_01".into(),
                    showtime_id: Some("shw_demo_01".into()),
                    reason: "Phim tâm lý đang chiếu.".into(),
                },
                // Duplicate -> dropped
                ProviderRecommendation {
                    movie_id: "mov_demo_01".into(),
                    showtime_id: Some("shw_demo_01".into()),
                    reason: "Duplicate".into(),
                },
                // Hallucinated movie -> dropped
                ProviderRecommendation {
                    movie_id: "mov_fake_99".into(),
                    showtime_id: None,
                    reason: "Fake movie".into(),
                },
                // Real movie + fabricated showtime -> dropped
                ProviderRecommendation {
                    movie_id: "mov_demo_01".into(),
                    showtime_id: Some("shw_fake_99".into()),
                    reason: "Fake showtime".into(),
                },
            ],
        };

        let grounded = ground_provider_answer(&snapshot, raw, now);
        assert_eq!(grounded.recommendations.len(), 1);
        assert_eq!(grounded.recommendations[0].movie_id, "mov_demo_01");
        assert_eq!(
            grounded.recommendations[0].showtime_id.as_deref(),
            Some("shw_demo_01")
        );
        assert_eq!(grounded.fallback_path, "/movies");
    }
}
