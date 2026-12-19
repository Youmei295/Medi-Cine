use std::collections::HashSet;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};

use crate::{
    domain::pricing::{MAX_MONEY_VND, MIN_MONEY_VND, SeatType},
    http::{
        request_id::is_valid_opaque_id,
        v1_error::{ApiError, ErrorDetail},
    },
};

pub const MAX_PERCENTAGE_BPS: i64 = 10_000;
pub const MAX_PROMO_CODE_LEN: usize = 40;
pub const MAX_PROMO_NAME_LEN: usize = 100;
pub const MAX_PROMO_SCOPE_IDS: usize = 100;

/// OpenAPI `Promotion.discountType` enum (`FIXED_AMOUNT`, `PERCENTAGE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DiscountType {
    FixedAmount,
    Percentage,
}

impl DiscountType {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "FIXED_AMOUNT" => Some(Self::FixedAmount),
            "PERCENTAGE" => Some(Self::Percentage),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::FixedAmount => "FIXED_AMOUNT",
            Self::Percentage => "PERCENTAGE",
        }
    }
}

/// OpenAPI `PromotionConditions` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PromotionConditions {
    pub minimum_subtotal: i64,
    pub movie_ids: Vec<String>,
    pub showtime_ids: Vec<String>,
    pub seat_types: Vec<SeatType>,
}

/// OpenAPI `Promotion` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromotionDto {
    pub id: String,
    pub version: i32,
    pub code: String,
    pub name: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub active: bool,
    pub conditions: PromotionConditions,
    pub discount_type: DiscountType,
    pub value: i64,
    pub max_discount: Option<i64>,
}

/// OpenAPI `PromotionInput` schema.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PromotionInput {
    pub code: String,
    pub name: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub active: bool,
    pub conditions: PromotionConditions,
    pub discount_type: DiscountType,
    pub value: i64,
    pub max_discount: Option<i64>,
}

/// OpenAPI `PromotionUpdate` schema (`expectedVersion` + at least one mutable field).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PromotionUpdate {
    pub expected_version: i32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub code: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub name: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub starts_at: Option<DateTime<Utc>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub ends_at: Option<DateTime<Utc>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub active: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub conditions: Option<PromotionConditions>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub discount_type: Option<DiscountType>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_some_non_null"
    )]
    pub value: Option<i64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub max_discount: Option<Option<i64>>,
}

impl PromotionUpdate {
    pub fn has_mutable_field(&self) -> bool {
        self.code.is_some()
            || self.name.is_some()
            || self.starts_at.is_some()
            || self.ends_at.is_some()
            || self.active.is_some()
            || self.conditions.is_some()
            || self.discount_type.is_some()
            || self.value.is_some()
            || self.max_discount.is_some()
    }
}

fn deserialize_some_non_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<i64>>, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Some(Option::<i64>::deserialize(deserializer)?))
}

pub fn is_valid_promotion_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= MAX_PROMO_CODE_LEN
        && code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

pub fn validate_promotion_state(input: &PromotionInput) -> Result<(), ApiError> {
    let mut details = Vec::new();

    if !is_valid_promotion_code(&input.code) {
        details.push(ErrorDetail::new(
            "code",
            "must be 1 to 40 characters matching ^[A-Z0-9_-]+$",
        ));
    }

    let trimmed_name = input.name.trim();
    if trimmed_name.is_empty() || input.name.chars().count() > MAX_PROMO_NAME_LEN {
        details.push(ErrorDetail::new(
            "name",
            format!("must be between 1 and {MAX_PROMO_NAME_LEN} characters"),
        ));
    }

    if input.starts_at >= input.ends_at {
        details.push(ErrorDetail::new(
            "endsAt",
            "endsAt must be strictly after startsAt",
        ));
    }

    match input.discount_type {
        DiscountType::FixedAmount => {
            if input.value < MIN_MONEY_VND || input.value > MAX_MONEY_VND {
                details.push(ErrorDetail::new(
                    "value",
                    format!(
                        "FIXED_AMOUNT value must be between {MIN_MONEY_VND} and {MAX_MONEY_VND}"
                    ),
                ));
            }
            if let Some(max) = input.max_discount
                && !(0..=MAX_MONEY_VND).contains(&max)
            {
                details.push(ErrorDetail::new(
                    "maxDiscount",
                    format!("must be between 0 and {MAX_MONEY_VND}"),
                ));
            }
        }
        DiscountType::Percentage => {
            if !(1..=MAX_PERCENTAGE_BPS).contains(&input.value) {
                details.push(ErrorDetail::new(
                    "value",
                    "PERCENTAGE value must be 1 through 10000 basis points",
                ));
            }
            match input.max_discount {
                None => details.push(ErrorDetail::new(
                    "maxDiscount",
                    "PERCENTAGE promotions require a non-null maxDiscount",
                )),
                Some(max) if !(MIN_MONEY_VND..=MAX_MONEY_VND).contains(&max) => {
                    details.push(ErrorDetail::new(
                        "maxDiscount",
                        format!("must be between {MIN_MONEY_VND} and {MAX_MONEY_VND}"),
                    ));
                }
                Some(_) => {}
            }
        }
    }

    validate_conditions(&input.conditions, &mut details);

    if !details.is_empty() {
        return Err(ApiError::validation_error(
            "Promotion failed validation",
            details,
        ));
    }

    Ok(())
}

