use std::sync::{Arc, Mutex};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::domain::ticket_pdf::{TicketDetails, render_with_details};
use crate::{
    domain::tickets::{
        TicketDto, TicketPendingDto, TicketStatus, build_qr_image_url, build_qr_payload,
        build_ticket_pdf_filename, render_qr_png,
    },
    http::{
        auth::{BoxFuture, CustomerActor},
        pagination::Page,
        request_id::is_valid_opaque_id,
        v1_error::ApiError,
    },
    state::AppState,
};

pub const TICKET_ISSUANCE_RETRY_AFTER_SECONDS: u32 = 3;

#[derive(Debug, Clone)]
pub enum BookingTicketsOutcome {
    Ready(Vec<TicketDto>),
    Pending {
        booking_id: String,
        issuance_status: String,
    },
    Unpaid,
    NotFound,
}

#[derive(Debug, Clone)]
pub struct OwnedTicket {
    ticket: TicketDto,
    details: TicketDetails,
}

#[derive(Debug, Clone)]
pub enum TicketReadOutcome {
    Ready(Box<OwnedTicket>),
    Unpaid,
    NotFound,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuanceReport {
    pub booking_id: i64,
    pub expected_seats: usize,
    pub issued_tickets: usize,
    pub ready: bool,
}

/// Persistence abstraction for UC05 ticket reads and `JOB-TICKET-ISSUE`.
pub trait TicketStore: Send + Sync {
    fn list_booking_tickets<'a>(
        &'a self,
        owner_user_id: i64,
        booking_public_id: &'a str,
    ) -> BoxFuture<'a, Result<BookingTicketsOutcome, ApiError>>;

    fn get_owned_ticket<'a>(
        &'a self,
        owner_user_id: i64,
        ticket_public_id: &'a str,
    ) -> BoxFuture<'a, Result<TicketReadOutcome, ApiError>>;

    fn issue_tickets_for_booking<'a>(
        &'a self,
        booking_id: i64,
    ) -> BoxFuture<'a, Result<IssuanceReport, ApiError>>;
}

/// PostgreSQL implementation of UC05 backed by `bookings`, `booking_items`, `tickets`, `outbox_events`.
#[derive(Clone)]
pub struct PgTicketStore {
    pool: PgPool,
    public_base_url: String,
}

impl PgTicketStore {
    pub fn from_env(pool: PgPool) -> Self {
        let public_base_url = std::env::var("PUBLIC_BASE_URL")
            .ok()
            .filter(|value| value.starts_with("https://"))
            .unwrap_or_else(|| "https://medi-cine.local".to_owned());
        Self::new(pool, public_base_url)
    }

    pub fn new(pool: PgPool, public_base_url: String) -> Self {
        Self {
            pool,
            public_base_url,
        }
    }

