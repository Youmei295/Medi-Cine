-- Expect: total_amount != subtotal - discount_amount rejected
BEGIN;

DO $$
DECLARE
  rejected boolean := false;
  uid BIGINT;
  sid BIGINT;
  hid BIGINT;
  qid BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id INTO sid FROM showtimes ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid, sid, 1, 100000, 10000, 90000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid;

  BEGIN
    INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
    VALUES (uid, hid, qid, '{}'::jsonb, 100000, 10000, 95000, 'PENDING', now() + interval '10 minutes');
  EXCEPTION
    WHEN check_violation THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'expected check_violation for mismatched booking totals';
  END IF;
END;
$$;

ROLLBACK;
