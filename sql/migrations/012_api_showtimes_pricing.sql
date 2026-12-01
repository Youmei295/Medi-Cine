-- API alignment: suất chiếu (Showtime), bảng giá (PriceRule), khuyến mãi (Promotion)
-- Tiền theo API Money: số nguyên VND -> BIGINT

-- ===== showtimes =====
ALTER TABLE showtimes
  ADD COLUMN public_id            UUID         NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN version              INTEGER      NOT NULL DEFAULT 1,
  ADD COLUMN pricing_category     VARCHAR(20),
  ADD COLUMN cleaning_minutes     INTEGER,
  ADD COLUMN occupied_until       TIMESTAMPTZ,
  ADD COLUMN layout_version       INTEGER,
  ADD COLUMN capacity_snapshot    INTEGER,
  ADD COLUMN inventory_version    BIGINT       NOT NULL DEFAULT 0,
  ADD COLUMN stream_epoch         UUID         NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN cancellation_status  VARCHAR(20)  NOT NULL DEFAULT 'NONE',
  ADD COLUMN cancellation_reason  VARCHAR(500),
  ADD COLUMN cancelled_at         TIMESTAMPTZ,
  ADD COLUMN cancelled_by         BIGINT;

-- Dữ liệu cũ (schema v6): end_time đã gồm thời gian dọn -> cleaning_minutes = 0.
-- Suất mới: end_time = start_time + thời lượng phim, cleaning mặc định 15 phút.
UPDATE showtimes
SET pricing_category = CASE
      WHEN extract(ISODOW FROM start_time AT TIME ZONE 'Asia/Ho_Chi_Minh') IN (6, 7) THEN 'WEEKEND'
      ELSE 'WEEKDAY'
    END,
    cleaning_minutes = 0,
    occupied_until   = end_time;

UPDATE showtimes st
SET layout_version = r.layout_version
FROM rooms r
WHERE r.id = st.room_id;

UPDATE showtimes st
SET capacity_snapshot = (
  SELECT count(*)
  FROM seats s
  WHERE s.room_id = st.room_id
    AND s.is_active
    AND s.retired_at IS NULL
)
WHERE st.status IN ('ACTIVE', 'FINISHED');

-- Gỡ CHECK cũ trước khi đổi trạng thái FINISHED -> COMPLETED
ALTER TABLE showtimes DROP CONSTRAINT ck_showtimes_status;
ALTER TABLE showtimes DROP CONSTRAINT ex_showtimes_no_overlap;

-- API ShowtimeStatus dùng COMPLETED thay cho FINISHED
UPDATE showtimes SET status = 'COMPLETED' WHERE status = 'FINISHED';
UPDATE showtimes SET cancellation_status = 'COMPLETED' WHERE status = 'CANCELLED';

ALTER TABLE showtimes
  ALTER COLUMN pricing_category SET NOT NULL,
  ALTER COLUMN cleaning_minutes SET NOT NULL,
  ALTER COLUMN cleaning_minutes SET DEFAULT 15,
  ALTER COLUMN occupied_until   SET NOT NULL,
  ALTER COLUMN layout_version   SET NOT NULL;