    /// Consumes pending `EVT-PAYMENT-CONFIRMED` events from `outbox_events` (`JOB-TICKET-ISSUE`).
    /// Safe to retry after partial progress: committed payment & sold seats are never rolled back.
    pub async fn process_payment_confirmed_outbox(
        &self,
        batch_limit: i64,
    ) -> Result<usize, ApiError> {
        let events = sqlx::query(
            r#"
            SELECT id, aggregate_id
            FROM outbox_events
            WHERE event_type = 'EVT-PAYMENT-CONFIRMED'
              AND status = 'PENDING'
              AND available_at <= now()
            ORDER BY id ASC
            LIMIT $1
            "#,
        )
        .bind(batch_limit.clamp(1, 100))
        .fetch_all(&self.pool)
        .await
        .map_err(|_| ApiError::service_unavailable("Database unavailable while polling outbox"))?;

        let mut processed = 0usize;
        for row in events {
            let event_id: i64 = row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read outbox event ID"))?;
            let booking_id: i64 = row
                .try_get("aggregate_id")
                .map_err(|_| ApiError::internal("Failed to read booking ID from outbox"))?;

            match self.issue_tickets_for_booking(booking_id).await {
                Ok(report) if report.ready => {
                    let result = sqlx::query(
                        r#"
                        UPDATE outbox_events
                        SET status = 'DONE', processed_at = now(), last_error = NULL
                        WHERE id = $1 AND status = 'PENDING'
                        "#,
                    )
                    .bind(event_id)
                    .execute(&self.pool)
                    .await?;
                    processed += result.rows_affected() as usize;
                }
                Err(error) if error.code == "SHOWTIME_CANCELLED" => {
                    let result = sqlx::query(
                        "UPDATE outbox_events SET status='DONE', processed_at=now(), last_error=NULL
                         WHERE id=$1 AND status='PENDING'",
                    )
                    .bind(event_id)
                    .execute(&self.pool)
                    .await?;
                    processed += result.rows_affected() as usize;
                }
                Ok(_) => {
                    let _ = sqlx::query(
                        r#"
                        UPDATE outbox_events
                        SET attempts = attempts + 1,
                            available_at = now() + interval '5 seconds',
                            last_error = 'Partial issuance pending retry'
                        WHERE id = $1 AND status = 'PENDING'
                        "#,
                    )
                    .bind(event_id)
                    .execute(&self.pool)
                    .await;
                }
                Err(err) => {
                    let _ = sqlx::query(
                        r#"
                        UPDATE bookings
                        SET ticket_issuance_status = 'RETRYING'
                        WHERE id = $1 AND status = 'SUCCESS' AND ticket_issuance_status <> 'READY'
                        "#,
                    )
                    .bind(booking_id)
                    .execute(&self.pool)
                    .await;

                    let _ = sqlx::query(
                        r#"
                        UPDATE outbox_events
                        SET attempts = attempts + 1,
                            available_at = now() + interval '5 seconds',
                            last_error = $2
                        WHERE id = $1 AND status = 'PENDING'
                        "#,
                    )
                    .bind(event_id)
                    .bind(err.message)
                    .execute(&self.pool)
                    .await;
                }
            }
        }

        Ok(processed)
    }
}

