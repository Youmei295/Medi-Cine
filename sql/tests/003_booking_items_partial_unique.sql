-- Expect: two ACTIVE booking_items for same showtime_seat blocked;
-- after RELEASED, a new ACTIVE item is allowed.
BEGIN;

DO $$
DECLARE
  rejected boolean := false;
  uid BIGINT;
  sid BIGINT;
  ssid BIGINT;
  hid1 BIGINT;
  hid2 BIGINT;
  qid1 BIGINT;
  qid2 BIGINT;
  bid1 BIGINT;
  bid2 BIGINT;
  item1 BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id, showtime_id INTO ssid, sid FROM showtime_seats WHERE status = 'AVAILABLE' ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid1;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid1, sid, 1, 100000, 0, 100000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid1;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid1, qid1, '{}'::jsonb, 100000, 0, 100000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO bid1;

  INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status)
  VALUES (bid1, ssid, 100000, 0, 100000, 'ACTIVE')
  RETURNING id INTO item1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid2;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid2, sid, 1, 100000, 0, 100000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid2;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid2, qid2, '{}'::jsonb, 100000, 0, 100000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO bid2;

  BEGIN
    INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status)
    VALUES (bid2, ssid, 100000, 0, 100000, 'ACTIVE');
  EXCEPTION
    WHEN unique_violation THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'expected unique_violation for two ACTIVE booking_items';
  END IF;

  UPDATE booking_items SET status = 'RELEASED' WHERE id = item1;

  INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status)
  VALUES (bid2, ssid, 100000, 0, 100000, 'ACTIVE');
END;
$$;

ROLLBACK;