ALTER TABLE showtimes
  ADD CONSTRAINT uq_showtimes_public_id UNIQUE (public_id),
  ADD CONSTRAINT fk_showtimes_cancelled_by
    FOREIGN KEY (cancelled_by) REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT ck_showtimes_status
    CHECK (status IN ('DRAFT', 'ACTIVE', 'CANCELLED', 'COMPLETED')),
  ADD CONSTRAINT ck_showtimes_pricing_category
    CHECK (pricing_category IN ('WEEKDAY', 'WEEKEND', 'EARLY')),
  ADD CONSTRAINT ck_showtimes_cleaning_minutes CHECK (cleaning_minutes BETWEEN 0 AND 180),
  ADD CONSTRAINT ck_showtimes_occupied_until
    CHECK (occupied_until = end_time + make_interval(mins => cleaning_minutes)),
  ADD CONSTRAINT ck_showtimes_version CHECK (version >= 1),
  ADD CONSTRAINT ck_showtimes_layout_version CHECK (layout_version >= 1),
  ADD CONSTRAINT ck_showtimes_inventory_version CHECK (inventory_version >= 0),
  ADD CONSTRAINT ck_showtimes_capacity_snapshot CHECK (
    capacity_snapshot >= 0
    AND (status IN ('DRAFT', 'CANCELLED') OR capacity_snapshot IS NOT NULL)
  ),
  ADD CONSTRAINT ck_showtimes_cancellation_status
    CHECK (cancellation_status IN ('NONE', 'PROCESSING', 'COMPLETED')),
  ADD CONSTRAINT ck_showtimes_cancellation_consistency
    CHECK ((status = 'CANCELLED') = (cancellation_status <> 'NONE')),
  -- Phòng bị chiếm trong [startsAt, endsAt + cleaningMinutes)
  ADD CONSTRAINT ex_showtimes_no_overlap
    EXCLUDE USING gist (
      room_id WITH =,
      tstzrange(start_time, occupied_until) WITH &&
    )
    WHERE (status <> 'CANCELLED');

-- ===== price_rules: API PriceRule = seatType + category + amount =====
-- Giữ 1 rule cho mỗi (seat_type, day_type): priority cao nhất, hòa thì effective_from mới nhất
DELETE FROM price_rules p
USING (
  SELECT id,
         row_number() OVER (
           PARTITION BY seat_type_id, day_type
           ORDER BY priority DESC, effective_from DESC, id DESC
         ) AS rn
  FROM price_rules
) r
WHERE p.id = r.id
  AND r.rn > 1;

ALTER TABLE price_rules DROP CONSTRAINT ck_price_rules_effective_range;
ALTER TABLE price_rules DROP CONSTRAINT ck_price_rules_day_type;
ALTER TABLE price_rules DROP CONSTRAINT ck_price_rules_price;

ALTER TABLE price_rules
  DROP COLUMN from_time,
  DROP COLUMN to_time,
  DROP COLUMN priority,
  DROP COLUMN effective_from,
  DROP COLUMN effective_to;

ALTER TABLE price_rules RENAME COLUMN day_type TO category;

ALTER TABLE price_rules
  ALTER COLUMN price TYPE BIGINT USING round(price)::BIGINT,
  ADD COLUMN public_id UUID    NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN version   INTEGER NOT NULL DEFAULT 1;

ALTER TABLE price_rules
  ADD CONSTRAINT uq_price_rules_public_id UNIQUE (public_id),
  ADD CONSTRAINT uq_price_rules_seat_type_category UNIQUE (seat_type_id, category),
  ADD CONSTRAINT ck_price_rules_category CHECK (category IN ('WEEKDAY', 'WEEKEND', 'EARLY')),
  ADD CONSTRAINT ck_price_rules_price CHECK (price BETWEEN 1 AND 9000000000000),
  ADD CONSTRAINT ck_price_rules_version CHECK (version >= 1);

-- ===== promotions =====
ALTER TABLE promotions
  ADD COLUMN public_id     UUID         NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN version       INTEGER      NOT NULL DEFAULT 1,
  ADD COLUMN name          VARCHAR(100),
  ADD COLUMN max_discount  BIGINT,
  ADD COLUMN active        BOOLEAN;

UPDATE promotions SET name = code, active = (status = 'ACTIVE');

ALTER TABLE promotions DROP CONSTRAINT ck_promotions_status;
ALTER TABLE promotions DROP COLUMN status;
ALTER TABLE promotions DROP CONSTRAINT ck_promotions_discount_type;
ALTER TABLE promotions DROP CONSTRAINT ck_promotions_discount_value;
ALTER TABLE promotions DROP CONSTRAINT ck_promotions_min_order;

