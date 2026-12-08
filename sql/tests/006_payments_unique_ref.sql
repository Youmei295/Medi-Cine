-- Expect: duplicate (gateway, transaction_ref) rejected across distinct bookings
BEGIN;

DO $$
DECLARE
  rejected boolean := false;
  uid BIGINT;
  sid BIGINT;
  hid1 BIGINT;
  hid2 BIGINT;
  qid1 BIGINT;
  qid2 BIGINT;
  bid1 BIGINT;
  bid2 BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id INTO sid FROM showtimes ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid1;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid1, sid, 1, 50000, 0, 50000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid1;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid1, qid1, '{}'::jsonb, 50000, 0, 50000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO bid1;

  INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
  VALUES (bid1, 'MOCK_GATEWAY', 'TX-DUP-001', 50000, 'PENDING', now() + interval '10 minutes');

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid2;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid2, sid, 1, 50000, 0, 50000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid2;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid2, qid2, '{}'::jsonb, 50000, 0, 50000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO bid2;

  BEGIN
    INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
    VALUES (bid2, 'MOCK_GATEWAY', 'TX-DUP-001', 50000, 'PENDING', now() + interval '10 minutes');
  EXCEPTION
    WHEN unique_violation THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'expected unique_violation on payments(gateway, transaction_ref)';
  END IF;
END;
$$;

ROLLBACK;
