-- Twenty rooms with the team's 103-seat plan (8 rows, 16 columns): 66 regular, 32 VIP, 5 couple seats.
-- `col_index` is the real column in the room and leaves the aisles empty; the label carries the seat number.
--   Rows A-G: seats 1-3 | 4-11 | 12-14 in columns 1-3, 5-12, 14-16. VIP: rows D-G, seats 4-11.
--   Row H: five couple seats, each two columns wide, starting in columns 2, 5, 8, 11, 14.
-- Rooms 1 and 2 (001) keep their own plan and their bookings. Safe to run again.
BEGIN;
SELECT pg_advisory_xact_lock(600709);

CREATE TEMP TABLE new_rooms ON COMMIT DROP AS
WITH wanted (public_id, name, format) AS (VALUES
  ('d51e6d00-1604-5ff4-bbfd-9913a5b8993c'::uuid, 'Phòng 3', 'IMAX'),
  ('2cd5ba50-70c6-595d-9cf3-b8af4841342d'::uuid, 'Phòng 4', 'IMAX'),
  ('beca8306-e14e-5170-8fb4-8d35d73f785f'::uuid, 'Phòng 5', '3D'),
  ('6225ba7d-3a87-57a1-82ea-a5a0384aee60'::uuid, 'Phòng 6', '2D'),
  ('90be4eda-6e88-56cd-ac8e-fc1eefa0f1da'::uuid, 'Phòng 7', '2D'),
  ('ce5094b8-fe96-5df1-a730-ea9e22db34c2'::uuid, 'Phòng 8', '2D'),
  ('0e03844c-b85b-5c8b-b521-cab0dc08e5dd'::uuid, 'Phòng 9', '2D'),
  ('a55782bd-40af-51e7-86d6-c3614b128ad2'::uuid, 'Phòng 10', '2D'),
  ('00d82482-7c80-57aa-9bc8-24b79108fbe7'::uuid, 'Phòng 11', '2D'),
  ('4944e66a-3e20-5ea9-bf75-d2d92ef24636'::uuid, 'Phòng 12', '2D'),
  ('1d091883-cbf1-537d-9b88-09e8fe422d22'::uuid, 'Phòng 13', '2D'),
  ('f77f5557-9c41-5bb7-b013-53ef12f6ff38'::uuid, 'Phòng 14', '2D'),
  ('430b619d-a78d-58f3-8970-d57e0ff8c73c'::uuid, 'Phòng 15', '2D'),
  ('8d453545-8baf-5464-9737-ef7cf4690bea'::uuid, 'Phòng 16', '2D'),
  ('deb38226-df6f-55d4-add1-b47afa52278f'::uuid, 'Phòng 17', '2D'),
  ('24997566-9b92-5f5c-9b48-4a3da9ff6f4c'::uuid, 'Phòng 18', '2D'),
  ('23104429-2e4a-5fa5-b08b-dd3744994ec8'::uuid, 'Phòng 19', '2D'),
  ('b8a2f977-b271-52bc-8134-dc81faa4e633'::uuid, 'Phòng 20', '2D'),
  ('30c9efdb-46c5-5d14-bb1c-37981587ca6d'::uuid, 'Phòng 21', '2D'),
  ('423c2e68-49f1-50f6-af9e-87b1bb47853b'::uuid, 'Phòng 22', '2D')
), inserted AS (
  INSERT INTO rooms (public_id, name, format, row_count, column_count, layout_version, status)
  SELECT public_id, name, format, 8, 16, 1, 'ACTIVE' FROM wanted
  ON CONFLICT DO NOTHING
  RETURNING id, name
)
SELECT id, name FROM inserted;

INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label, is_active)
SELECT r.id, t.id, p.row_n, p.col_n, p.label, NOT (r.name = 'Phòng 12' AND p.label = 'F8')
FROM new_rooms r
CROSS JOIN (
  SELECT row_n,
         CASE WHEN seat_n <= 3 THEN seat_n WHEN seat_n <= 11 THEN seat_n + 1 ELSE seat_n + 2 END AS col_n,
         chr(64 + row_n) || seat_n AS label,
         CASE WHEN row_n >= 4 AND seat_n BETWEEN 4 AND 11 THEN 'VIP' ELSE 'REGULAR' END AS type_name
  FROM generate_series(1, 7) AS row_n CROSS JOIN generate_series(1, 14) AS seat_n
  UNION ALL
  SELECT 8, 3 * seat_n - 1, 'H' || seat_n, 'SWEETBOX' FROM generate_series(1, 5) AS seat_n
) p
JOIN seat_types t ON t.name = p.type_name;

INSERT INTO room_layout_versions (room_id, layout_version, row_count, column_count, seats_snapshot)
SELECT r.id, 1, 8, 16, jsonb_agg(jsonb_build_object(
         'seatId', s.public_id, 'row', s.row_index, 'number', s.col_index, 'label', s.label, 'type', t.name,
         'operationalStatus', CASE WHEN s.is_active THEN 'ACTIVE' ELSE 'OUT_OF_SERVICE' END
       ) ORDER BY s.row_index, s.col_index)
FROM new_rooms r
JOIN seats s ON s.room_id = r.id
JOIN seat_types t ON t.id = s.seat_type_id
GROUP BY r.id;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM new_rooms r WHERE (SELECT count(*) FROM seats s WHERE s.room_id = r.id) <> 103) THEN
    RAISE EXCEPTION 'every new demo room needs 103 seats';
  END IF;
END;
$$;
COMMIT;
