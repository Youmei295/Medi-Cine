-- API alignment: giữ ghế (Hold), báo giá (Quote), đặt vé (Booking), thanh toán (Payment), IPN inbox, hoàn tiền (Refund)

-- ===== seat_holds (UC02/UC03: resource riêng trước khi tạo Booking) =====
CREATE TABLE seat_holds (
  id           BIGINT GENERATED ALWAYS AS IDENTITY,
  public_id    UUID        NOT NULL DEFAULT gen_random_uuid(),
  user_id      BIGINT      NOT NULL,
  showtime_id  BIGINT      NOT NULL,
  status       VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  CONSTRAINT pk_seat_holds PRIMARY KEY (id),
  CONSTRAINT uq_seat_holds_public_id UNIQUE (public_id),
  CONSTRAINT fk_seat_holds_user_id
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_seat_holds_showtime_id
    FOREIGN KEY (showtime_id) REFERENCES showtimes (id) ON DELETE RESTRICT,
  CONSTRAINT ck_seat_holds_status
    CHECK (status IN ('ACTIVE', 'RELEASED', 'EXPIRED', 'CONSUMED')),
  CONSTRAINT ck_seat_holds_expires_after_created CHECK (expires_at > created_at)
);

-- ===== quotes (UC03/UC18: báo giá bất biến cho một seat_hold) =====
CREATE TABLE quotes (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY,
  public_id          UUID        NOT NULL DEFAULT gen_random_uuid(),
  hold_id            BIGINT      NOT NULL,
  showtime_id        BIGINT      NOT NULL,
  promotion_id       BIGINT,
  promotion_code     VARCHAR(40),
  pricing_version    INTEGER     NOT NULL,
  promotion_version  INTEGER,
  subtotal           BIGINT      NOT NULL,
  discount_amount    BIGINT      NOT NULL DEFAULT 0,
  total_amount       BIGINT      NOT NULL,
  currency           VARCHAR(3)  NOT NULL DEFAULT 'VND',
  snapshot           JSONB       NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at         TIMESTAMPTZ NOT NULL,
  CONSTRAINT pk_quotes PRIMARY KEY (id),
  CONSTRAINT uq_quotes_public_id UNIQUE (public_id),
  CONSTRAINT fk_quotes_hold_id
    FOREIGN KEY (hold_id) REFERENCES seat_holds (id) ON DELETE RESTRICT,
  CONSTRAINT fk_quotes_showtime_id
    FOREIGN KEY (showtime_id) REFERENCES showtimes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_quotes_promotion_id
    FOREIGN KEY (promotion_id) REFERENCES promotions (id) ON DELETE RESTRICT,
  CONSTRAINT ck_quotes_currency CHECK (currency = 'VND'),
  CONSTRAINT ck_quotes_pricing_version CHECK (pricing_version >= 1),
  CONSTRAINT ck_quotes_promotion_version
    CHECK (promotion_version IS NULL OR promotion_version >= 1),
  CONSTRAINT ck_quotes_totals CHECK (
    subtotal >= 0
    AND discount_amount >= 0
    AND total_amount >= 0
    AND discount_amount <= subtotal
    AND total_amount = subtotal - discount_amount
  ),
  CONSTRAINT ck_quotes_expires_after_created CHECK (expires_at > created_at)
);

-- ===== booking_items: chi tiết PriceLine (unitPrice, discount, payable) =====
ALTER TABLE booking_items DROP CONSTRAINT ck_booking_items_price;

ALTER TABLE booking_items
  ALTER COLUMN price TYPE BIGINT USING round(price)::BIGINT,
  ADD COLUMN unit_price      BIGINT,
  ADD COLUMN discount_amount BIGINT NOT NULL DEFAULT 0;

UPDATE booking_items SET unit_price = price WHERE unit_price IS NULL;

ALTER TABLE booking_items
  ALTER COLUMN unit_price SET NOT NULL;