impl TicketStore for PgTicketStore {
    fn list_booking_tickets<'a>(
        &'a self,
        owner_user_id: i64,
        booking_public_id: &'a str,
    ) -> BoxFuture<'a, Result<BookingTicketsOutcome, ApiError>> {
        Box::pin(async move {
            let Ok(booking_uuid) = Uuid::parse_str(booking_public_id) else {
                return Ok(BookingTicketsOutcome::NotFound);
            };

            let booking_row = sqlx::query(
                r#"
                SELECT b.id, b.user_id, b.status, b.ticket_issuance_status,
                       COALESCE(p.status, 'PENDING') AS payment_status,
                       COALESCE(p.verification_status, 'UNVERIFIED') AS verification_status
                FROM bookings b
                LEFT JOIN payments p ON p.booking_id = b.id
                WHERE b.public_id = $1
                "#,
            )
            .bind(booking_uuid)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let Some(booking_row) = booking_row else {
                return Ok(BookingTicketsOutcome::NotFound);
            };

            let booking_owner: i64 = booking_row
                .try_get("user_id")
                .map_err(|_| ApiError::internal("Failed to read booking owner"))?;
            if booking_owner != owner_user_id {
                return Ok(BookingTicketsOutcome::NotFound);
            }

            let booking_id: i64 = booking_row
                .try_get("id")
                .map_err(|_| ApiError::internal("Failed to read booking ID"))?;
            let booking_status: String = booking_row
                .try_get("status")
                .map_err(|_| ApiError::internal("Failed to read booking status"))?;
            let payment_status: String = booking_row
                .try_get("payment_status")
                .map_err(|_| ApiError::internal("Failed to read payment status"))?;
            let verification_status: String = booking_row
                .try_get("verification_status")
                .map_err(|_| ApiError::internal("Failed to read verification status"))?;

            if booking_status != "SUCCESS"
                || payment_status != "SUCCESS"
                || verification_status != "VERIFIED"
            {
                return Ok(BookingTicketsOutcome::Unpaid);
            }

            let issuance_status: String = booking_row
                .try_get("ticket_issuance_status")
                .map_err(|_| ApiError::internal("Failed to read ticket issuance status"))?;

            if matches!(
                issuance_status.as_str(),
                "NOT_REQUESTED" | "PENDING" | "RETRYING"
            ) {
                let normalized = if issuance_status == "RETRYING" {
                    "RETRYING".to_owned()
                } else {
                    "PENDING".to_owned()
                };
                return Ok(BookingTicketsOutcome::Pending {
                    booking_id: booking_uuid.to_string(),
                    issuance_status: normalized,
                });
            }

            let rows = sqlx::query(
                r#"
                SELECT
                    t.public_id AS ticket_public_id,
                    b.public_id AS booking_public_id,
                    m.public_id AS movie_public_id,
                    m.title AS movie_title,
                    r.public_id AS room_public_id,
                    r.name AS room_name,
                    sh.public_id AS showtime_public_id,
                    sh.start_time AS starts_at,
                    s.public_id AS seat_public_id,
                    showtime_seat_label(sh.id,s.id) AS seat_label,
                    t.status AS ticket_status,
                    t.qr_code AS qr_text,
                    t.used_at AS used_at
                FROM tickets t
                JOIN booking_items bi ON bi.id = t.booking_item_id
                JOIN bookings b ON b.id = bi.booking_id
                JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                JOIN showtimes sh ON sh.id = ss.showtime_id
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                JOIN seats s ON s.id = ss.seat_id
                WHERE b.id = $1
                ORDER BY s.row_index ASC, s.col_index ASC, t.id ASC
                "#,
            )
            .bind(booking_id)
            .fetch_all(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let mut items = Vec::with_capacity(rows.len());
            for row in rows {
                items.push(map_ticket_row(&row, &self.public_base_url)?);
            }

            Ok(BookingTicketsOutcome::Ready(items))
        })
    }

    fn get_owned_ticket<'a>(
        &'a self,
        owner_user_id: i64,
        ticket_public_id: &'a str,
    ) -> BoxFuture<'a, Result<TicketReadOutcome, ApiError>> {
        Box::pin(async move {
            let Ok(ticket_uuid) = Uuid::parse_str(ticket_public_id) else {
                return Ok(TicketReadOutcome::NotFound);
            };

            let row = sqlx::query(
                r#"
                SELECT
                    b.user_id AS owner_user_id,
                    b.status AS booking_status,
                    b.ticket_issuance_status AS issuance_status,
                    COALESCE(p.status, 'PENDING') AS payment_status,
                    COALESCE(p.verification_status, 'UNVERIFIED') AS verification_status,
                    t.public_id AS ticket_public_id,
                    b.public_id AS booking_public_id,
                    m.public_id AS movie_public_id,
                    m.title AS movie_title,
                    m.age_rating, m.duration_min, r.format AS room_format,
                    COALESCE(
                        (SELECT item->>'type' FROM room_layout_versions lv
                         CROSS JOIN LATERAL jsonb_array_elements(lv.seats_snapshot) item
                         WHERE lv.room_id = sh.room_id AND lv.layout_version = sh.layout_version
                           AND item->>'seatId' = s.public_id::text LIMIT 1),
                        (SELECT name FROM seat_types WHERE id = s.seat_type_id)
                    ) AS seat_type,
                    r.public_id AS room_public_id,
                    r.name AS room_name,
                    sh.public_id AS showtime_public_id,
                    sh.start_time AS starts_at,
                    s.public_id AS seat_public_id,
                    showtime_seat_label(sh.id,s.id) AS seat_label,
                    t.status AS ticket_status,
                    t.qr_code AS qr_text,
                    t.used_at AS used_at
                FROM tickets t
                JOIN booking_items bi ON bi.id = t.booking_item_id
                JOIN bookings b ON b.id = bi.booking_id
                LEFT JOIN payments p ON p.booking_id = b.id
                JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
                JOIN showtimes sh ON sh.id = ss.showtime_id
                JOIN movies m ON m.id = sh.movie_id
                JOIN rooms r ON r.id = sh.room_id
                JOIN seats s ON s.id = ss.seat_id
                WHERE t.public_id = $1
                "#,
            )
            .bind(ticket_uuid)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let Some(row) = row else {
                return Ok(TicketReadOutcome::NotFound);
            };

            let owner: i64 = row
                .try_get("owner_user_id")
                .map_err(|_| ApiError::internal("Failed to read ticket owner"))?;
            if owner != owner_user_id {
                return Ok(TicketReadOutcome::NotFound);
            }

            let booking_status: String = row
                .try_get("booking_status")
                .map_err(|_| ApiError::internal("Failed to read booking status"))?;
            let payment_status: String = row
                .try_get("payment_status")
                .map_err(|_| ApiError::internal("Failed to read payment status"))?;
            let verification_status: String = row
                .try_get("verification_status")
                .map_err(|_| ApiError::internal("Failed to read verification status"))?;

            if booking_status != "SUCCESS"
                || payment_status != "SUCCESS"
                || verification_status != "VERIFIED"
            {
                return Ok(TicketReadOutcome::Unpaid);
            }

            let issuance_status: String = row
                .try_get("issuance_status")
                .map_err(|_| ApiError::internal("Failed to read issuance status"))?;
            if issuance_status != "READY" {
                return Ok(TicketReadOutcome::NotFound);
            }

            let dto = map_ticket_row(&row, &self.public_base_url)?;
            // Keep print-only metadata out of the public Ticket response.
            let invalid = |_| ApiError::internal("Failed to read ticket details");
            let details = TicketDetails {
                rating: row.try_get("age_rating").map_err(invalid)?,
                duration: row.try_get("duration_min").map_err(invalid)?,
                format: row.try_get("room_format").map_err(invalid)?,
                seat_type: row.try_get("seat_type").map_err(invalid)?,
            };
            Ok(TicketReadOutcome::Ready(Box::new(OwnedTicket {
                ticket: dto,
                details,
            })))
        })
    }

    fn issue_tickets_for_booking<'a>(
        &'a self,
        booking_id: i64,
    ) -> BoxFuture<'a, Result<IssuanceReport, ApiError>> {
        Box::pin(async move {
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;

            let showtime: Option<i64> = sqlx::query_scalar(
                "SELECT h.showtime_id FROM bookings b JOIN seat_holds h ON h.id=b.hold_id WHERE b.id=$1",
            ).bind(booking_id).fetch_optional(&mut *tx).await
                .map_err(|_|ApiError::service_unavailable("Database unavailable"))?;
            if let Some(sh) = showtime {
                let status: String =
                    sqlx::query_scalar("SELECT status FROM showtimes WHERE id=$1 FOR UPDATE")
                        .bind(sh)
                        .fetch_one(&mut *tx)
                        .await
                        .map_err(|_| ApiError::service_unavailable("Database unavailable"))?;
                if status == "CANCELLED" {
                    return Err(ApiError::conflict(
                        "SHOWTIME_CANCELLED",
                        "Cannot issue tickets for a cancelled showtime",
                    ));
                }
            }
            let booking = sqlx::query(
                r#"
                SELECT b.id, b.status, b.ticket_issuance_status,
                       COALESCE(p.status, 'PENDING') AS payment_status,
                       COALESCE(p.verification_status, 'UNVERIFIED') AS verification_status
                FROM bookings b
                LEFT JOIN payments p ON p.booking_id = b.id
                WHERE b.id = $1
                FOR UPDATE OF b
                "#,
            )
            .bind(booking_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to lock booking for issuance"))?;

            let Some(booking) = booking else {
                return Err(ApiError::not_found("Booking not found"));
            };

            let status: String = booking
                .try_get("status")
                .map_err(|_| ApiError::internal("Failed to read booking status"))?;
            let payment_status: String = booking
                .try_get("payment_status")
                .map_err(|_| ApiError::internal("Failed to read payment status"))?;
            let verification_status: String = booking
                .try_get("verification_status")
                .map_err(|_| ApiError::internal("Failed to read verification status"))?;

            if status != "SUCCESS"
                || payment_status != "SUCCESS"
                || verification_status != "VERIFIED"
            {
                return Err(ApiError::conflict(
                    "BOOKING_UNPAID",
                    "Cannot issue tickets for an unpaid or unverified booking",
                ));
            }

            let items = sqlx::query(
                r#"
                SELECT id
                FROM booking_items
                WHERE booking_id = $1 AND status = 'ACTIVE'
                ORDER BY id ASC
                "#,
            )
            .bind(booking_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to load booked seats"))?;

            let expected_seats = items.len();
            for item in &items {
                let booking_item_id: i64 = item
                    .try_get("id")
                    .map_err(|_| ApiError::internal("Failed to read booking_item_id"))?;
                let public_id = Uuid::new_v4();
                let qr_code = build_qr_payload(&public_id.to_string(), booking_item_id);

                sqlx::query(
                    r#"
                    INSERT INTO tickets (booking_item_id, public_id, qr_code, status)
                    VALUES ($1, $2, $3, 'UNUSED')
                    ON CONFLICT (booking_item_id) DO NOTHING
                    "#,
                )
                .bind(booking_item_id)
                .bind(public_id)
                .bind(qr_code)
                .execute(&mut *tx)
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to persist ticket record"))?;
            }

            let issued_count: i64 = sqlx::query_scalar(
                r#"
                SELECT count(*)
                FROM tickets t
                JOIN booking_items bi ON bi.id = t.booking_item_id
                WHERE bi.booking_id = $1 AND bi.status = 'ACTIVE'
                "#,
            )
            .bind(booking_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| ApiError::service_unavailable("Failed to count issued tickets"))?;

            let ready = expected_seats > 0 && issued_count as usize == expected_seats;
            let issuance_status: String = booking.try_get("ticket_issuance_status")?;
            if ready && issuance_status != "READY" {
                sqlx::query(
                    r#"
                    UPDATE bookings
                    SET ticket_issuance_status = 'READY'
                    WHERE id = $1
                    "#,
                )
                .bind(booking_id)
                .execute(&mut *tx)
                .await
                .map_err(|_| {
                    ApiError::service_unavailable("Failed to mark booking issuance ready")
                })?;

                sqlx::query(
                    r#"
                    INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload)
                    VALUES ('BOOKING', $1, 'EVT-TICKETS-ISSUED', jsonb_build_object('bookingId', $1, 'ticketCount', $2))
                    "#,
                )
                .bind(booking_id)
                .bind(issued_count)
                .execute(&mut *tx)
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to emit EVT-TICKETS-ISSUED"))?;
            }

            tx.commit()
                .await
                .map_err(|_| ApiError::service_unavailable("Failed to commit ticket issuance"))?;

            Ok(IssuanceReport {
                booking_id,
                expected_seats,
                issued_tickets: issued_count as usize,
                ready,
            })
        })
    }
}

