use std::sync::{Arc, Mutex};

use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    domain::reports::{
        ReportDto, ReportGroupBy, ShowtimeCohortMetrics, aggregate_cohort_report,
        validate_report_range,
    },
    http::{
        auth::{AdminActor, BoxFuture},
        extract::ValidatedQuery,
        request_id::is_valid_opaque_id,
        v1_error::ApiError,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReportQuery {
    pub from: String,
    pub to: String,
    pub movie_id: Option<String>,
    pub room_id: Option<String>,
    pub showtime_id: Option<String>,
    pub group_by: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ReportFilter {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub movie_id: Option<String>,
    pub room_id: Option<String>,
    pub showtime_id: Option<String>,
    pub group_by: ReportGroupBy,
}

/// Persistence abstraction for UC13 dashboard & reports.
pub trait ReportStore: Send + Sync {
    fn query_cohort_metrics<'a>(
        &'a self,
        filter: &'a ReportFilter,
    ) -> BoxFuture<'a, Result<Vec<ShowtimeCohortMetrics>, ApiError>>;
}

/// PostgreSQL implementation of UC13 querying authoritative showtime-cohort records.
#[derive(Clone)]
pub struct PgReportStore {
    pool: PgPool,
}

impl PgReportStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl ReportStore for PgReportStore {
    fn query_cohort_metrics<'a>(
        &'a self,
        filter: &'a ReportFilter,
    ) -> BoxFuture<'a, Result<Vec<ShowtimeCohortMetrics>, ApiError>> {
        Box::pin(async move {
            let movie_uuid = match &filter.movie_id {
                Some(raw) => match Uuid::parse_str(raw) {
                    Ok(u) => Some(u),
                    Err(_) => return Ok(Vec::new()),
                },
                None => None,
            };
            let room_uuid = match &filter.room_id {
                Some(raw) => match Uuid::parse_str(raw) {
                    Ok(u) => Some(u),
                    Err(_) => return Ok(Vec::new()),
                },
                None => None,
            };
            let showtime_uuid = match &filter.showtime_id {
                Some(raw) => match Uuid::parse_str(raw) {
                    Ok(u) => Some(u),
                    Err(_) => return Ok(Vec::new()),
                },
                None => None,
            };

            // Aggregate each authoritative table once per showtime cohort in [from, to).
            let rows = sqlx::query(
                r#"
                WITH cohort AS (
                    SELECT
                        sh.id,
                        sh.public_id AS showtime_public_id,
                        m.public_id AS movie_public_id,
                        r.public_id AS room_public_id,
                        sh.start_time,
                        sh.status,
                        COALESCE(sh.capacity_snapshot, 0) AS capacity_snapshot
                    FROM showtimes sh
                    JOIN movies m ON m.id = sh.movie_id
                    JOIN rooms r ON r.id = sh.room_id
                    WHERE sh.start_time >= $1
                      AND sh.start_time < $2
                      AND sh.status <> 'DRAFT'
                      AND ($3::uuid IS NULL OR m.public_id = $3)
                      AND ($4::uuid IS NULL OR r.public_id = $4)
                      AND ($5::uuid IS NULL OR sh.public_id = $5)
                ),
                booking_showtime AS (
                    SELECT DISTINCT
                        b.id AS booking_id,
                        b.status AS booking_status,
                        b.total_amount,
                        ss.showtime_id
                    FROM bookings b
                    JOIN booking_items bi ON bi.booking_id = b.id
                    JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                    JOIN cohort c ON c.id = ss.showtime_id
                ),
                revenue_agg AS (
                    SELECT
                        showtime_id,
                        COALESCE(SUM(total_amount) FILTER (WHERE booking_status = 'SUCCESS'), 0)::bigint AS revenue
                    FROM booking_showtime
                    GROUP BY showtime_id
                ),
                payment_agg AS (
                    SELECT
                        bs.showtime_id,
                        COALESCE(SUM(p.amount) FILTER (
                            WHERE p.verification_status = 'VERIFIED' AND p.provider_outcome = 'SUCCESS'
                        ), 0)::bigint AS collected_amount,
                        COALESCE(SUM(p.refunded_amount) FILTER (
                            WHERE p.refund_status = 'REFUNDED'
                        ), 0)::bigint AS refunded_amount,
                        COALESCE(SUM(p.amount) FILTER (
                            WHERE NOT (p.verification_status = 'VERIFIED' AND p.provider_outcome = 'SUCCESS')
                              AND (
                                  p.status = 'PENDING'
                                  OR p.verification_status = 'CONFLICT'
                                  OR p.reconciliation_status IN ('REQUIRED', 'IN_PROGRESS')
                              )
                        ), 0)::bigint AS pending_amount,
                        COALESCE(SUM(p.amount) FILTER (
                            WHERE p.verification_status = 'VERIFIED'
                              AND p.provider_outcome = 'SUCCESS'
                              AND p.refund_status IN ('AWAITING_APPROVAL', 'PENDING')
                        ), 0)::bigint AS pending_refund_amount
                    FROM booking_showtime bs
                    JOIN payments p ON p.booking_id = bs.booking_id
                    GROUP BY bs.showtime_id
                ),
                seat_agg AS (
                    SELECT
                        ss.showtime_id,
                        COUNT(bi.id) FILTER (
                            WHERE b.status = 'SUCCESS' AND bi.status = 'ACTIVE'
                        )::int AS sold_seats,
                        COUNT(DISTINCT t.id) FILTER (
                            WHERE t.status = 'USED'
                        )::int AS admissions
                    FROM cohort c
                    JOIN showtime_seats ss ON ss.showtime_id = c.id
                    LEFT JOIN booking_items bi ON bi.showtime_seat_id = ss.id
                    LEFT JOIN bookings b ON b.id = bi.booking_id
                    LEFT JOIN tickets t ON t.booking_item_id = bi.id
                    GROUP BY ss.showtime_id
                )
                SELECT
                    c.showtime_public_id,
                    c.movie_public_id,
                    c.room_public_id,
                    c.start_time,
                    c.status,
                    c.capacity_snapshot,
                    COALESCE(ra.revenue, 0) AS revenue,
                    COALESCE(sa.sold_seats, 0) AS sold_seats,
                    COALESCE(sa.admissions, 0) AS admissions,
                    COALESCE(pa.collected_amount, 0) AS collected_amount,
                    COALESCE(pa.refunded_amount, 0) AS refunded_amount,
                    COALESCE(pa.pending_amount, 0) AS pending_amount,
                    COALESCE(pa.pending_refund_amount, 0) AS pending_refund_amount
                FROM cohort c
                LEFT JOIN revenue_agg ra ON ra.showtime_id = c.id
                LEFT JOIN payment_agg pa ON pa.showtime_id = c.id
                LEFT JOIN seat_agg sa ON sa.showtime_id = c.id
                ORDER BY c.start_time ASC, c.id ASC
                "#,
            )
            .bind(filter.from)
            .bind(filter.to)
            .bind(movie_uuid)
            .bind(room_uuid)
            .bind(showtime_uuid)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let mut out = Vec::with_capacity(rows.len());
            for row in rows {
                let sold_seats: i32 = row
                    .try_get("sold_seats")
                    .map_err(|_| ApiError::internal("Failed to read sold_seats"))?;
                out.push(ShowtimeCohortMetrics {
                    showtime_id: row
                        .try_get::<Uuid, _>("showtime_public_id")
                        .map_err(|_| ApiError::internal("Failed to read showtime_public_id"))?
                        .to_string(),
                    movie_id: row
                        .try_get::<Uuid, _>("movie_public_id")
                        .map_err(|_| ApiError::internal("Failed to read movie_public_id"))?
                        .to_string(),
                    room_id: row
                        .try_get::<Uuid, _>("room_public_id")
                        .map_err(|_| ApiError::internal("Failed to read room_public_id"))?
                        .to_string(),
                    starts_at: row
                        .try_get("start_time")
                        .map_err(|_| ApiError::internal("Failed to read start_time"))?,
                    status: row
                        .try_get("status")
                        .map_err(|_| ApiError::internal("Failed to read status"))?,
                    capacity_snapshot: row
                        .try_get("capacity_snapshot")
                        .map_err(|_| ApiError::internal("Failed to read capacity_snapshot"))?,
                    revenue: row
                        .try_get("revenue")
                        .map_err(|_| ApiError::internal("Failed to read revenue"))?,
                    tickets_sold: sold_seats,
                    sold_seats,
                    admissions: row
                        .try_get("admissions")
                        .map_err(|_| ApiError::internal("Failed to read admissions"))?,
                    collected_amount: row
                        .try_get("collected_amount")
                        .map_err(|_| ApiError::internal("Failed to read collected_amount"))?,
                    refunded_amount: row
                        .try_get("refunded_amount")
                        .map_err(|_| ApiError::internal("Failed to read refunded_amount"))?,
                    pending_amount: row
                        .try_get("pending_amount")
                        .map_err(|_| ApiError::internal("Failed to read pending_amount"))?,
                    pending_refund_amount: row
                        .try_get("pending_refund_amount")
                        .map_err(|_| ApiError::internal("Failed to read pending_refund_amount"))?,
                });
            }

            Ok(out)
        })
    }
}