ALTER TABLE booking_items
  ADD CONSTRAINT ck_booking_items_amounts CHECK (
    unit_price >= 0
    AND discount_amount >= 0
    AND price >= 0
    AND discount_amount <= unit_price
    AND price = unit_price - discount_amount
  );

-- ===== bookings (ADR-03, ADR-06, ADR-07) =====
-- Gỡ CHECK cũ trước khi map trạng thái PAID -> SUCCESS, CANCELLED -> EXPIRED
ALTER TABLE bookings DROP CONSTRAINT ck_bookings_status;
ALTER TABLE bookings DROP CONSTRAINT ck_bookings_subtotal;
ALTER TABLE bookings DROP CONSTRAINT ck_bookings_discount_amount;
ALTER TABLE bookings DROP CONSTRAINT ck_bookings_total_amount;
ALTER TABLE bookings DROP CONSTRAINT ck_bookings_totals;

UPDATE bookings SET status = 'SUCCESS' WHERE status = 'PAID';
UPDATE bookings SET status = 'EXPIRED' WHERE status = 'CANCELLED';

-- Thêm hold_id, quote_id, quote_snapshot ở dạng nullable để backfill dữ liệu cũ trước khi đặt NOT NULL
ALTER TABLE bookings
  ALTER COLUMN subtotal        TYPE BIGINT USING round(subtotal)::BIGINT,
  ALTER COLUMN discount_amount TYPE BIGINT USING round(discount_amount)::BIGINT,
  ALTER COLUMN total_amount    TYPE BIGINT USING round(total_amount)::BIGINT,
  ADD COLUMN public_id              UUID        NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN hold_id                BIGINT,
  ADD COLUMN quote_id               BIGINT,
  ADD COLUMN quote_snapshot         JSONB,
  ADD COLUMN failure_reason         VARCHAR(80),
  ADD COLUMN ticket_issuance_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUESTED',
  ADD COLUMN resolution_status      VARCHAR(20) NOT NULL DEFAULT 'NONE';

UPDATE bookings
SET discount_amount = LEAST(discount_amount, subtotal),
    total_amount    = subtotal - LEAST(discount_amount, subtotal)
WHERE total_amount <> subtotal - discount_amount
   OR discount_amount > subtotal;

UPDATE bookings b
SET ticket_issuance_status = 'READY'
WHERE b.status = 'SUCCESS'
  AND EXISTS (
    SELECT 1
    FROM booking_items bi
    JOIN tickets t ON t.booking_item_id = bi.id
    WHERE bi.booking_id = b.id
  );

-- Backfill 1-1 seat_holds, quotes và quote_snapshot cho các booking đã có từ schema v6
DO $$
DECLARE
  b                RECORD;
  v_showtime_id    BIGINT;
  v_hold_status    VARCHAR(20);
  v_expires_at     TIMESTAMPTZ;
  v_hold_id        BIGINT;
  v_quote_id       BIGINT;
  v_promo_code     VARCHAR(40);
  v_promo_version  INTEGER;
  v_items_snapshot JSONB;
  v_snapshot       JSONB;
