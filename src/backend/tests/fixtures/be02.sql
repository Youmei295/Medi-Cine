-- TEST / DEMO ONLY. Apply explicitly to a disposable database after migrations.
-- Map the shared opaque IDs deterministically without changing the UUID schema.
CREATE SCHEMA IF NOT EXISTS be02_demo;
CREATE OR REPLACE FUNCTION be02_demo.id(alias text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT md5('medi-cine/be02/' || alias)::uuid;
$$;

INSERT INTO users (public_id, email, password_hash, full_name, role, created_at)
SELECT be02_demo.id(alias), alias || '@example.invalid', 'TEST_ONLY_NO_LOGIN',
       alias, role, '2026-11-20T10:00:00Z'::timestamptz
FROM (VALUES ('usr_demo_01', 'CUSTOMER'), ('usr_demo_02', 'CUSTOMER'),
             ('stf_demo_01', 'STAFF'), ('adm_user_01', 'ADMIN')) a(alias, role)
ON CONFLICT (public_id) DO NOTHING;

INSERT INTO sessions (user_id, token_hash, created_at, expires_at)
SELECT id, encode(sha256(convert_to('be02-test-session:' || full_name, 'UTF8')), 'hex'),
       '2026-11-20T10:00:00Z', '2026-11-20T18:00:00Z'
FROM users
WHERE public_id = be02_demo.id(full_name)
ON CONFLICT (token_hash) DO NOTHING;

INSERT INTO movies (public_id, title, duration_min, age_rating, status, supported_formats)
VALUES (be02_demo.id('mov_demo_01'), 'Example Film', 120, 'T13', 'NOW_SHOWING', ARRAY['2D'])
ON CONFLICT (public_id) DO NOTHING;

INSERT INTO rooms (public_id, name, format, row_count, column_count, layout_version, status)
VALUES (be02_demo.id('rom_demo_01'), 'TEST Demo Room', '2D', 1, 2, 1,'ACTIVE')
ON CONFLICT (public_id) DO NOTHING;

INSERT INTO seats (public_id, room_id, seat_type_id, row_index, col_index, label, is_active)
SELECT be02_demo.id(alias), r.id, t.id, 1, position, label, true
FROM rooms r CROSS JOIN seat_types t
CROSS JOIN (VALUES ('seat_a01', 1, 'A1'), ('seat_a02', 2, 'A2')) s(alias, position, label)
WHERE r.public_id = be02_demo.id('rom_demo_01') AND t.name = 'REGULAR'
ON CONFLICT (public_id) DO NOTHING;

INSERT INTO room_layout_versions (room_id, layout_version, row_count, column_count, seats_snapshot)
SELECT id, 1, 1, 2, '[
  {"seatId":"seat_a01","row":1,"number":1,"label":"A1","type":"REGULAR","operationalStatus":"ACTIVE"},
  {"seatId":"seat_a02","row":1,"number":2,"label":"A2","type":"REGULAR","operationalStatus":"ACTIVE"}
]'::jsonb
FROM rooms WHERE public_id = be02_demo.id('rom_demo_01')
ON CONFLICT (room_id, layout_version) DO NOTHING;

INSERT INTO showtimes (public_id, movie_id, room_id, start_time, end_time, status,
                       pricing_category, cleaning_minutes, occupied_until,
                       layout_version, capacity_snapshot, inventory_version, stream_epoch)
SELECT be02_demo.id('shw_demo_01'), m.id, r.id, '2026-11-21T12:00:00Z', '2026-11-21T14:00:00Z',
       'ACTIVE', 'WEEKEND', 15, '2026-11-21T14:15:00Z', 1, 2, 42, be02_demo.id('epoch_demo_01')
FROM movies m CROSS JOIN rooms r
WHERE m.public_id = be02_demo.id('mov_demo_01') AND r.public_id = be02_demo.id('rom_demo_01')
ON CONFLICT (public_id) DO NOTHING;

INSERT INTO showtime_seats (showtime_id, seat_id)
SELECT st.id, s.id FROM showtimes st JOIN seats s ON s.room_id = st.room_id
WHERE st.public_id = be02_demo.id('shw_demo_01')
  AND s.public_id IN (be02_demo.id('seat_a01'), be02_demo.id('seat_a02'))
ON CONFLICT (showtime_id, seat_id) DO NOTHING;

-- UC10/UC15 inputs are doubles so they can coexist with legacy development seed rules.
CREATE TABLE IF NOT EXISTS be02_demo.pricing (
  seat_type text NOT NULL,
  category text NOT NULL,
  version integer NOT NULL,
  unit_price bigint NOT NULL,
  minimum_payable bigint NOT NULL,
  PRIMARY KEY (seat_type, category)
);
INSERT INTO be02_demo.pricing VALUES ('REGULAR', 'WEEKEND', 1, 100000, 5000)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS be02_demo.promotions (
  code text PRIMARY KEY,
  version integer NOT NULL,
  discount_type text NOT NULL,
  discount_value bigint NOT NULL,
  minimum_subtotal bigint NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL
);
INSERT INTO be02_demo.promotions VALUES
  ('DEMO10', 1, 'FIXED_AMOUNT', 10000, 0, '2026-11-01Z', '2026-12-01Z'),
  ('DEMO_PERCENT', 1, 'PERCENTAGE', 1000, 0, '2026-11-01Z', '2026-12-01Z'),
  ('DEMO_EXPIRED', 1, 'FIXED_AMOUNT', 10000, 0, '2026-11-01Z', '2026-11-19Z'),
  ('DEMO_INELIGIBLE', 1, 'FIXED_AMOUNT', 10000, 300000, '2026-11-01Z', '2026-12-01Z'),
  ('DEMO_BELOW_MINIMUM', 1, 'FIXED_AMOUNT', 196000, 0, '2026-11-01Z', '2026-12-01Z')
ON CONFLICT DO NOTHING;