-- ADR-07: PERCENTAGE tính theo basis points (10% = 1000)
UPDATE promotions
SET discount_type  = CASE discount_type
                       WHEN 'PERCENT' THEN 'PERCENTAGE'
                       WHEN 'FIXED'   THEN 'FIXED_AMOUNT'
                       ELSE discount_type
                     END,
    discount_value = CASE WHEN discount_type = 'PERCENT' THEN discount_value * 100 ELSE discount_value END;

ALTER TABLE promotions
  ALTER COLUMN name           SET NOT NULL,
  ALTER COLUMN active         SET NOT NULL,
  ALTER COLUMN discount_value TYPE BIGINT USING round(discount_value)::BIGINT,
  ALTER COLUMN min_order      TYPE BIGINT USING round(min_order)::BIGINT;

COMMENT ON COLUMN promotions.discount_value IS
  'FIXED_AMOUNT: số VND; PERCENTAGE: basis points (1..10000)';
COMMENT ON COLUMN promotions.min_order IS 'API conditions.minimumSubtotal (VND)';

ALTER TABLE promotions
  ADD CONSTRAINT uq_promotions_public_id UNIQUE (public_id),
  ADD CONSTRAINT ck_promotions_code CHECK (code ~ '^[A-Z0-9_-]{1,40}$'),
  ADD CONSTRAINT ck_promotions_name CHECK (char_length(name) BETWEEN 1 AND 100),
  ADD CONSTRAINT ck_promotions_discount_type
    CHECK (discount_type IN ('FIXED_AMOUNT', 'PERCENTAGE')),
  ADD CONSTRAINT ck_promotions_discount_value CHECK (
    discount_value BETWEEN 1 AND 9000000000000
    AND (discount_type <> 'PERCENTAGE' OR discount_value <= 10000)
  ),
  ADD CONSTRAINT ck_promotions_max_discount CHECK (max_discount IS NULL OR max_discount >= 0),
  ADD CONSTRAINT ck_promotions_min_order CHECK (min_order >= 0),
  ADD CONSTRAINT ck_promotions_version CHECK (version >= 1);

-- PromotionConditions: danh sách rỗng = không giới hạn; các điều kiện kết hợp AND
CREATE TABLE promotion_movies (
  promotion_id  BIGINT NOT NULL,
  movie_id      BIGINT NOT NULL,
  CONSTRAINT pk_promotion_movies PRIMARY KEY (promotion_id, movie_id),
  CONSTRAINT fk_promotion_movies_promotion_id
    FOREIGN KEY (promotion_id) REFERENCES promotions (id) ON DELETE CASCADE,
  CONSTRAINT fk_promotion_movies_movie_id
    FOREIGN KEY (movie_id) REFERENCES movies (id) ON DELETE RESTRICT
);

CREATE TABLE promotion_showtimes (
  promotion_id  BIGINT NOT NULL,
  showtime_id   BIGINT NOT NULL,
  CONSTRAINT pk_promotion_showtimes PRIMARY KEY (promotion_id, showtime_id),
  CONSTRAINT fk_promotion_showtimes_promotion_id
    FOREIGN KEY (promotion_id) REFERENCES promotions (id) ON DELETE CASCADE,
  CONSTRAINT fk_promotion_showtimes_showtime_id
    FOREIGN KEY (showtime_id) REFERENCES showtimes (id) ON DELETE RESTRICT
);

CREATE TABLE promotion_seat_types (
  promotion_id  BIGINT NOT NULL,
  seat_type_id  BIGINT NOT NULL,
  CONSTRAINT pk_promotion_seat_types PRIMARY KEY (promotion_id, seat_type_id),
  CONSTRAINT fk_promotion_seat_types_promotion_id
    FOREIGN KEY (promotion_id) REFERENCES promotions (id) ON DELETE CASCADE,
  CONSTRAINT fk_promotion_seat_types_seat_type_id
    FOREIGN KEY (seat_type_id) REFERENCES seat_types (id) ON DELETE RESTRICT
);
