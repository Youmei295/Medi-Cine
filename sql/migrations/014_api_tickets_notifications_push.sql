-- API alignment: layout snapshots (ADR-13), vé (Ticket), soát vé (Admission), đánh giá (Review),
-- thông báo in-app (UC16), email_logs, push_subscriptions (UC20)

-- ===== room_layout_versions: snapshot sơ đồ ghế bất biến theo layoutVersion (ADR-13) =====
CREATE TABLE room_layout_versions (
  room_id         BIGINT      NOT NULL,
  layout_version  INTEGER     NOT NULL,
  row_count       INTEGER     NOT NULL,
  column_count    INTEGER     NOT NULL,
  seats_snapshot  JSONB       NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pk_room_layout_versions PRIMARY KEY (room_id, layout_version),
  CONSTRAINT fk_room_layout_versions_room_id
    FOREIGN KEY (room_id) REFERENCES rooms (id) ON DELETE RESTRICT,
  CONSTRAINT ck_room_layout_versions_version CHECK (layout_version >= 1),
  CONSTRAINT ck_room_layout_versions_rows CHECK (row_count BETWEEN 1 AND 100),
  CONSTRAINT ck_room_layout_versions_cols CHECK (column_count BETWEEN 1 AND 100)
);

-- Backfill snapshot hiện tại cho các phòng đã có
INSERT INTO room_layout_versions (room_id, layout_version, row_count, column_count, seats_snapshot)
SELECT
  r.id,
  r.layout_version,
  r.row_count,
  r.column_count,
  COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'seatId', s.public_id,
          'row', s.row_index,
          'number', s.col_index,
          'label', s.label,
          'type', st.name,
          'operationalStatus', CASE WHEN s.is_active THEN 'ACTIVE' ELSE 'OUT_OF_SERVICE' END
        )
        ORDER BY s.row_index, s.col_index
      )
      FROM seats s
      JOIN seat_types st ON st.id = s.seat_type_id
      WHERE s.room_id = r.id
        AND s.retired_at IS NULL
    ),
    '[]'::jsonb
  )
FROM rooms r
ON CONFLICT (room_id, layout_version) DO NOTHING;

-- ===== tickets (ADR-04: TicketStatus = UNUSED | USED | CANCELLED; qrText <= 2048) =====
-- Gỡ CHECK cũ trước khi đổi VALID -> UNUSED
ALTER TABLE tickets DROP CONSTRAINT ck_tickets_status;

UPDATE tickets SET status = 'UNUSED' WHERE status = 'VALID';

ALTER TABLE tickets
  ALTER COLUMN qr_code TYPE VARCHAR(2048),
  ALTER COLUMN status  SET DEFAULT 'UNUSED',
  ADD COLUMN public_id UUID NOT NULL DEFAULT gen_random_uuid();

ALTER TABLE tickets
  ADD CONSTRAINT uq_tickets_public_id UNIQUE (public_id),
  ADD CONSTRAINT ck_tickets_status CHECK (status IN ('UNUSED', 'USED', 'CANCELLED'));

-- ===== ticket_scans (UC12, ADR-06: preview + confirmAdmission) =====
ALTER TABLE ticket_scans
  ALTER COLUMN scanned_code TYPE VARCHAR(2048),
  ADD COLUMN public_id     UUID        NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN showtime_id   BIGINT,
  ADD COLUMN attempt_id    VARCHAR(64),
  ADD COLUMN reason        VARCHAR(40) NOT NULL DEFAULT 'NONE',
  ADD COLUMN is_admission  BOOLEAN     NOT NULL DEFAULT FALSE;

-- Backfill showtime_id nếu có dữ liệu cũ
UPDATE ticket_scans ts
SET showtime_id = ss.showtime_id
FROM tickets t
JOIN booking_items bi ON bi.id = t.booking_item_id
JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
WHERE ts.ticket_id = t.id
  AND ts.showtime_id IS NULL;

ALTER TABLE ticket_scans
  ADD CONSTRAINT uq_ticket_scans_public_id UNIQUE (public_id),
  ADD CONSTRAINT fk_ticket_scans_showtime_id
    FOREIGN KEY (showtime_id) REFERENCES showtimes (id) ON DELETE RESTRICT,
  ADD CONSTRAINT ck_ticket_scans_reason CHECK (
    reason IN (
      'NONE', 'NOT_FOUND', 'UNPAID', 'WRONG_SHOWTIME',
      'SHOWTIME_CANCELLED', 'OUTSIDE_WINDOW', 'TICKET_CANCELLED', 'ALREADY_USED'
    )
  ),
  ADD CONSTRAINT ck_ticket_scans_admission CHECK (
    NOT is_admission
    OR (
      ticket_id IS NOT NULL
      AND showtime_id IS NOT NULL
      AND attempt_id IS NOT NULL
      AND result = 'VALID'
      AND reason = 'NONE'
    )
  );

