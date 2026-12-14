-- Legacy payment-test catalogue for a disposable database with 001_seed.sql applied.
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
   'https://example.com/p/night.jpg', 'https://example.com/t/night',  ARRAY['2D', 'IMAX'], 'NOW_SHOWING'),
  (2, 'Quiet Harbor', 'A coastal town hides a long-kept secret.', 105, 'T13', '2026-02-01',
   'https://example.com/p/harbor.jpg', 'https://example.com/t/harbor', ARRAY['2D'],         'NOW_SHOWING')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('movies', 'id'), GREATEST((SELECT MAX(id) FROM movies), 1));

INSERT INTO movie_genres (movie_id, genre_id)
VALUES
  (1, 1), (1, 2),
  (2, 2)
ON CONFLICT DO NOTHING;

-- Two non-overlapping future ACTIVE showtimes in Room A (15-min cleaning interval).
-- Room A's evening slots on Dec 11-13 are reserved for the fixed web demo in 005.
WITH target_day AS (
  SELECT (now() AT TIME ZONE 'UTC')::date + 2 AS day
), base_day AS (
  SELECT (CASE WHEN day BETWEEN date '2026-12-11' AND date '2026-12-13'
               THEN date '2026-12-14' ELSE day END)::timestamp AT TIME ZONE 'UTC' AS d
  FROM target_day
)
INSERT INTO showtimes (
  id, movie_id, room_id, start_time, end_time,
  pricing_category, cleaning_minutes, occupied_until,
  layout_version, capacity_snapshot, status,
  cancellation_status, cancellation_reason, cancelled_at, cancelled_by
)
OVERRIDING SYSTEM VALUE
SELECT
  v.id, v.movie_id, v.room_id,
  b.d + v.start_offset,
  b.d + v.end_offset,
  v.pricing_category, 15,
  b.d + v.end_offset + interval '15 minutes',
  1, 20, 'ACTIVE',
  'NONE', NULL, NULL, NULL
FROM base_day b
CROSS JOIN (
  VALUES
    (1, 1, 1, interval '10 hours', interval '12 hours',             'EARLY'),
    (2, 2, 1, interval '13 hours', interval '14 hours 45 minutes',  'WEEKDAY')
) AS v(id, movie_id, room_id, start_offset, end_offset, pricing_category)
ON CONFLICT (id) DO UPDATE SET
  movie_id            = EXCLUDED.movie_id,
  room_id             = EXCLUDED.room_id,
  start_time          = EXCLUDED.start_time,
  end_time            = EXCLUDED.end_time,
  pricing_category    = EXCLUDED.pricing_category,
  cleaning_minutes    = EXCLUDED.cleaning_minutes,
  occupied_until      = EXCLUDED.occupied_until,
  layout_version      = EXCLUDED.layout_version,
  capacity_snapshot   = EXCLUDED.capacity_snapshot,
  status              = EXCLUDED.status,
  cancellation_status = EXCLUDED.cancellation_status,
  cancellation_reason = EXCLUDED.cancellation_reason,
  cancelled_at        = EXCLUDED.cancelled_at,
  cancelled_by        = EXCLUDED.cancelled_by;

SELECT setval(pg_get_serial_sequence('showtimes', 'id'), GREATEST((SELECT MAX(id) FROM showtimes), 1));

-- showtime_seats for both showtimes
INSERT INTO showtime_seats (showtime_id, seat_id, status, held_hold_id, held_until)
SELECT st.id, s.id, 'AVAILABLE', NULL, NULL
FROM showtimes st
JOIN seats s ON s.room_id = st.room_id AND s.retired_at IS NULL
WHERE st.id IN (1, 2)
ON CONFLICT (showtime_id, seat_id) DO NOTHING;
