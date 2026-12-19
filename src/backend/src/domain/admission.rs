use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::domain::tickets::TicketStatus;

/// Approved admission window per Q-02 and API_GUIDE:
/// `[startsAt - 30 minutes, startsAt + 15 minutes)` with zero extra tolerance.
pub const ADMISSION_WINDOW_BEFORE_MINUTES: i64 = 30;
pub const ADMISSION_WINDOW_AFTER_MINUTES: i64 = 15;

/// OpenAPI `AdmissionPreview.result` enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AdmissionPreviewResult {
    Valid,
    Used,
    Invalid,
}

/// OpenAPI `AdmissionPreview.reason` enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AdmissionReason {
    None,
    NotFound,
    Unpaid,
    WrongShowtime,
    ShowtimeCancelled,
    OutsideWindow,
    TicketCancelled,
    AlreadyUsed,
}

impl AdmissionReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "NONE",
            Self::NotFound => "NOT_FOUND",
            Self::Unpaid => "UNPAID",
            Self::WrongShowtime => "WRONG_SHOWTIME",
            Self::ShowtimeCancelled => "SHOWTIME_CANCELLED",
            Self::OutsideWindow => "OUTSIDE_WINDOW",
            Self::TicketCancelled => "TICKET_CANCELLED",
            Self::AlreadyUsed => "ALREADY_USED",
        }
    }
}

/// OpenAPI `TicketLookup` schema (minimum metadata, no QR or private payment/account data).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketLookupDto {
    pub ticket_id: String,
    pub movie_title: String,
    pub room_name: String,
    pub showtime_id: String,
    pub starts_at: DateTime<Utc>,
    pub seat_label: String,
    pub status: TicketStatus,
}

/// OpenAPI `AdmissionPreview` schema (read-only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdmissionPreviewDto {
    pub result: AdmissionPreviewResult,
    pub reason: AdmissionReason,
    pub ticket: Option<TicketLookupDto>,
    pub server_time: DateTime<Utc>,
    pub used_at: Option<DateTime<Utc>>,
}

/// OpenAPI `Admission` schema returned on `201 Created` or idempotent `200 OK`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdmissionDto {
    pub id: String,
    pub attempt_id: String,
    pub ticket_id: String,
    pub showtime_id: String,
    pub status: String,
    pub recorded_at: DateTime<Utc>,
    pub staff_id: String,
}

/// OpenAPI `StaffShowtime` schema returned by `listAdmissionShowtimes`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowtimeDto {
    pub id: String,
    pub version: i32,
    pub ends_at: DateTime<Utc>,
    pub cleaning_minutes: i32,
    pub occupied_until: DateTime<Utc>,
    pub format: String,
    pub layout_version: i32,
    pub cancellation_status: String,
    pub movie_id: String,
    pub movie_title: String,
    pub room_id: String,
    pub room_name: String,
    pub starts_at: DateTime<Utc>,
    pub pricing_category: String,
    pub status: String,
}

/// Authoritative ticket + booking + payment + showtime snapshot evaluated at preview/confirm time.
#[derive(Debug, Clone)]
pub struct TicketEligibilityContext {
    pub ticket_lookup: TicketLookupDto,
    pub used_at: Option<DateTime<Utc>>,
    pub booking_paid_verified: bool,
    pub showtime_status: String,
    pub showtime_cancellation_status: String,
}

/// Returns true iff `server_time` is inside `[starts_at - 30 min, starts_at + 15 min)`.
pub fn is_within_admission_window(starts_at: DateTime<Utc>, server_time: DateTime<Utc>) -> bool {
    let lower = starts_at - Duration::minutes(ADMISSION_WINDOW_BEFORE_MINUTES);
    let upper = starts_at + Duration::minutes(ADMISSION_WINDOW_AFTER_MINUTES);
    server_time >= lower && server_time < upper
}

