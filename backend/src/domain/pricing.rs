use serde::{Deserialize, Serialize};

use crate::http::v1_error::{ApiError, ErrorDetail};

pub const MIN_MONEY_VND: i64 = 1;
pub const MAX_MONEY_VND: i64 = 9_000_000_000_000;

/// OpenAPI `SeatType` enum (`REGULAR`, `VIP`, `SWEETBOX`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SeatType {
    Regular,
    Vip,
    Sweetbox,
}

impl SeatType {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "REGULAR" => Some(Self::Regular),
            "VIP" => Some(Self::Vip),
            "SWEETBOX" => Some(Self::Sweetbox),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Regular => "REGULAR",
            Self::Vip => "VIP",
            Self::Sweetbox => "SWEETBOX",
        }
    }
}

/// OpenAPI `Category` enum (`WEEKDAY`, `WEEKEND`, `EARLY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PricingCategory {
    Weekday,
    Weekend,
    Early,
}

impl PricingCategory {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "WEEKDAY" => Some(Self::Weekday),
            "WEEKEND" => Some(Self::Weekend),
            "EARLY" => Some(Self::Early),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Weekday => "WEEKDAY",
            Self::Weekend => "WEEKEND",
            Self::Early => "EARLY",
        }
    }
}

/// OpenAPI `PriceRule` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceRuleDto {
    pub id: String,
    pub version: i32,
    pub seat_type: SeatType,
    pub category: PricingCategory,
    pub amount: i64,
    pub currency: String,
}

/// OpenAPI `PriceRuleInput` schema.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PriceRuleInput {
    pub seat_type: SeatType,
    pub category: PricingCategory,
    pub amount: i64,
    pub currency: String,
}

/// OpenAPI `PriceRuleUpdate` schema (`expectedVersion` + `amount` required).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PriceRuleUpdate {
    pub expected_version: i32,
    pub amount: i64,
}

pub fn validate_price_rule_input(input: &PriceRuleInput) -> Result<(), ApiError> {
    let mut details = Vec::new();
    if input.amount < MIN_MONEY_VND || input.amount > MAX_MONEY_VND {
        details.push(ErrorDetail::new(
            "amount",
            format!("must be an integer between {MIN_MONEY_VND} and {MAX_MONEY_VND}"),
        ));
    }
    if input.currency != "VND" {
        details.push(ErrorDetail::new("currency", "must be VND"));
    }
    if !details.is_empty() {
        return Err(ApiError::validation_error(
            "Price rule input failed validation",
            details,
        ));
    }
    Ok(())
}

pub fn validate_price_rule_update(input: &PriceRuleUpdate) -> Result<(), ApiError> {
    let mut details = Vec::new();
    if input.expected_version < 1 {
        details.push(ErrorDetail::new("expectedVersion", "must be >= 1"));
    }
    if input.amount < MIN_MONEY_VND || input.amount > MAX_MONEY_VND {
        details.push(ErrorDetail::new(
            "amount",
            format!("must be an integer between {MIN_MONEY_VND} and {MAX_MONEY_VND}"),
        ));
    }
    if !details.is_empty() {
        return Err(ApiError::validation_error(
            "Price rule update failed validation",
            details,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn price_rule_amount_and_currency_validation() {
        let valid = PriceRuleInput {
            seat_type: SeatType::Regular,
            category: PricingCategory::Weekday,
            amount: 75_000,
            currency: "VND".to_owned(),
        };
        assert!(validate_price_rule_input(&valid).is_ok());

        let zero = PriceRuleInput {
            amount: 0,
            ..valid.clone()
        };
        assert!(validate_price_rule_input(&zero).is_err());

        let negative = PriceRuleInput {
            amount: -10_000,
            ..valid.clone()
        };
        assert!(validate_price_rule_input(&negative).is_err());

        let usd = PriceRuleInput {
            currency: "USD".to_owned(),
            ..valid
        };
        assert!(validate_price_rule_input(&usd).is_err());
    }
}