fn map_ticket_row(
    row: &sqlx::postgres::PgRow,
    public_base_url: &str,
) -> Result<TicketDto, ApiError> {
    let ticket_uuid: Uuid = row
        .try_get("ticket_public_id")
        .map_err(|_| ApiError::internal("Failed to read ticket public_id"))?;
    let booking_uuid: Uuid = row
        .try_get("booking_public_id")
        .map_err(|_| ApiError::internal("Failed to read booking public_id"))?;
    let movie_uuid: Uuid = row
        .try_get("movie_public_id")
        .map_err(|_| ApiError::internal("Failed to read movie public_id"))?;
    let room_uuid: Uuid = row
        .try_get("room_public_id")
        .map_err(|_| ApiError::internal("Failed to read room public_id"))?;
    let showtime_uuid: Uuid = row
        .try_get("showtime_public_id")
        .map_err(|_| ApiError::internal("Failed to read showtime public_id"))?;
    let seat_uuid: Uuid = row
        .try_get("seat_public_id")
        .map_err(|_| ApiError::internal("Failed to read seat public_id"))?;

    let status_str: String = row
        .try_get("ticket_status")
        .map_err(|_| ApiError::internal("Failed to read ticket status"))?;
    let status = TicketStatus::parse_db(&status_str)
        .ok_or_else(|| ApiError::internal("Stored ticket status is invalid"))?;

    let ticket_id = ticket_uuid.to_string();
    Ok(TicketDto {
        qr_image_url: build_qr_image_url(public_base_url, &ticket_id),
        id: ticket_id,
        booking_id: booking_uuid.to_string(),
        movie_id: movie_uuid.to_string(),
        movie_title: row
            .try_get("movie_title")
            .map_err(|_| ApiError::internal("Failed to read movie title"))?,
        room_id: room_uuid.to_string(),
        room_name: row
            .try_get("room_name")
            .map_err(|_| ApiError::internal("Failed to read room name"))?,
        showtime_id: showtime_uuid.to_string(),
        starts_at: row
            .try_get("starts_at")
            .map_err(|_| ApiError::internal("Failed to read showtime start"))?,
        seat_id: seat_uuid.to_string(),
        seat_label: row
            .try_get("seat_label")
            .map_err(|_| ApiError::internal("Failed to read seat label"))?,
        status,
        qr_text: row
            .try_get("qr_text")
            .map_err(|_| ApiError::internal("Failed to read qr_code"))?,
        used_at: row
            .try_get("used_at")
            .map_err(|_| ApiError::internal("Failed to read used_at"))?,
    })
}