/// Evaluates admission eligibility using the exact server clock and authoritative state.
/// Shared by both `previewAdmission` (read-only) and `confirmAdmission` (transactional guard).
pub fn evaluate_admission(
    ctx: Option<&TicketEligibilityContext>,
    requested_showtime_id: &str,
    server_time: DateTime<Utc>,
) -> AdmissionPreviewDto {
    let Some(ctx) = ctx else {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Invalid,
            reason: AdmissionReason::NotFound,
            ticket: None,
            server_time,
            used_at: None,
        };
    };

    let ticket = Some(ctx.ticket_lookup.clone());

    if ctx.ticket_lookup.status == TicketStatus::Used {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Used,
            reason: AdmissionReason::AlreadyUsed,
            ticket,
            server_time,
            used_at: ctx.used_at,
        };
    }

    if ctx.ticket_lookup.status == TicketStatus::Cancelled {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Invalid,
            reason: AdmissionReason::TicketCancelled,
            ticket,
            server_time,
            used_at: ctx.used_at,
        };
    }

    if !ctx.booking_paid_verified {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Invalid,
            reason: AdmissionReason::Unpaid,
            ticket,
            server_time,
            used_at: ctx.used_at,
        };
    }

    if ctx.ticket_lookup.showtime_id != requested_showtime_id {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Invalid,
            reason: AdmissionReason::WrongShowtime,
            ticket,
            server_time,
            used_at: ctx.used_at,
        };
    }

    if ctx.showtime_status == "CANCELLED" || ctx.showtime_cancellation_status != "NONE" {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Invalid,
            reason: AdmissionReason::ShowtimeCancelled,
            ticket,
            server_time,
            used_at: ctx.used_at,
        };
    }

    if !is_within_admission_window(ctx.ticket_lookup.starts_at, server_time) {
        return AdmissionPreviewDto {
            result: AdmissionPreviewResult::Invalid,
            reason: AdmissionReason::OutsideWindow,
            ticket,
            server_time,
            used_at: ctx.used_at,
        };
    }

    AdmissionPreviewDto {
        result: AdmissionPreviewResult::Valid,
        reason: AdmissionReason::None,
        ticket,
        server_time,
        used_at: None,
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    fn sample_ctx(starts_at: DateTime<Utc>) -> TicketEligibilityContext {
        TicketEligibilityContext {
            ticket_lookup: TicketLookupDto {
                ticket_id: "tkt_demo_01".to_owned(),
                movie_title: "Godzilla Trừ Không".to_owned(),
                room_name: "Room A".to_owned(),
                showtime_id: "shw_demo_01".to_owned(),
                starts_at,
                seat_label: "A1".to_owned(),
                status: TicketStatus::Unused,
            },
            used_at: None,
            booking_paid_verified: true,
            showtime_status: "ACTIVE".to_owned(),
            showtime_cancellation_status: "NONE".to_owned(),
        }
    }

    #[test]
    fn admission_window_half_open_boundaries() {
        let starts_at = Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap();

        // 30m 01s before -> outside
        assert!(!is_within_admission_window(
            starts_at,
            starts_at - Duration::minutes(30) - Duration::seconds(1)
        ));
        // Exactly 30m before -> inclusive VALID
        assert!(is_within_admission_window(
            starts_at,
            starts_at - Duration::minutes(30)
        ));
        // 14m 59s after -> VALID
        assert!(is_within_admission_window(
            starts_at,
            starts_at + Duration::minutes(15) - Duration::seconds(1)
        ));
        // Exactly 15m after -> exclusive INVALID
        assert!(!is_within_admission_window(
            starts_at,
            starts_at + Duration::minutes(15)
        ));
    }

    #[test]
    fn evaluate_admission_covers_all_rejection_reasons() {
        let starts_at = Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap();
        let in_window = starts_at - Duration::minutes(10);

        // Missing ticket
        let missing = evaluate_admission(None, "shw_demo_01", in_window);
        assert_eq!(missing.result, AdmissionPreviewResult::Invalid);
        assert_eq!(missing.reason, AdmissionReason::NotFound);

        // Valid
        let ctx = sample_ctx(starts_at);
        let ok = evaluate_admission(Some(&ctx), "shw_demo_01", in_window);
        assert_eq!(ok.result, AdmissionPreviewResult::Valid);
        assert_eq!(ok.reason, AdmissionReason::None);

        // Wrong showtime
        let wrong = evaluate_admission(Some(&ctx), "shw_other_02", in_window);
        assert_eq!(wrong.reason, AdmissionReason::WrongShowtime);

        // Cancelled showtime
        let mut cancelled_show = sample_ctx(starts_at);
        cancelled_show.showtime_status = "CANCELLED".to_owned();
        cancelled_show.showtime_cancellation_status = "COMPLETED".to_owned();
        assert_eq!(
            evaluate_admission(Some(&cancelled_show), "shw_demo_01", in_window).reason,
            AdmissionReason::ShowtimeCancelled
        );

        // Cancelled ticket
        let mut cancelled_ticket = sample_ctx(starts_at);
        cancelled_ticket.ticket_lookup.status = TicketStatus::Cancelled;
        assert_eq!(
            evaluate_admission(Some(&cancelled_ticket), "shw_demo_01", in_window).reason,
            AdmissionReason::TicketCancelled
        );

        // Used ticket
        let mut used_ticket = sample_ctx(starts_at);
        used_ticket.ticket_lookup.status = TicketStatus::Used;
        used_ticket.used_at = Some(in_window - Duration::minutes(2));
        let used = evaluate_admission(Some(&used_ticket), "shw_demo_01", in_window);
        assert_eq!(used.result, AdmissionPreviewResult::Used);
        assert_eq!(used.reason, AdmissionReason::AlreadyUsed);
        assert_eq!(used.used_at, used_ticket.used_at);
    }
}