BEGIN
  FOR b IN
    SELECT id, user_id, promotion_id, subtotal, discount_amount, total_amount,
           status, created_at, expires_at
    FROM bookings
    WHERE hold_id IS NULL
    ORDER BY id
  LOOP
    SELECT ss.showtime_id
    INTO v_showtime_id
    FROM booking_items bi
    JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
    WHERE bi.booking_id = b.id
    ORDER BY bi.id
    LIMIT 1;

    IF v_showtime_id IS NULL THEN
      SELECT ss.showtime_id
      INTO v_showtime_id
      FROM showtime_seats ss
      WHERE ss.held_booking_id = b.id
      ORDER BY ss.id
      LIMIT 1;
    END IF;

    IF v_showtime_id IS NULL THEN
      SELECT id INTO v_showtime_id FROM showtimes ORDER BY id LIMIT 1;
    END IF;

    IF v_showtime_id IS NULL THEN
      RAISE EXCEPTION 'Cannot backfill booking %: no showtimes exist to attach seat_hold', b.id;
    END IF;

    v_hold_status := CASE b.status
      WHEN 'SUCCESS' THEN 'CONSUMED'
      WHEN 'PENDING' THEN 'ACTIVE'
      WHEN 'FAILED'  THEN 'RELEASED'
      ELSE 'EXPIRED'
    END;

    v_expires_at := GREATEST(b.expires_at, b.created_at + interval '1 second');

    INSERT INTO seat_holds (user_id, showtime_id, status, created_at, expires_at)
    VALUES (b.user_id, v_showtime_id, v_hold_status, b.created_at, v_expires_at)
    RETURNING id INTO v_hold_id;

    v_promo_code := NULL;
    v_promo_version := NULL;
    IF b.promotion_id IS NOT NULL THEN
      SELECT code, version
      INTO v_promo_code, v_promo_version
      FROM promotions
      WHERE id = b.promotion_id;
    END IF;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'seatLabel', s.label,
          'seatType', st.name,
          'unitPrice', bi.unit_price,
          'discount', bi.discount_amount,
          'payable', bi.price
        )
        ORDER BY bi.id
      ),
      '[]'::jsonb
    )
    INTO v_items_snapshot
    FROM booking_items bi
    JOIN showtime_seats ss ON ss.id = bi.showtime_seat_id
    JOIN seats s ON s.id = ss.seat_id
    JOIN seat_types st ON st.id = s.seat_type_id
    WHERE bi.booking_id = b.id;

    v_snapshot := jsonb_build_object(
      'migratedFromV6', TRUE,
      'currency', 'VND',
      'subtotal', b.subtotal,
      'discount', b.discount_amount,
      'total', b.total_amount,
      'items', v_items_snapshot
    );

    INSERT INTO quotes (
      hold_id, showtime_id, promotion_id, promotion_code,
      pricing_version, promotion_version,
      subtotal, discount_amount, total_amount, currency,
      snapshot, created_at, expires_at
    )
    VALUES (
      v_hold_id, v_showtime_id, b.promotion_id, v_promo_code,
      1, v_promo_version,
      b.subtotal, b.discount_amount, b.total_amount, 'VND',
      v_snapshot, b.created_at, v_expires_at
    )
    RETURNING id INTO v_quote_id;

    UPDATE bookings
    SET hold_id        = v_hold_id,
        quote_id       = v_quote_id,
        quote_snapshot = v_snapshot
    WHERE id = b.id;
  END LOOP;
END;
$$;

ALTER TABLE bookings
  ALTER COLUMN hold_id        SET NOT NULL,
  ALTER COLUMN quote_id       SET NOT NULL,
  ALTER COLUMN quote_snapshot SET NOT NULL;

