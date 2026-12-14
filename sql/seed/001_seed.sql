-- Idempotent seed for local/dev (aligned with docs/api/openapi.yaml).
-- password_hash values are FAKE placeholders, not for production.
-- Shared accounts, rooms, seat layouts, prices and promotions for the demo catalogue.

-- Users: 1 CUSTOMER, 1 STAFF, 1 ADMIN
INSERT INTO users (id, email, password_hash, full_name, phone, role, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'customer@example.com', '$2b$12$SEED_FAKE_HASH_CUSTOMER_NOT_FOR_PROD', 'Nguyen Van A', '0901000001', 'CUSTOMER', 'ACTIVE'),
  (2, 'staff@example.com',    '$2b$12$SEED_FAKE_HASH_STAFF_NOT_FOR_PROD',    'Tran Thi B',   '0901000002', 'STAFF',    'ACTIVE'),
  (3, 'admin@example.com',    '$2b$12$SEED_FAKE_HASH_ADMIN_NOT_FOR_PROD',    'Le Van C',     '0901000003', 'ADMIN',    'ACTIVE')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT MAX(id) FROM users), 1));

-- Rooms (4 rows x 7 cols, aisle at col 3, couple seats span cols 6 and 7)
INSERT INTO rooms (id, name, format, row_count, column_count, layout_version, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'Phòng 1', '2D',   4, 7, 1, 'ACTIVE'),
  (2, 'Phòng 2', 'IMAX', 4, 7, 1, 'ACTIVE')
ON CONFLICT (id) DO NOTHING;

-- Customer-facing names are Vietnamese (D10). Rename databases seeded before 14/12/2026.
UPDATE rooms SET name = 'Phòng 1' WHERE id = 1 AND name = 'Room A';
UPDATE rooms SET name = 'Phòng 2' WHERE id = 2 AND name = 'Room B';

SELECT setval(pg_get_serial_sequence('rooms', 'id'), GREATEST((SELECT MAX(id) FROM rooms), 1));

-- Seat types (API SeatType: REGULAR, VIP, SWEETBOX)
INSERT INTO seat_types (name)
VALUES ('REGULAR'), ('VIP'), ('SWEETBOX')
ON CONFLICT (name) DO NOTHING;

SELECT setval(pg_get_serial_sequence('seat_types', 'id'), GREATEST((SELECT MAX(id) FROM seat_types), 1));

-- Repair only the original six-column layout. Verify the live seats and the stored
-- snapshot before inserting any missing seed seats, then widen both records atomically.
WITH original_seats AS (
  SELECT s.room_id, jsonb_agg(jsonb_build_object(
    'seatId', s.public_id,
    'row', s.row_index,
    'number', s.col_index,
    'label', s.label,
    'type', st.name,
    'operationalStatus', 'ACTIVE'
  ) ORDER BY s.row_index, s.col_index) AS snapshot
  FROM seats s
  JOIN seat_types st ON st.id = s.seat_type_id
  WHERE s.room_id IN (1, 2) AND s.retired_at IS NULL
  GROUP BY s.room_id
  HAVING count(*) = 20 AND bool_and(
    s.is_active AND s.row_index BETWEEN 1 AND 4 AND s.col_index IN (1, 2, 4, 5, 6)
    AND s.label = chr(64 + s.row_index) || (CASE WHEN s.col_index < 3 THEN s.col_index ELSE s.col_index - 1 END)::text
    AND st.name = CASE WHEN s.col_index < 3 THEN 'REGULAR' WHEN s.col_index < 6 THEN 'VIP' ELSE 'SWEETBOX' END
  )
), eligible_rooms AS MATERIALIZED (
  SELECT r.id
  FROM rooms r
  JOIN original_seats s ON s.room_id = r.id
  JOIN room_layout_versions lv ON lv.room_id = r.id AND lv.layout_version = 1
  WHERE ((r.id = 1 AND r.name = 'Phòng 1' AND r.format = '2D')
      OR (r.id = 2 AND r.name = 'Phòng 2' AND r.format = 'IMAX'))
    AND r.status = 'ACTIVE' AND r.layout_version = 1 AND r.row_count = 4 AND r.column_count = 6
    AND lv.row_count = 4 AND lv.column_count = 6 AND lv.seats_snapshot = s.snapshot
  ORDER BY r.id
  FOR UPDATE OF r
), repaired_snapshots AS (
  UPDATE room_layout_versions lv SET column_count = 7
  FROM eligible_rooms r
  WHERE lv.room_id = r.id AND lv.layout_version = 1
  RETURNING lv.room_id
)
UPDATE rooms r SET column_count = 7
FROM repaired_snapshots lv
WHERE r.id = lv.room_id;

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
WHERE r.id IN (1, 2)
  AND r.layout_version = 1
  AND NOT EXISTS (SELECT 1 FROM room_layout_versions lv WHERE lv.room_id = r.id AND lv.layout_version = 1)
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
WHERE r.id IN (1, 2) AND r.layout_version = 1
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

-- Promotions: one PERCENTAGE (basis points: 1000 = 10%), one FIXED_AMOUNT,
-- with rolling validity window around now().
INSERT INTO promotions (
  id, code, name, discount_type, discount_value, max_discount, min_order,
  start_at, end_at, usage_limit, per_user_limit, active
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'SAVE10',  'Giảm 10%',            'PERCENTAGE',   1000,  50000, 0,
   now() - interval '30 days', now() + interval '365 days', 100,  2,    TRUE),
  (2, 'FLAT20K', 'Giảm 20.000 đồng',    'FIXED_AMOUNT', 20000, NULL,  100000,
   now() - interval '30 days', now() + interval '365 days', NULL, NULL, TRUE)
ON CONFLICT (id) DO UPDATE SET
  name           = EXCLUDED.name,
  discount_type  = EXCLUDED.discount_type,
  discount_value = EXCLUDED.discount_value,
  max_discount   = EXCLUDED.max_discount,
  min_order      = EXCLUDED.min_order,
  start_at       = EXCLUDED.start_at,
  end_at         = EXCLUDED.end_at,
  usage_limit    = EXCLUDED.usage_limit,
  per_user_limit = EXCLUDED.per_user_limit,
  active         = EXCLUDED.active;

SELECT setval(pg_get_serial_sequence('promotions', 'id'), GREATEST((SELECT MAX(id) FROM promotions), 1));