-- ADR-06: mỗi vé chỉ được confirmAdmission đúng một lần
CREATE UNIQUE INDEX uq_ticket_scans_one_admission_per_ticket
  ON ticket_scans (ticket_id)
  WHERE is_admission = TRUE;

-- ADR-06: mỗi (staff/admin, attemptId) chỉ ghi nhận một lần
CREATE UNIQUE INDEX uq_ticket_scans_actor_attempt
  ON ticket_scans (scanned_by, attempt_id)
  WHERE attempt_id IS NOT NULL;

-- ===== reviews (ADR-08: comment <= 2000) =====
ALTER TABLE reviews
  ADD COLUMN public_id UUID NOT NULL DEFAULT gen_random_uuid();

ALTER TABLE reviews
  ADD CONSTRAINT uq_reviews_public_id UNIQUE (public_id),
  ADD CONSTRAINT ck_reviews_comment_length
    CHECK (comment IS NULL OR char_length(comment) <= 2000);

-- ===== notifications (UC16: thông báo in-app độc lập với email_logs) =====
CREATE TABLE notifications (
  id            BIGINT GENERATED ALWAYS AS IDENTITY,
  public_id     UUID          NOT NULL DEFAULT gen_random_uuid(),
  user_id       BIGINT        NOT NULL,
  type          VARCHAR(40)   NOT NULL,
  title         VARCHAR(160)  NOT NULL,
  summary       VARCHAR(500)  NOT NULL,
  details       VARCHAR(2000) NOT NULL,
  related_type  VARCHAR(30)   NOT NULL,
  related_id    BIGINT        NOT NULL,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  read_at       TIMESTAMPTZ,
  CONSTRAINT pk_notifications PRIMARY KEY (id),
  CONSTRAINT uq_notifications_public_id UNIQUE (public_id),
  CONSTRAINT fk_notifications_user_id
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT ck_notifications_type CHECK (
    type IN (
      'BOOKING_CONFIRMED',
      'PAYMENT_UPDATE',
      'E_TICKET',
      'SHOWTIME_REMINDER',
      'PROMOTION',
      'SHOWTIME_CANCELLED'
    )
  ),
  CONSTRAINT ck_notifications_related_type CHECK (
    related_type IN ('BOOKING', 'TICKET', 'MOVIE', 'SHOWTIME', 'PROMOTION')
  )
);

-- ===== email_logs: đồng bộ enum type với notifications =====
-- Gỡ CHECK cũ trước khi đổi BOOKING_CONFIRMATION -> BOOKING_CONFIRMED
ALTER TABLE email_logs DROP CONSTRAINT ck_email_logs_type;

UPDATE email_logs SET type = 'BOOKING_CONFIRMED' WHERE type = 'BOOKING_CONFIRMATION';

ALTER TABLE email_logs
  ADD CONSTRAINT ck_email_logs_type CHECK (
    type IN (
      'BOOKING_CONFIRMED',
      'PAYMENT_UPDATE',
      'E_TICKET',
      'SHOWTIME_REMINDER',
      'PROMOTION',
      'SHOWTIME_CANCELLED'
    )
  );

-- ===== push_subscriptions (UC20: tùy chọn PWA Web Push) =====
CREATE TABLE push_subscriptions (
  id          BIGINT GENERATED ALWAYS AS IDENTITY,
  public_id   UUID          NOT NULL DEFAULT gen_random_uuid(),
  user_id     BIGINT        NOT NULL,
  device_id   VARCHAR(64)   NOT NULL,
  endpoint    VARCHAR(2048) NOT NULL,
  p256dh      VARCHAR(256)  NOT NULL,
  auth        VARCHAR(128)  NOT NULL,
  active      BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT pk_push_subscriptions PRIMARY KEY (id),
  CONSTRAINT uq_push_subscriptions_public_id UNIQUE (public_id),
  CONSTRAINT uq_push_subscriptions_user_device UNIQUE (user_id, device_id),
  CONSTRAINT fk_push_subscriptions_user_id
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT ck_push_subscriptions_endpoint CHECK (endpoint ~ '^https://')
);