ALTER TABLE bookings
  ADD CONSTRAINT uq_bookings_public_id UNIQUE (public_id),
  ADD CONSTRAINT uq_bookings_hold_id UNIQUE (hold_id),
  ADD CONSTRAINT fk_bookings_hold_id
    FOREIGN KEY (hold_id) REFERENCES seat_holds (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_bookings_quote_id
    FOREIGN KEY (quote_id) REFERENCES quotes (id) ON DELETE RESTRICT,
  ADD CONSTRAINT ck_bookings_status
    CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED', 'EXPIRED')),
  ADD CONSTRAINT ck_bookings_subtotal CHECK (subtotal >= 0),
  ADD CONSTRAINT ck_bookings_discount_amount CHECK (discount_amount >= 0),
  ADD CONSTRAINT ck_bookings_total_amount CHECK (total_amount >= 0),
  ADD CONSTRAINT ck_bookings_totals CHECK (
    total_amount = subtotal - discount_amount
    AND discount_amount <= subtotal
  ),
  ADD CONSTRAINT ck_bookings_ticket_issuance_status
    CHECK (ticket_issuance_status IN ('NOT_REQUESTED', 'PENDING', 'READY', 'RETRYING')),
  ADD CONSTRAINT ck_bookings_resolution_status
    CHECK (resolution_status IN ('NONE', 'REQUIRED', 'IN_PROGRESS', 'RESOLVED'));

-- ===== showtime_seats: chuyển FK giữ ghế từ bookings sang seat_holds (sau khi backfill bookings.hold_id) =====
ALTER TABLE showtime_seats DROP CONSTRAINT ck_showtime_seats_held_fields;

ALTER TABLE showtime_seats
  ADD COLUMN held_hold_id BIGINT;

-- Ghế HELD thuộc booking PENDING -> giữ nguyên HELD và nối sang seat_holds mới
UPDATE showtime_seats ss
SET held_hold_id = b.hold_id,
    held_until   = COALESCE(ss.held_until, b.expires_at)
FROM bookings b
WHERE ss.status = 'HELD'
  AND ss.held_booking_id = b.id
  AND b.status = 'PENDING';

-- Ghế HELD nhưng booking đã thanh toán thành công -> chuẩn hóa sang SOLD
UPDATE showtime_seats ss
SET status       = 'SOLD',
    held_hold_id = NULL,
    held_until   = NULL
FROM bookings b
WHERE ss.status = 'HELD'
  AND ss.held_booking_id = b.id
  AND b.status = 'SUCCESS';

-- Ghế HELD còn lại (booking đã FAILED/EXPIRED hoặc không có mapping) -> giải phóng về AVAILABLE
UPDATE showtime_seats
SET status       = 'AVAILABLE',
    held_hold_id = NULL,
    held_until   = NULL
WHERE status = 'HELD'
  AND held_hold_id IS NULL;

-- Chuẩn hóa ghế AVAILABLE không còn thông tin giữ ghế
UPDATE showtime_seats
SET held_hold_id = NULL,
    held_until   = NULL
WHERE status = 'AVAILABLE'
  AND (held_hold_id IS NOT NULL OR held_until IS NOT NULL);

ALTER TABLE showtime_seats DROP CONSTRAINT fk_showtime_seats_held_booking_id;
ALTER TABLE showtime_seats DROP COLUMN held_booking_id;

ALTER TABLE showtime_seats
  ADD CONSTRAINT fk_showtime_seats_held_hold_id
    FOREIGN KEY (held_hold_id) REFERENCES seat_holds (id) ON DELETE RESTRICT,
  ADD CONSTRAINT ck_showtime_seats_held_fields CHECK (
    (status = 'HELD'
      AND held_hold_id IS NOT NULL
      AND held_until IS NOT NULL)
    OR (status = 'AVAILABLE'
      AND held_hold_id IS NULL
      AND held_until IS NULL)
    OR (status = 'SOLD')
  );

-- ===== payments (ADR-05, ADR-06, Q-01, Q-03) =====
-- Tách trạng thái hoàn tiền khỏi payments.status và backfill expires_at trước khi đặt NOT NULL
ALTER TABLE payments DROP CONSTRAINT ck_payments_status;
ALTER TABLE payments DROP CONSTRAINT ck_payments_amount;

ALTER TABLE payments
  ALTER COLUMN amount TYPE BIGINT USING round(amount)::BIGINT,
  ADD COLUMN public_id              UUID          NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN currency               VARCHAR(3)    NOT NULL DEFAULT 'VND',
  ADD COLUMN provider_outcome       VARCHAR(20)   NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN verification_status    VARCHAR(20)   NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN session_status         VARCHAR(20)   NOT NULL DEFAULT 'CREATING',
  ADD COLUMN checkout_url           VARCHAR(2048),
  ADD COLUMN expires_at             TIMESTAMPTZ,
  ADD COLUMN reconciliation_status  VARCHAR(20)   NOT NULL DEFAULT 'NONE',
  ADD COLUMN resolution_reason      VARCHAR(100),
  ADD COLUMN provider_txn_no        VARCHAR(255),
  ADD COLUMN refund_status          VARCHAR(30)   NOT NULL DEFAULT 'NONE',
  ADD COLUMN refunded_amount        BIGINT        NOT NULL DEFAULT 0;

UPDATE payments
SET refund_status = 'REFUNDED',
    status        = 'SUCCESS'
WHERE status IN ('REFUNDED', 'PARTIALLY_REFUNDED');

UPDATE payments
SET provider_outcome    = CASE status WHEN 'SUCCESS' THEN 'SUCCESS' WHEN 'FAILED' THEN 'FAILED' ELSE provider_outcome END,
    verification_status = CASE WHEN status IN ('SUCCESS', 'FAILED') THEN 'VERIFIED' ELSE verification_status END,
    session_status      = CASE WHEN status IN ('SUCCESS', 'FAILED') THEN 'READY' ELSE session_status END
WHERE status IN ('SUCCESS', 'FAILED');

UPDATE payments p
SET expires_at = COALESCE(b.expires_at, p.paid_at, now())
FROM bookings b
WHERE b.id = p.booking_id
  AND p.expires_at IS NULL;

UPDATE payments
SET expires_at = COALESCE(paid_at, now())
WHERE expires_at IS NULL;

-- ADR-06: mỗi booking giữ 1 payment có thẩm quyền trước khi bật UNIQUE(booking_id)
WITH ranked AS (
  SELECT p.id,
         first_value(p.id) OVER (
           PARTITION BY p.booking_id
           ORDER BY
             (p.status = 'SUCCESS') DESC,
             EXISTS (SELECT 1 FROM refunds rf WHERE rf.payment_id = p.id) DESC,
             p.paid_at DESC NULLS LAST,
             p.id DESC
         ) AS keep_id
  FROM payments p
)
UPDATE refunds rf
SET payment_id = r.keep_id
FROM ranked r
WHERE rf.payment_id = r.id
  AND r.id <> r.keep_id;

DELETE FROM payments p
USING (
  SELECT p2.id,
         row_number() OVER (
           PARTITION BY p2.booking_id
           ORDER BY
             (p2.status = 'SUCCESS') DESC,
             EXISTS (SELECT 1 FROM refunds rf WHERE rf.payment_id = p2.id) DESC,
             p2.paid_at DESC NULLS LAST,
             p2.id DESC
         ) AS rn
  FROM payments p2
) r
WHERE p.id = r.id
  AND r.rn > 1;

UPDATE payments p
SET refunded_amount = LEAST(
      p.amount,
      COALESCE(
        (SELECT round(sum(rf.amount))::BIGINT FROM refunds rf WHERE rf.payment_id = p.id AND rf.status = 'SUCCESS'),
        0
      )
    )
WHERE EXISTS (SELECT 1 FROM refunds rf WHERE rf.payment_id = p.id AND rf.status = 'SUCCESS');

ALTER TABLE payments
  ALTER COLUMN expires_at SET NOT NULL;

ALTER TABLE payments
  ADD CONSTRAINT uq_payments_public_id UNIQUE (public_id),
  -- ADR-06: mỗi booking chỉ có một payment logic
  ADD CONSTRAINT uq_payments_booking_id UNIQUE (booking_id),
  ADD CONSTRAINT ck_payments_currency CHECK (currency = 'VND'),
  ADD CONSTRAINT ck_payments_amount CHECK (amount BETWEEN 1 AND 9000000000000),
  ADD CONSTRAINT ck_payments_status
    CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED', 'EXPIRED')),
  ADD CONSTRAINT ck_payments_provider_outcome
    CHECK (provider_outcome IN ('UNKNOWN', 'SUCCESS', 'FAILED')),
  ADD CONSTRAINT ck_payments_verification_status
    CHECK (verification_status IN ('UNVERIFIED', 'VERIFIED', 'CONFLICT')),
  ADD CONSTRAINT ck_payments_session_status
    CHECK (session_status IN ('CREATING', 'READY', 'UNAVAILABLE')),
  ADD CONSTRAINT ck_payments_checkout_url_https
    CHECK (checkout_url IS NULL OR checkout_url ~ '^https://'),
  ADD CONSTRAINT ck_payments_reconciliation_status
    CHECK (reconciliation_status IN ('NONE', 'REQUIRED', 'IN_PROGRESS', 'RESOLVED')),
  ADD CONSTRAINT ck_payments_refund_status
    CHECK (refund_status IN ('NONE', 'AWAITING_APPROVAL', 'PENDING', 'REFUNDED', 'FAILED')),
  ADD CONSTRAINT ck_payments_refunded_amount
    CHECK (refunded_amount >= 0 AND refunded_amount <= amount);

-- ===== payment_events: durable IPN inbox + khử trùng bằng SHA-256 fingerprint (Q-01, ADR-05) =====
CREATE TABLE payment_events (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY,
  public_id            UUID         NOT NULL DEFAULT gen_random_uuid(),
  payment_id           BIGINT       NOT NULL,
  provider_txn_no      VARCHAR(255),
  payload_fingerprint  CHAR(64)     NOT NULL,
  outcome              VARCHAR(20)  NOT NULL,
  amount               BIGINT       NOT NULL,
  currency             VARCHAR(3)   NOT NULL DEFAULT 'VND',
  raw_payload          JSONB        NOT NULL,
  occurred_at          TIMESTAMPTZ  NOT NULL,
  received_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT pk_payment_events PRIMARY KEY (id),
  CONSTRAINT uq_payment_events_public_id UNIQUE (public_id),
  CONSTRAINT uq_payment_events_payment_fingerprint
    UNIQUE (payment_id, payload_fingerprint),
  CONSTRAINT fk_payment_events_payment_id
    FOREIGN KEY (payment_id) REFERENCES payments (id) ON DELETE RESTRICT,
  CONSTRAINT ck_payment_events_fingerprint
    CHECK (payload_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ck_payment_events_outcome CHECK (outcome IN ('SUCCESS', 'FAILED')),
  CONSTRAINT ck_payment_events_amount CHECK (amount > 0),
  CONSTRAINT ck_payment_events_currency CHECK (currency = 'VND')
);

-- ===== refunds (Q-03, Q-05: hỗ trợ AWAITING_APPROVAL và tách người yêu cầu / người duyệt) =====
ALTER TABLE refunds DROP CONSTRAINT ck_refunds_status;
ALTER TABLE refunds DROP CONSTRAINT ck_refunds_amount;

ALTER TABLE refunds
  ALTER COLUMN processed_by DROP NOT NULL,
  ALTER COLUMN amount TYPE BIGINT USING round(amount)::BIGINT,
  ADD COLUMN public_id     UUID   NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN requested_by  BIGINT,
  ADD COLUMN approved_by   BIGINT;

ALTER TABLE refunds
  ADD CONSTRAINT uq_refunds_public_id UNIQUE (public_id),
  ADD CONSTRAINT fk_refunds_requested_by
    FOREIGN KEY (requested_by) REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_refunds_approved_by
    FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT ck_refunds_amount CHECK (amount BETWEEN 1 AND 9000000000000),
  ADD CONSTRAINT ck_refunds_status
    CHECK (status IN ('AWAITING_APPROVAL', 'PENDING', 'SUCCESS', 'FAILED')),
  ADD CONSTRAINT ck_refunds_processed_consistency
    CHECK (status = 'AWAITING_APPROVAL' OR processed_by IS NOT NULL);
