-- API alignment: phim (Movie), phòng (Room), loại ghế (SeatType), ghế (SeatConfig)

-- ===== movies =====
ALTER TABLE movies
  ADD COLUMN public_id              UUID          NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN version                INTEGER       NOT NULL DEFAULT 1,
  ADD COLUMN supported_formats      VARCHAR(10)[] NOT NULL DEFAULT '{}',
  ADD COLUMN title_review_required  BOOLEAN       NOT NULL DEFAULT FALSE;

-- Backfill định dạng từ các phòng đã xếp suất; không có suất thì mặc định 2D
UPDATE movies m
SET supported_formats = COALESCE(
  (
    SELECT array_agg(DISTINCT r.format ORDER BY r.format)
    FROM showtimes st
    JOIN rooms r ON r.id = st.room_id
    WHERE st.movie_id = m.id
      AND r.format IN ('2D', '3D', 'IMAX')
  ),
  ARRAY['2D']::VARCHAR(10)[]
);

-- API MovieStatus không có ENDED
UPDATE movies SET status = 'INACTIVE' WHERE status = 'ENDED';

ALTER TABLE movies DROP CONSTRAINT ck_movies_status;
ALTER TABLE movies DROP CONSTRAINT ck_movies_duration_min;

ALTER TABLE movies
  ALTER COLUMN poster_url  TYPE VARCHAR(2048),
  ALTER COLUMN trailer_url TYPE VARCHAR(2048),
  ALTER COLUMN age_rating  SET NOT NULL;

ALTER TABLE movies
  ADD CONSTRAINT uq_movies_public_id UNIQUE (public_id),
  ADD CONSTRAINT ck_movies_status
    CHECK (status IN ('NOW_SHOWING', 'COMING_SOON', 'INACTIVE')),
  ADD CONSTRAINT ck_movies_duration_min CHECK (duration_min BETWEEN 1 AND 600),
  ADD CONSTRAINT ck_movies_version CHECK (version >= 1),
  ADD CONSTRAINT ck_movies_supported_formats
    CHECK (supported_formats <@ ARRAY['2D', '3D', 'IMAX']::VARCHAR(10)[]),
  ADD CONSTRAINT ck_movies_poster_url_https
    CHECK (poster_url IS NULL OR poster_url ~ '^https://'),
  ADD CONSTRAINT ck_movies_trailer_url_https
    CHECK (trailer_url IS NULL OR trailer_url ~ '^https://');

-- ===== seat_types: API SeatType = REGULAR | VIP | SWEETBOX =====
UPDATE seat_types SET name = 'REGULAR'
WHERE name IN ('Standard', 'Regular', 'Thường')
  AND NOT EXISTS (SELECT 1 FROM seat_types WHERE name = 'REGULAR');

UPDATE seat_types SET name = 'SWEETBOX'
WHERE name IN ('Couple', 'Sweetbox', 'Ghế đôi')
  AND NOT EXISTS (SELECT 1 FROM seat_types WHERE name = 'SWEETBOX');

INSERT INTO seat_types (name)
VALUES ('REGULAR'), ('VIP'), ('SWEETBOX')
ON CONFLICT (name) DO NOTHING;

ALTER TABLE seat_types
  ADD CONSTRAINT ck_seat_types_name CHECK (name IN ('REGULAR', 'VIP', 'SWEETBOX'));

-- ===== seats: lưới tọa độ (row, number) bắt đầu từ 1, nhãn hiển thị tùy ý =====
-- row_index: hàng 1 gần màn hình nhất; col_index = API "number" (trái -> phải, có khoảng trống lối đi)
ALTER TABLE seats
  ADD COLUMN public_id   UUID        NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN row_index   INTEGER,
  ADD COLUMN label       VARCHAR(20),
  ADD COLUMN retired_at  TIMESTAMPTZ;

UPDATE seats s
SET row_index = r.rn
FROM (
  SELECT id,
         dense_rank() OVER (PARTITION BY room_id ORDER BY length(row_label), row_label) AS rn
  FROM seats
) r
WHERE s.id = r.id;

UPDATE seats SET label = left(row_label || seat_number::TEXT, 20);

ALTER TABLE seats
  ALTER COLUMN row_index SET NOT NULL,
  ALTER COLUMN label     SET NOT NULL;

ALTER TABLE seats DROP CONSTRAINT uq_seats_room_row_number;
ALTER TABLE seats DROP COLUMN row_label;
ALTER TABLE seats DROP COLUMN seat_number;

ALTER TABLE seats
  ADD CONSTRAINT uq_seats_public_id UNIQUE (public_id),
  ADD CONSTRAINT ck_seats_row_index CHECK (row_index BETWEEN 1 AND 100),
  ADD CONSTRAINT ck_seats_col_index CHECK (col_index BETWEEN 1 AND 100),
  ADD CONSTRAINT ck_seats_label CHECK (char_length(label) BETWEEN 1 AND 20);

-- Ghế bị gỡ khỏi layout (retired_at) giữ lại cho lịch sử suất chiếu, không chiếm tọa độ/nhãn
CREATE UNIQUE INDEX uq_seats_room_position
  ON seats (room_id, row_index, col_index)
  WHERE retired_at IS NULL;

CREATE UNIQUE INDEX uq_seats_room_label
  ON seats (room_id, label)
  WHERE retired_at IS NULL;

-- ===== rooms =====
ALTER TABLE rooms
  ADD COLUMN public_id       UUID    NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN version         INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN row_count       INTEGER,
  ADD COLUMN column_count    INTEGER,
  ADD COLUMN layout_version  INTEGER NOT NULL DEFAULT 1;

UPDATE rooms r
SET row_count    = COALESCE((SELECT max(s.row_index) FROM seats s WHERE s.room_id = r.id AND s.retired_at IS NULL), 1),
    column_count = COALESCE((SELECT max(s.col_index) FROM seats s WHERE s.room_id = r.id AND s.retired_at IS NULL), 1);

ALTER TABLE rooms
  ALTER COLUMN row_count    SET NOT NULL,
  ALTER COLUMN column_count SET NOT NULL;

-- API Room.operationalStatus chỉ có ACTIVE | INACTIVE
UPDATE rooms SET status = 'INACTIVE' WHERE status = 'MAINTENANCE';
ALTER TABLE rooms DROP CONSTRAINT ck_rooms_status;

ALTER TABLE rooms
  ADD CONSTRAINT uq_rooms_public_id UNIQUE (public_id),
  ADD CONSTRAINT ck_rooms_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
  ADD CONSTRAINT ck_rooms_format CHECK (format IN ('2D', '3D', 'IMAX')),
  ADD CONSTRAINT ck_rooms_version CHECK (version >= 1),
  ADD CONSTRAINT ck_rooms_layout_version CHECK (layout_version >= 1),
  ADD CONSTRAINT ck_rooms_row_count CHECK (row_count BETWEEN 1 AND 100),
  ADD CONSTRAINT ck_rooms_column_count CHECK (column_count BETWEEN 1 AND 100);
