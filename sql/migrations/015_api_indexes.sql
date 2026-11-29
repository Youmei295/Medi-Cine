-- Indexes cho các bảng/cột mới bổ sung từ migration 010–014

-- uq_payments_booking_id đã phủ booking_id
DROP INDEX IF EXISTS ix_payments_booking_id;

CREATE INDEX ix_idempotency_keys_expires_at
  ON idempotency_keys (expires_at);

CREATE INDEX ix_outbox_events_status_available_at
  ON outbox_events (status, available_at)
  WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX ix_promotion_movies_movie_id
  ON promotion_movies (movie_id);

CREATE INDEX ix_promotion_showtimes_showtime_id
  ON promotion_showtimes (showtime_id);

CREATE INDEX ix_promotion_seat_types_seat_type_id
  ON promotion_seat_types (seat_type_id);

CREATE INDEX ix_seat_holds_user_id_status
  ON seat_holds (user_id, status);

CREATE INDEX ix_seat_holds_status_expires_at
  ON seat_holds (status, expires_at);

CREATE INDEX ix_seat_holds_showtime_id
  ON seat_holds (showtime_id);

CREATE INDEX ix_showtime_seats_held_hold_id
  ON showtime_seats (held_hold_id)
  WHERE held_hold_id IS NOT NULL;

CREATE INDEX ix_quotes_hold_id
  ON quotes (hold_id);

CREATE INDEX ix_quotes_expires_at
  ON quotes (expires_at);

CREATE INDEX ix_bookings_user_id_created_at
  ON bookings (user_id, created_at DESC);

CREATE INDEX ix_bookings_ticket_issuance_status
  ON bookings (ticket_issuance_status)
  WHERE ticket_issuance_status IN ('PENDING', 'RETRYING');

CREATE INDEX ix_payment_events_payment_id_received_at
  ON payment_events (payment_id, received_at DESC);

CREATE INDEX ix_refunds_status
  ON refunds (status)
  WHERE status IN ('AWAITING_APPROVAL', 'PENDING');

CREATE INDEX ix_ticket_scans_showtime_id_scanned_at
  ON ticket_scans (showtime_id, scanned_at DESC);

CREATE INDEX ix_notifications_user_id_created_at
  ON notifications (user_id, created_at DESC);

CREATE INDEX ix_notifications_user_id_unread
  ON notifications (user_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX ix_push_subscriptions_user_id_active
  ON push_subscriptions (user_id)
  WHERE active = TRUE;
