use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::domain::tickets::TicketStatus;

/// Upcoming showtime reminder horizon (24 hours before `startsAt`).
pub const REMINDER_HORIZON_HOURS: i64 = 24;

/// OpenAPI `Notification.type` enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NotificationType {
    BookingConfirmed,
    PaymentUpdate,
    ETicket,
    ShowtimeReminder,
    Promotion,
    ShowtimeCancelled,
}

impl NotificationType {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "BOOKING_CONFIRMED" => Some(Self::BookingConfirmed),
            "PAYMENT_UPDATE" => Some(Self::PaymentUpdate),
            "E_TICKET" => Some(Self::ETicket),
            "SHOWTIME_REMINDER" => Some(Self::ShowtimeReminder),
            "PROMOTION" => Some(Self::Promotion),
            "SHOWTIME_CANCELLED" => Some(Self::ShowtimeCancelled),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::BookingConfirmed => "BOOKING_CONFIRMED",
            Self::PaymentUpdate => "PAYMENT_UPDATE",
            Self::ETicket => "E_TICKET",
            Self::ShowtimeReminder => "SHOWTIME_REMINDER",
            Self::Promotion => "PROMOTION",
            Self::ShowtimeCancelled => "SHOWTIME_CANCELLED",
        }
    }
}

/// OpenAPI `Notification.relatedType` enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RelatedResourceType {
    Booking,
    Ticket,
    Movie,
    Showtime,
    Promotion,
}

impl RelatedResourceType {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "BOOKING" => Some(Self::Booking),
            "TICKET" => Some(Self::Ticket),
            "MOVIE" => Some(Self::Movie),
            "SHOWTIME" => Some(Self::Showtime),
            "PROMOTION" => Some(Self::Promotion),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Booking => "BOOKING",
            Self::Ticket => "TICKET",
            Self::Movie => "MOVIE",
            Self::Showtime => "SHOWTIME",
            Self::Promotion => "PROMOTION",
        }
    }
}

/// OpenAPI `Notification` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationDto {
    pub id: String,
    #[serde(rename = "type")]
    pub notification_type: NotificationType,
    pub title: String,
    pub summary: String,
    pub created_at: DateTime<Utc>,
    pub read_at: Option<DateTime<Utc>>,
    pub related_type: RelatedResourceType,
    pub related_id: String,
    pub current_booking_status: Option<String>,
    pub current_ticket_status: Option<TicketStatus>,
    pub current_showtime_status: Option<String>,
    pub details: String,
}

/// Input for `JOB-NOTIFICATION` durable inbox creation (deduplicated per recipient + event).
#[derive(Debug, Clone)]
pub struct CreateNotificationCommand {
    pub user_id: i64,
    pub notification_type: NotificationType,
    pub title: String,
    pub summary: String,
    pub details: String,
    pub related_type: RelatedResourceType,
    pub related_internal_id: i64,
    pub related_public_id: String,
}

/// Determines whether a ticket/showtime is eligible for a `SHOWTIME_REMINDER` (`JOB-REMINDER`).
/// Suppresses stale reminders after cancellation, expiry, or ticket use.
pub fn is_reminder_eligible(
    booking_status: &str,
    ticket_status: TicketStatus,
    showtime_status: &str,
    starts_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> bool {
    booking_status == "SUCCESS"
        && ticket_status == TicketStatus::Unused
        && showtime_status == "ACTIVE"
        && now < starts_at
        && starts_at - now <= Duration::hours(REMINDER_HORIZON_HOURS)
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    #[test]
    fn reminder_eligibility_suppresses_cancelled_used_expired_and_past() {
        let starts_at = Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap();
        let two_hours_before = starts_at - Duration::hours(2);

        // Eligible
        assert!(is_reminder_eligible(
            "SUCCESS",
            TicketStatus::Unused,
            "ACTIVE",
            starts_at,
            two_hours_before
        ));

        // Used ticket suppressed
        assert!(!is_reminder_eligible(
            "SUCCESS",
            TicketStatus::Used,
            "ACTIVE",
            starts_at,
            two_hours_before
        ));

        // Cancelled showtime suppressed
        assert!(!is_reminder_eligible(
            "SUCCESS",
            TicketStatus::Unused,
            "CANCELLED",
            starts_at,
            two_hours_before
        ));

        // Expired booking suppressed
        assert!(!is_reminder_eligible(
            "EXPIRED",
            TicketStatus::Unused,
            "ACTIVE",
            starts_at,
            two_hours_before
        ));

        // Already started suppressed
        assert!(!is_reminder_eligible(
            "SUCCESS",
            TicketStatus::Unused,
            "ACTIVE",
            starts_at,
            starts_at
        ));
    }
}