/// In-memory store for deterministic HTTP & retry tests (`SC-X-TICKET-RETRY`, `SC-X-FOREIGN-TICKET`).
#[derive(Debug, Clone)]
pub struct InMemoryBookingFixture {
    pub booking_id: i64,
    pub booking_public_id: String,
    pub owner_user_id: i64,
    pub paid_verified: bool,
    pub issuance_status: String,
    pub seat_items: Vec<(i64, TicketDto)>,
    pub issued_item_ids: Vec<i64>,
    /// When `Some(n)`, the next `issue_tickets_for_booking` call stops after writing `n` tickets
    /// and returns an error so tests can verify safe retry after partial progress.
    pub fail_after_writes: Option<usize>,
}

#[derive(Debug, Default, Clone)]
pub struct InMemoryTicketStore {
    bookings: Arc<Mutex<Vec<InMemoryBookingFixture>>>,
}

impl InMemoryTicketStore {
    pub fn new(bookings: Vec<InMemoryBookingFixture>) -> Self {
        Self {
            bookings: Arc::new(Mutex::new(bookings)),
        }
    }

    pub fn bookings(&self) -> Vec<InMemoryBookingFixture> {
        self.bookings
            .lock()
            .expect("InMemoryTicketStore lock poisoned")
            .clone()
    }
}

