-- Idempotent seed for local/dev (aligned with docs/api/openapi.yaml).
-- password_hash values are FAKE placeholders, not for production.
-- Re-run safe via ON CONFLICT DO NOTHING.

-- Users: 1 CUSTOMER, 1 STAFF, 1 ADMIN
INSERT INTO users (id, email, password_hash, full_name, phone, role, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'customer@example.com', '$2b$12$SEED_FAKE_HASH_CUSTOMER_NOT_FOR_PROD', 'Nguyen Van A', '0901000001', 'CUSTOMER', 'ACTIVE'),
  (2, 'staff@example.com',    '$2b$12$SEED_FAKE_HASH_STAFF_NOT_FOR_PROD',    'Tran Thi B',   '0901000002', 'STAFF',    'ACTIVE'),
  (3, 'admin@example.com',    '$2b$12$SEED_FAKE_HASH_ADMIN_NOT_FOR_PROD',    'Le Van C',     '0901000003', 'ADMIN',    'ACTIVE')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT MAX(id) FROM users), 1));

-- Genres
INSERT INTO genres (id, name)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'Action'),
  (2, 'Drama'),
  (3, 'Comedy')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('genres', 'id'), GREATEST((SELECT MAX(id) FROM genres), 1));

-- Movies
INSERT INTO movies (
  id, title, description, duration_min, age_rating, release_date,
  poster_url, trailer_url, supported_formats, status
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'Night Runner', 'An undercover agent races against time.', 120, 'T16', '2026-01-10',
   'https://example.com/p/night.jpg',  'https://example.com/t/night',  ARRAY['2D', 'IMAX'], 'NOW_SHOWING'),
  (2, 'Quiet Harbor', 'A coastal town hides a long-kept secret.', 105, 'T13', '2026-02-01',
   'https://example.com/p/harbor.jpg', 'https://example.com/t/harbor', ARRAY['2D'],         'NOW_SHOWING'),
  (3, 'Star Picnic',  'Friends reunite under the summer sky.',     95, 'P',   '2026-06-01',
   'https://example.com/p/picnic.jpg', 'https://example.com/t/picnic', ARRAY['2D', '3D'],   'COMING_SOON')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('movies', 'id'), GREATEST((SELECT MAX(id) FROM movies), 1));

INSERT INTO movie_genres (movie_id, genre_id)
VALUES
  (1, 1), (1, 2),
  (2, 2),
  (3, 3)
ON CONFLICT DO NOTHING;

-- Rooms (4 rows x 6 cols, aisle gap at col 3)
INSERT INTO rooms (id, name, format, row_count, column_count, layout_version, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'Room A', '2D',   4, 6, 1, 'ACTIVE'),
  (2, 'Room B', 'IMAX', 4, 6, 1, 'ACTIVE')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('rooms', 'id'), GREATEST((SELECT MAX(id) FROM rooms), 1));

-- Seat types (API SeatType: REGULAR, VIP, SWEETBOX)
INSERT INTO seat_types (name)
VALUES ('REGULAR'), ('VIP'), ('SWEETBOX')
ON CONFLICT (name) DO NOTHING;

SELECT setval(pg_get_serial_sequence('seat_types', 'id'), GREATEST((SELECT MAX(id) FROM seat_types), 1));

-- 20 seats per room (row_index 1-4 -> labels A1..D5; col_index leaves aisle gap at 3)
INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label, is_active)
SELECT
  r.id,
  st.id,
  s.row_n,
  CASE WHEN s.seat_n <= 2 THEN s.seat_n ELSE s.seat_n + 1 END,
  chr(64 + s.row_n) || s.seat_n::TEXT,
  TRUE
FROM rooms r
CROSS JOIN (
  SELECT row_n, seat_n
  FROM generate_series(1, 4) AS row_n
  CROSS JOIN generate_series(1, 5) AS seat_n
) s
JOIN seat_types st ON st.name = CASE
  WHEN s.seat_n <= 2 THEN 'REGULAR'
  WHEN s.seat_n <= 4 THEN 'VIP'
  ELSE 'SWEETBOX'
END
ON CONFLICT (room_id, row_index, col_index) WHERE retired_at IS NULL DO NOTHING;

-- Immutable layout snapshot for layout_version 1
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

-- Price rules: (seat_type, category) -> VND integer
INSERT INTO price_rules (seat_type_id, category, price)
SELECT st.id, v.category, v.price
FROM (
  VALUES
    ('REGULAR',  'EARLY',    65000),
    ('REGULAR',  'WEEKDAY',  80000),
    ('REGULAR',  'WEEKEND',  95000),
    ('VIP',      'EARLY',   100000),
    ('VIP',      'WEEKDAY', 120000),
    ('VIP',      'WEEKEND', 140000),
    ('SWEETBOX', 'EARLY',   160000),
    ('SWEETBOX', 'WEEKDAY', 180000),
    ('SWEETBOX', 'WEEKEND', 200000)
) AS v(type_name, category, price)
JOIN seat_types st ON st.name = v.type_name
ON CONFLICT (seat_type_id, category) DO NOTHING;

SELECT setval(pg_get_serial_sequence('price_rules', 'id'), GREATEST((SELECT MAX(id) FROM price_rules), 1));

-- Two non-overlapping ACTIVE showtimes in Room A (15-min cleaning interval)
INSERT INTO showtimes (
  id, movie_id, room_id, start_time, end_time,
  pricing_category, cleaning_minutes, occupied_until,
  layout_version, capacity_snapshot, status
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, '2026-11-26 10:00:00+00', '2026-11-26 12:00:00+00',
   'EARLY',   15, '2026-11-26 12:15:00+00', 1, 20, 'ACTIVE'),
  (2, 2, 1, '2026-11-26 13:00:00+00', '2026-11-26 14:45:00+00',
   'WEEKDAY', 15, '2026-11-26 15:00:00+00', 1, 20, 'ACTIVE')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('showtimes', 'id'), GREATEST((SELECT MAX(id) FROM showtimes), 1));

-- showtime_seats for both showtimes
INSERT INTO showtime_seats (showtime_id, seat_id, status, held_hold_id, held_until)
SELECT st.id, s.id, 'AVAILABLE', NULL, NULL
FROM showtimes st
JOIN seats s ON s.room_id = st.room_id AND s.retired_at IS NULL
WHERE st.id IN (1, 2)
ON CONFLICT (showtime_id, seat_id) DO NOTHING;

-- Promotions: one PERCENTAGE (basis points: 1000 = 10%), one FIXED_AMOUNT
INSERT INTO promotions (
  id, code, name, discount_type, discount_value, max_discount, min_order,
  start_at, end_at, usage_limit, per_user_limit, active
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'SAVE10',  'Save 10%',           'PERCENTAGE',   1000,  50000, 0,
   '2026-01-01 00:00:00+00', '2026-12-31 23:59:59+00', 100,  2,    TRUE),
  (2, 'FLAT20K', 'Flat 20,000 VND off','FIXED_AMOUNT', 20000, NULL,  100000,
   '2026-01-01 00:00:00+00', '2026-12-31 23:59:59+00', NULL, NULL, TRUE)
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('promotions', 'id'), GREATEST((SELECT MAX(id) FROM promotions), 1));