/// In-memory store for deterministic UC13 tests (`SC-U13-B01`, `A01`, `A02`, `SC-X-FINANCE-LEDGER`).
#[derive(Debug, Default, Clone)]
pub struct InMemoryReportStore {
    cohorts: Arc<Mutex<Vec<ShowtimeCohortMetrics>>>,
}

impl InMemoryReportStore {
    pub fn new(cohorts: Vec<ShowtimeCohortMetrics>) -> Self {
        Self {
            cohorts: Arc::new(Mutex::new(cohorts)),
        }
    }
}

impl ReportStore for InMemoryReportStore {
    fn query_cohort_metrics<'a>(
        &'a self,
        filter: &'a ReportFilter,
    ) -> BoxFuture<'a, Result<Vec<ShowtimeCohortMetrics>, ApiError>> {
        Box::pin(async move {
            let guard = self
                .cohorts
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let filtered = guard
                .iter()
                .filter(|st| st.starts_at >= filter.from && st.starts_at < filter.to)
                .filter(|st| filter.movie_id.as_ref().is_none_or(|m| &st.movie_id == m))
                .filter(|st| filter.room_id.as_ref().is_none_or(|r| &st.room_id == r))
                .filter(|st| {
                    filter
                        .showtime_id
                        .as_ref()
                        .is_none_or(|s| &st.showtime_id == s)
                })
                .cloned()
                .collect();

            Ok(filtered)
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/dashboard", get(get_dashboard))
        .route("/admin/reports", get(get_report))
}

async fn get_dashboard(
    AdminActor(_actor): AdminActor,
    State(state): State<AppState>,
    ValidatedQuery(query): ValidatedQuery<ReportQuery>,
) -> Result<Json<ReportDto>, ApiError> {
    execute_report(&state, query).await
}

async fn get_report(
    AdminActor(_actor): AdminActor,
    State(state): State<AppState>,
    ValidatedQuery(query): ValidatedQuery<ReportQuery>,
) -> Result<Json<ReportDto>, ApiError> {
    execute_report(&state, query).await
}

async fn execute_report(state: &AppState, query: ReportQuery) -> Result<Json<ReportDto>, ApiError> {
    let from = DateTime::parse_from_rfc3339(&query.from)
        .map_err(|_| ApiError::invalid_query("from must be a valid RFC 3339 timestamp"))?
        .with_timezone(&Utc);
    let to = DateTime::parse_from_rfc3339(&query.to)
        .map_err(|_| ApiError::invalid_query("to must be a valid RFC 3339 timestamp"))?
        .with_timezone(&Utc);
    validate_report_range(from, to)?;

    if let Some(ref id) = query.movie_id
        && !is_valid_opaque_id(id)
    {
        return Err(ApiError::invalid_query("Invalid movieId format"));
    }
    if let Some(ref id) = query.room_id
        && !is_valid_opaque_id(id)
    {
        return Err(ApiError::invalid_query("Invalid roomId format"));
    }
    if let Some(ref id) = query.showtime_id
        && !is_valid_opaque_id(id)
    {
        return Err(ApiError::invalid_query("Invalid showtimeId format"));
    }

    let group_by = match &query.group_by {
        None => ReportGroupBy::Day,
        Some(raw) => ReportGroupBy::parse_query(raw).ok_or_else(|| {
            ApiError::invalid_query("groupBy must be DAY, MOVIE, ROOM, or SHOWTIME")
        })?,
    };

    let filter = ReportFilter {
        from,
        to,
        movie_id: query.movie_id,
        room_id: query.room_id,
        showtime_id: query.showtime_id,
        group_by,
    };

    let as_of = state.clock.now();
    let cohorts = state.reports.query_cohort_metrics(&filter).await?;
    let report = aggregate_cohort_report(from, to, group_by, as_of, &cohorts);
    Ok(Json(report))
}