impl TicketStore for InMemoryTicketStore {
    fn list_booking_tickets<'a>(
        &'a self,
        owner_user_id: i64,
        booking_public_id: &'a str,
    ) -> BoxFuture<'a, Result<BookingTicketsOutcome, ApiError>> {
        Box::pin(async move {
            let guard = self
                .bookings
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let Some(booking) = guard
                .iter()
                .find(|b| b.booking_public_id == booking_public_id)
            else {
                return Ok(BookingTicketsOutcome::NotFound);
            };

            if booking.owner_user_id != owner_user_id {
                return Ok(BookingTicketsOutcome::NotFound);
            }
            if !booking.paid_verified {
                return Ok(BookingTicketsOutcome::Unpaid);
            }
            if booking.issuance_status != "READY" {
                let normalized = if booking.issuance_status == "RETRYING" {
                    "RETRYING".to_owned()
                } else {
                    "PENDING".to_owned()
                };
                return Ok(BookingTicketsOutcome::Pending {
                    booking_id: booking.booking_public_id.clone(),
                    issuance_status: normalized,
                });
            }

            let items = booking
                .seat_items
                .iter()
                .filter(|(item_id, _)| booking.issued_item_ids.contains(item_id))
                .map(|(_, dto)| dto.clone())
                .collect();

            Ok(BookingTicketsOutcome::Ready(items))
        })
    }

    fn get_owned_ticket<'a>(
        &'a self,
        owner_user_id: i64,
        ticket_public_id: &'a str,
    ) -> BoxFuture<'a, Result<TicketReadOutcome, ApiError>> {
        Box::pin(async move {
            let guard = self
                .bookings
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            for booking in guard.iter() {
                if let Some((item_id, dto)) = booking
                    .seat_items
                    .iter()
                    .find(|(_, t)| t.id == ticket_public_id)
                {
                    if booking.owner_user_id != owner_user_id {
                        return Ok(TicketReadOutcome::NotFound);
                    }
                    if !booking.paid_verified {
                        return Ok(TicketReadOutcome::Unpaid);
                    }
                    if booking.issuance_status != "READY"
                        || !booking.issued_item_ids.contains(item_id)
                    {
                        return Ok(TicketReadOutcome::NotFound);
                    }
                    return Ok(TicketReadOutcome::Ready(Box::new(OwnedTicket {
                        ticket: dto.clone(),
                        details: TicketDetails::default(),
                    })));
                }
            }

            Ok(TicketReadOutcome::NotFound)
        })
    }

    fn issue_tickets_for_booking<'a>(
        &'a self,
        booking_id: i64,
    ) -> BoxFuture<'a, Result<IssuanceReport, ApiError>> {
        Box::pin(async move {
            let mut guard = self
                .bookings
                .lock()
                .map_err(|_| ApiError::internal("Store lock poisoned"))?;

            let Some(booking) = guard.iter_mut().find(|b| b.booking_id == booking_id) else {
                return Err(ApiError::not_found("Booking not found"));
            };

            if !booking.paid_verified {
                return Err(ApiError::conflict(
                    "BOOKING_UNPAID",
                    "Cannot issue tickets for an unpaid booking",
                ));
            }

            let fail_after = booking.fail_after_writes.take();
            let mut written_this_run = 0usize;

            for (item_id, _) in &booking.seat_items {
                if !booking.issued_item_ids.contains(item_id) {
                    if let Some(limit) = fail_after
                        && written_this_run >= limit
                    {
                        booking.issuance_status = "RETRYING".to_owned();
                        return Err(ApiError::service_unavailable(
                            "Simulated partial ticket write failure",
                        ));
                    }
                    booking.issued_item_ids.push(*item_id);
                    written_this_run += 1;
                }
            }

            let expected = booking.seat_items.len();
            let issued = booking.issued_item_ids.len();
            let ready = expected > 0 && issued == expected;
            if ready {
                booking.issuance_status = "READY".to_owned();
            }

            Ok(IssuanceReport {
                booking_id,
                expected_seats: expected,
                issued_tickets: issued,
                ready,
            })
        })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/bookings/{bookingId}/tickets", get(list_booking_tickets))
        .route("/tickets/{ticketId}", get(get_ticket))
        .route("/tickets/{ticketId}/download", get(download_ticket))
        .route("/tickets/{ticketId}/qr", get(get_ticket_qr_image))
}

