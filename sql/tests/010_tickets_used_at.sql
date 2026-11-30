-- Expect: used_at set while status=UNUSED rejected
BEGIN;

DO $$
DECLARE
  rejected boolean := false;
  uid BIGINT;
  sid BIGINT;
  ssid BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
  item_id BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id, showtime_id INTO ssid, sid FROM showtime_seats WHERE status = 'AVAILABLE' ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid, sid, 1, 70000, 0, 70000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid, qid, '{}'::jsonb, 70000, 0, 70000, 'SUCCESS', now() + interval '10 minutes')
  RETURNING id INTO bid;

  INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status)
  VALUES (bid, ssid, 70000, 0, 70000, 'ACTIVE')
  RETURNING id INTO item_id;

  BEGIN
    INSERT INTO tickets (booking_item_id, qr_code, status, used_at)
    VALUES (item_id, 'QR-USED-AT-INVALID', 'UNUSED', now());
  EXCEPTION
    WHEN check_violation THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'expected check_violation for used_at with status UNUSED';
  END IF;
END;
$$;

ROLLBACK;
