use std::collections::BTreeMap;

use chrono::{DateTime, Duration, FixedOffset, Utc};
use serde::{Deserialize, Serialize};

use crate::http::v1_error::ApiError;

pub const MAX_REPORT_RANGE_DAYS: i64 = 366;
const HO_CHI_MINH_OFFSET_SECS: i32 = 7 * 3600;

/// OpenAPI `Report.groupBy` enum (`DAY`, `MOVIE`, `ROOM`, `SHOWTIME`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReportGroupBy {
    #[default]
    Day,
    Movie,
    Room,
    Showtime,
}

impl ReportGroupBy {
    pub fn parse_query(value: &str) -> Option<Self> {
        match value {
            "DAY" => Some(Self::Day),
            "MOVIE" => Some(Self::Movie),
            "ROOM" => Some(Self::Room),
            "SHOWTIME" => Some(Self::Showtime),
            _ => None,
        }
    }
}

/// OpenAPI `ReportRow` schema.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportRowDto {
    pub group_id: String,
    pub revenue: i64,
    pub tickets_sold: i32,
    pub sold_seats: i32,
    pub admissions: i32,
    pub capacity: i32,
    pub occupancy_percent: f64,
    pub admission_percent: f64,
    pub collected_amount: i64,
    pub refunded_amount: i64,
    pub pending_amount: i64,
    pub pending_refund_amount: i64,
}

/// OpenAPI `Report` schema returned by both `getDashboard` and `getReport`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportDto {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub group_by: ReportGroupBy,
    pub currency: String,
    pub as_of: DateTime<Utc>,
    pub revenue: i64,
    pub tickets_sold: i32,
    pub active_showtimes: i32,
    pub sold_seats: i32,
    pub admissions: i32,
    pub capacity: i32,
    pub occupancy_percent: f64,
    pub admission_percent: f64,
    pub rows: Vec<ReportRowDto>,
    pub collected_amount: i64,
    pub refunded_amount: i64,
    pub pending_amount: i64,
    pub pending_refund_amount: i64,
}

/// Per-showtime authoritative cohort slice assembled from `showtimes`, `bookings`, `payments`,
/// `refunds`, `booking_items`, and `tickets`/`ticket_scans`.
#[derive(Debug, Clone)]
pub struct ShowtimeCohortMetrics {
    pub showtime_id: String,
    pub movie_id: String,
    pub room_id: String,
    pub starts_at: DateTime<Utc>,
    pub status: String,
    pub capacity_snapshot: i32,
    pub revenue: i64,
    pub tickets_sold: i32,
    pub sold_seats: i32,
    pub admissions: i32,
    pub collected_amount: i64,
    pub refunded_amount: i64,
    pub pending_amount: i64,
    pub pending_refund_amount: i64,
}

/// Validates the `[from, to)` report window: `from < to` and range `<= 366` days.
pub fn validate_report_range(from: DateTime<Utc>, to: DateTime<Utc>) -> Result<(), ApiError> {
    if from >= to {
        return Err(ApiError::invalid_query("from must be strictly before to"));
    }
    if to - from > Duration::days(MAX_REPORT_RANGE_DAYS) {
        return Err(ApiError::invalid_query(format!(
            "Report range cannot exceed {MAX_REPORT_RANGE_DAYS} days"
        )));
    }
    Ok(())
}

/// Computes percentage rounded half-up to 2 decimal places (`capacity == 0` -> `0.0`).
pub fn percent_2dp(numerator: i32, capacity: i32) -> f64 {
    if capacity <= 0 || numerator <= 0 {
        return 0.0;
    }
    let ratio = (f64::from(numerator) * 100.0) / f64::from(capacity);
    let rounded = (ratio * 100.0 + 0.5).floor() / 100.0;
    rounded.min(100.0)
}

/// Formats a UTC showtime instant as `YYYY-MM-DD` in `Asia/Ho_Chi_Minh` (`UTC+7`).
pub fn ho_chi_minh_date_key(ts: DateTime<Utc>) -> String {
    let tz = FixedOffset::east_opt(HO_CHI_MINH_OFFSET_SECS).expect("UTC+7 offset is valid");
    ts.with_timezone(&tz).format("%Y-%m-%d").to_string()
}