async fn list_booking_tickets(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(booking_id): Path<String>,
) -> Result<Response, ApiError> {
    if !is_valid_opaque_id(&booking_id) {
        return Err(ApiError::not_found("Booking not found"));
    }

    match state
        .tickets
        .list_booking_tickets(actor.user_id, &booking_id)
        .await?
    {
        BookingTicketsOutcome::Ready(items) => {
            Ok((StatusCode::OK, Json(Page::new(items, None))).into_response())
        }
        BookingTicketsOutcome::Pending {
            booking_id,
            issuance_status,
        } => {
            let body = TicketPendingDto {
                booking_id,
                booking_status: "SUCCESS".to_owned(),
                ticket_issuance_status: issuance_status,
                retry_after_seconds: TICKET_ISSUANCE_RETRY_AFTER_SECONDS,
            };
            let mut resp = (StatusCode::ACCEPTED, Json(body)).into_response();
            if let Ok(val) = HeaderValue::from_str(&TICKET_ISSUANCE_RETRY_AFTER_SECONDS.to_string())
            {
                resp.headers_mut().insert(header::RETRY_AFTER, val);
            }
            Ok(resp)
        }
        BookingTicketsOutcome::Unpaid => Err(ApiError::conflict(
            "BOOKING_UNPAID",
            "Tickets are only available after payment is verified",
        )),
        BookingTicketsOutcome::NotFound => Err(ApiError::not_found("Booking not found")),
    }
}

