-- Overlap same room (including cleaning interval) blocked; adjacent at occupied_until OK;
-- other room OK; CANCELLED does not block.
BEGIN;

DO $$
DECLARE
  rejected_show boolean := false;
  rejected_clean boolean := false;
  mid BIGINT;
  room_a BIGINT;
  room_b BIGINT;
BEGIN
  SELECT id INTO mid FROM movies ORDER BY id LIMIT 1;
  SELECT id INTO room_a FROM rooms WHERE name = 'Room A';
  SELECT id INTO room_b FROM rooms WHERE name = 'Room B';

  -- Base showtime in Room A: 10:00-12:00 + 15m cleaning -> occupied [10:00, 12:15)
  INSERT INTO showtimes (
    movie_id, room_id, start_time, end_time, pricing_category,
    cleaning_minutes, occupied_until, layout_version, capacity_snapshot, status
  )
  VALUES (
    mid, room_a, '2026-11-28 10:00:00+00', '2026-11-28 12:00:00+00', 'EARLY',
    15, '2026-11-28 12:15:00+00', 1, 20, 'ACTIVE'
  );

  -- Overlapping with screening window (11:00-12:30 Room A) must fail
  BEGIN
    INSERT INTO showtimes (
      movie_id, room_id, start_time, end_time, pricing_category,
      cleaning_minutes, occupied_until, layout_version, capacity_snapshot, status
    )
    VALUES (
      mid, room_a, '2026-11-28 11:00:00+00', '2026-11-28 12:30:00+00', 'WEEKDAY',
      15, '2026-11-28 12:45:00+00', 1, 20, 'ACTIVE'
    );
  EXCEPTION
    WHEN exclusion_violation THEN
      rejected_show := true;
  END;

  IF NOT rejected_show THEN
    RAISE EXCEPTION 'expected exclusion_violation for overlapping showtimes';
  END IF;

  -- Starting inside cleaning window (12:05 < 12:15) must also fail
  BEGIN
    INSERT INTO showtimes (
      movie_id, room_id, start_time, end_time, pricing_category,
      cleaning_minutes, occupied_until, layout_version, capacity_snapshot, status
    )
    VALUES (
      mid, room_a, '2026-11-28 12:05:00+00', '2026-11-28 12:40:00+00', 'WEEKDAY',
      15, '2026-11-28 12:55:00+00', 1, 20, 'ACTIVE'
    );
  EXCEPTION
    WHEN exclusion_violation THEN
      rejected_clean := true;
  END;

  IF NOT rejected_clean THEN
    RAISE EXCEPTION 'expected exclusion_violation when overlapping cleaning window';
  END IF;

  -- Adjacent: starts exactly at occupied_until (12:15) — allowed
  INSERT INTO showtimes (
    movie_id, room_id, start_time, end_time, pricing_category,
    cleaning_minutes, occupied_until, layout_version, capacity_snapshot, status
  )
  VALUES (
    mid, room_a, '2026-11-28 12:15:00+00', '2026-11-28 12:45:00+00', 'WEEKDAY',
    15, '2026-11-28 13:00:00+00', 1, 20, 'ACTIVE'
  );

  -- Same wall-clock window in another room — allowed
  INSERT INTO showtimes (
    movie_id, room_id, start_time, end_time, pricing_category,
    cleaning_minutes, occupied_until, layout_version, capacity_snapshot, status
  )
  VALUES (
    mid, room_b, '2026-11-28 10:00:00+00', '2026-11-28 12:00:00+00', 'EARLY',
    15, '2026-11-28 12:15:00+00', 1, 20, 'ACTIVE'
  );

  -- CANCELLED overlapping does not block a new ACTIVE
  INSERT INTO showtimes (
    movie_id, room_id, start_time, end_time, pricing_category,
    cleaning_minutes, occupied_until, layout_version, capacity_snapshot,
    status, cancellation_status
  )
  VALUES (
    mid, room_b, '2026-11-29 10:00:00+00', '2026-11-29 12:00:00+00', 'WEEKDAY',
    15, '2026-11-29 12:15:00+00', 1, 20, 'CANCELLED', 'COMPLETED'
  );

  INSERT INTO showtimes (
    movie_id, room_id, start_time, end_time, pricing_category,
    cleaning_minutes, occupied_until, layout_version, capacity_snapshot, status
  )
  VALUES (
    mid, room_b, '2026-11-29 10:30:00+00', '2026-11-29 11:30:00+00', 'WEEKDAY',
    15, '2026-11-29 11:45:00+00', 1, 20, 'ACTIVE'
  );
END;
$$;

ROLLBACK;