/// Aggregates authoritative showtime-cohort metrics into a `ReportDto`.
pub fn aggregate_cohort_report(
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    group_by: ReportGroupBy,
    as_of: DateTime<Utc>,
    showtimes: &[ShowtimeCohortMetrics],
) -> ReportDto {
    #[derive(Default)]
    struct Bucket {
        revenue: i64,
        tickets_sold: i32,
        sold_seats: i32,
        admissions: i32,
        capacity: i32,
        collected_amount: i64,
        refunded_amount: i64,
        pending_amount: i64,
        pending_refund_amount: i64,
    }

    let mut total = Bucket::default();
    let mut active_showtimes = 0i32;
    let mut groups: BTreeMap<String, Bucket> = BTreeMap::new();

    for st in showtimes {
        if st.status == "DRAFT" {
            continue;
        }
        if st.status == "ACTIVE" {
            active_showtimes += 1;
        }

        let group_id = match group_by {
            ReportGroupBy::Day => ho_chi_minh_date_key(st.starts_at),
            ReportGroupBy::Movie => st.movie_id.clone(),
            ReportGroupBy::Room => st.room_id.clone(),
            ReportGroupBy::Showtime => st.showtime_id.clone(),
        };

        let cap = st.capacity_snapshot.max(0);
        total.revenue += st.revenue;
        total.tickets_sold += st.tickets_sold;
        total.sold_seats += st.sold_seats;
        total.admissions += st.admissions;
        total.capacity += cap;
        total.collected_amount += st.collected_amount;
        total.refunded_amount += st.refunded_amount;
        total.pending_amount += st.pending_amount;
        total.pending_refund_amount += st.pending_refund_amount;

        let bucket = groups.entry(group_id).or_default();
        bucket.revenue += st.revenue;
        bucket.tickets_sold += st.tickets_sold;
        bucket.sold_seats += st.sold_seats;
        bucket.admissions += st.admissions;
        bucket.capacity += cap;
        bucket.collected_amount += st.collected_amount;
        bucket.refunded_amount += st.refunded_amount;
        bucket.pending_amount += st.pending_amount;
        bucket.pending_refund_amount += st.pending_refund_amount;
    }

    let rows = groups
        .into_iter()
        .map(|(group_id, b)| ReportRowDto {
            group_id,
            revenue: b.revenue,
            tickets_sold: b.tickets_sold,
            sold_seats: b.sold_seats,
            admissions: b.admissions,
            capacity: b.capacity,
            occupancy_percent: percent_2dp(b.sold_seats, b.capacity),
            admission_percent: percent_2dp(b.admissions, b.capacity),
            collected_amount: b.collected_amount,
            refunded_amount: b.refunded_amount,
            pending_amount: b.pending_amount,
            pending_refund_amount: b.pending_refund_amount,
        })
        .collect();

    ReportDto {
        from,
        to,
        group_by,
        currency: "VND".to_owned(),
        as_of,
        revenue: total.revenue,
        tickets_sold: total.tickets_sold,
        active_showtimes,
        sold_seats: total.sold_seats,
        admissions: total.admissions,
        capacity: total.capacity,
        occupancy_percent: percent_2dp(total.sold_seats, total.capacity),
        admission_percent: percent_2dp(total.admissions, total.capacity),
        rows,
        collected_amount: total.collected_amount,
        refunded_amount: total.refunded_amount,
        pending_amount: total.pending_amount,
        pending_refund_amount: total.pending_refund_amount,
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    #[test]
    fn empty_cohort_returns_all_zeros_without_divide_by_zero() {
        let from = Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap();
        let to = Utc.with_ymd_and_hms(2026, 12, 2, 0, 0, 0).unwrap();
        let report = aggregate_cohort_report(from, to, ReportGroupBy::Day, to, &[]);
        assert_eq!(report.revenue, 0);
        assert_eq!(report.capacity, 0);
        assert_eq!(report.occupancy_percent, 0.0);
        assert_eq!(report.admission_percent, 0.0);
        assert!(report.rows.is_empty());
    }

    #[test]
    fn percent_rounding_and_finance_separation() {
        // 1 / 3 = 33.333... -> 33.33
        assert_eq!(percent_2dp(1, 3), 33.33);
        // 2 / 3 = 66.666... -> 66.67
        assert_eq!(percent_2dp(2, 3), 66.67);

        let from = Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap();
        let to = Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap();
        // 2026-12-01T18:00:00Z is 2026-12-02 in Asia/Ho_Chi_Minh (+07:00)
        let st = ShowtimeCohortMetrics {
            showtime_id: "shw_01".to_owned(),
            movie_id: "mov_01".to_owned(),
            room_id: "rm_01".to_owned(),
            starts_at: Utc.with_ymd_and_hms(2026, 12, 1, 18, 0, 0).unwrap(),
            status: "ACTIVE".to_owned(),
            capacity_snapshot: 20,
            revenue: 130_000,
            tickets_sold: 2,
            sold_seats: 2,
            admissions: 1,
            collected_amount: 230_000,
            refunded_amount: 0,
            pending_amount: 65_000,
            pending_refund_amount: 100_000,
        };
        let report = aggregate_cohort_report(from, to, ReportGroupBy::Day, to, &[st]);
        assert_eq!(report.rows.len(), 1);
        assert_eq!(report.rows[0].group_id, "2026-12-02");
        assert_eq!(report.occupancy_percent, 10.0);
        assert_eq!(report.admission_percent, 5.0);
        assert_eq!(report.collected_amount, 230_000);
        assert_eq!(report.pending_refund_amount, 100_000);
        assert_eq!(report.pending_amount, 65_000);
    }
}