async fn get_ticket(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(ticket_id): Path<String>,
) -> Result<Json<TicketDto>, ApiError> {
    let OwnedTicket { ticket, .. } = load_owned_ticket(&state, actor.user_id, &ticket_id).await?;
    Ok(Json(ticket))
}

async fn download_ticket(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(ticket_id): Path<String>,
) -> Result<Response, ApiError> {
    let OwnedTicket { ticket, details } =
        load_owned_ticket(&state, actor.user_id, &ticket_id).await?;
    let pdf = render_with_details(&ticket, &details);
    let filename = build_ticket_pdf_filename(&ticket);
    let disposition = format!("attachment; filename=\"{filename}\"");

    let mut resp = (StatusCode::OK, pdf).into_response();
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/pdf"),
    );
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(val) = HeaderValue::from_str(&disposition) {
        resp.headers_mut().insert(header::CONTENT_DISPOSITION, val);
    }
    Ok(resp)
}

async fn get_ticket_qr_image(
    CustomerActor(actor): CustomerActor,
    State(state): State<AppState>,
    Path(ticket_id): Path<String>,
) -> Result<Response, ApiError> {
    let OwnedTicket { ticket, .. } = load_owned_ticket(&state, actor.user_id, &ticket_id).await?;
    let png = render_qr_png(&ticket.qr_text)
        .map_err(|_| ApiError::internal("Failed to render ticket QR image"))?;

    let mut resp = (StatusCode::OK, png).into_response();
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(resp)
}

async fn load_owned_ticket(
    state: &AppState,
    owner_user_id: i64,
    ticket_id: &str,
) -> Result<OwnedTicket, ApiError> {
    if !is_valid_opaque_id(ticket_id) {
        return Err(ApiError::not_found("Ticket not found"));
    }

    match state
        .tickets
        .get_owned_ticket(owner_user_id, ticket_id)
        .await?
    {
        TicketReadOutcome::Ready(ticket) => Ok(*ticket),
        TicketReadOutcome::Unpaid => Err(ApiError::conflict(
            "BOOKING_UNPAID",
            "Ticket is not available until payment is verified",
        )),
        TicketReadOutcome::NotFound => Err(ApiError::not_found("Ticket not found")),
    }
}
