-- Expect: HELD without held_until or held_hold_id rejected
BEGIN;

DO $$
DECLARE
  rejected boolean := false;
  sid BIGINT;
  seat BIGINT;
  uid BIGINT;
  hid BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id INTO sid FROM showtimes ORDER BY occupied_until DESC, id LIMIT 1;

  INSERT INTO showtimes (
    movie_id, room_id, start_time, end_time, pricing_category,
    cleaning_minutes, occupied_until, layout_version, status
  )
  SELECT movie_id, room_id, start_time + interval '1 day', end_time + interval '1 day',
         pricing_category, cleaning_minutes, occupied_until + interval '1 day', layout_version, 'DRAFT'
  FROM showtimes WHERE id = sid
  RETURNING id INTO sid;

  SELECT id INTO seat FROM seats
  WHERE room_id = (SELECT room_id FROM showtimes WHERE id = sid)
    AND retired_at IS NULL
  LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'ACTIVE', now() + interval '10 minutes')
  RETURNING id INTO hid;

  BEGIN
    INSERT INTO showtime_seats (showtime_id, seat_id, status, held_hold_id, held_until)
    VALUES (sid, seat, 'HELD', hid, NULL);
  EXCEPTION
    WHEN check_violation THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'expected check_violation for HELD without held_until';
  END IF;
END;
$$;

ROLLBACK;