fn validate_conditions(cond: &PromotionConditions, details: &mut Vec<ErrorDetail>) {
    if !(0..=MAX_MONEY_VND).contains(&cond.minimum_subtotal) {
        details.push(ErrorDetail::new(
            "conditions.minimumSubtotal",
            format!("must be between 0 and {MAX_MONEY_VND}"),
        ));
    }

    validate_id_list("conditions.movieIds", &cond.movie_ids, details);
    validate_id_list("conditions.showtimeIds", &cond.showtime_ids, details);

    if cond.seat_types.len() > 3 {
        details.push(ErrorDetail::new(
            "conditions.seatTypes",
            "must contain at most 3 seat types",
        ));
    } else {
        let unique: HashSet<SeatType> = cond.seat_types.iter().copied().collect();
        if unique.len() != cond.seat_types.len() {
            details.push(ErrorDetail::new(
                "conditions.seatTypes",
                "must not contain duplicate seat types",
            ));
        }
    }
}

fn validate_id_list(field: &str, ids: &[String], details: &mut Vec<ErrorDetail>) {
    if ids.len() > MAX_PROMO_SCOPE_IDS {
        details.push(ErrorDetail::new(
            field,
            format!("must contain at most {MAX_PROMO_SCOPE_IDS} items"),
        ));
        return;
    }
    let mut seen = HashSet::with_capacity(ids.len());
    for id in ids {
        if !is_valid_opaque_id(id) {
            details.push(ErrorDetail::new(field, "contains an invalid opaque ID"));
            return;
        }
        if !seen.insert(id.as_str()) {
            details.push(ErrorDetail::new(field, "must not contain duplicate IDs"));
            return;
        }
    }
}

pub fn apply_promotion_patch(
    existing: &PromotionDto,
    patch: &PromotionUpdate,
) -> Result<PromotionInput, ApiError> {
    if patch.expected_version < 1 {
        return Err(ApiError::validation_error(
            "Promotion update failed validation",
            vec![ErrorDetail::new("expectedVersion", "must be >= 1")],
        ));
    }
    if !patch.has_mutable_field() {
        return Err(ApiError::validation_error(
            "Promotion update requires expectedVersion and at least one mutable field",
            vec![ErrorDetail::new(
                "body",
                "provide at least one field to update",
            )],
        ));
    }

    let merged = PromotionInput {
        code: patch.code.clone().unwrap_or_else(|| existing.code.clone()),
        name: patch.name.clone().unwrap_or_else(|| existing.name.clone()),
        starts_at: patch.starts_at.unwrap_or(existing.starts_at),
        ends_at: patch.ends_at.unwrap_or(existing.ends_at),
        active: patch.active.unwrap_or(existing.active),
        conditions: patch
            .conditions
            .clone()
            .unwrap_or_else(|| existing.conditions.clone()),
        discount_type: patch.discount_type.unwrap_or(existing.discount_type),
        value: patch.value.unwrap_or(existing.value),
        max_discount: match patch.max_discount {
            Some(explicit) => explicit,
            None => existing.max_discount,
        },
    };

    validate_promotion_state(&merged)?;
    Ok(merged)
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    fn sample_fixed_promo() -> PromotionInput {
        PromotionInput {
            code: "FIXED20K".to_owned(),
            name: "Save 20,000 VND".to_owned(),
            starts_at: Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap(),
            ends_at: Utc.with_ymd_and_hms(2026, 12, 31, 23, 59, 59).unwrap(),
            active: true,
            conditions: PromotionConditions {
                minimum_subtotal: 100_000,
                movie_ids: vec![],
                showtime_ids: vec![],
                seat_types: vec![SeatType::Regular],
            },
            discount_type: DiscountType::FixedAmount,
            value: 20_000,
            max_discount: None,
        }
    }

    #[test]
    fn promotion_validation_enforces_dates_code_and_percentage_rules() {
        let valid = sample_fixed_promo();
        assert!(validate_promotion_state(&valid).is_ok());

        // Lowercase code rejected
        let mut lower = valid.clone();
        lower.code = "save10".to_owned();
        assert!(validate_promotion_state(&lower).is_err());

        // Inverted date range rejected
        let mut bad_dates = valid.clone();
        bad_dates.ends_at = bad_dates.starts_at;
        assert!(validate_promotion_state(&bad_dates).is_err());

        // Percentage without maxDiscount rejected
        let mut pct_no_cap = valid.clone();
        pct_no_cap.discount_type = DiscountType::Percentage;
        pct_no_cap.value = 1_500;
        pct_no_cap.max_discount = None;
        assert!(validate_promotion_state(&pct_no_cap).is_err());

        // Percentage > 10000 bps rejected
        let mut pct_over = pct_no_cap.clone();
        pct_over.value = 10_001;
        pct_over.max_discount = Some(50_000);
        assert!(validate_promotion_state(&pct_over).is_err());

        // Valid percentage
        let mut pct_ok = pct_no_cap;
        pct_ok.max_discount = Some(50_000);
        assert!(validate_promotion_state(&pct_ok).is_ok());
    }

    #[test]
    fn promotion_update_distinguishes_omitted_vs_null_max_discount_and_rejects_null_non_nullable() {
        let omitted: PromotionUpdate =
            serde_json::from_str(r#"{"expectedVersion":1,"active":true}"#).unwrap();
        let explicit_null: PromotionUpdate =
            serde_json::from_str(r#"{"expectedVersion":1,"active":true,"maxDiscount":null}"#)
                .unwrap();

        assert_eq!(omitted.max_discount, None);
        assert_eq!(explicit_null.max_discount, Some(None));
        assert_ne!(
            serde_json::to_vec(&omitted).unwrap(),
            serde_json::to_vec(&explicit_null).unwrap()
        );

        assert!(
            serde_json::from_str::<PromotionUpdate>(
                r#"{"expectedVersion":1,"code":null,"active":false}"#
            )
            .is_err()
        );
        assert!(
            serde_json::from_str::<PromotionUpdate>(r#"{"expectedVersion":1,"name":null}"#)
                .is_err()
        );
    }
}
