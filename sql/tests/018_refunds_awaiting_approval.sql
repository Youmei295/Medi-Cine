-- Expect: refunds AWAITING_APPROVAL allows NULL processed_by; PENDING requires processed_by (Q-03/Q-05)
BEGIN;

DO $$
DECLARE
  rejected boolean := false;
  uid BIGINT;
  sid BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
  pid BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id INTO sid FROM showtimes ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid, sid, 1, 80000, 0, 80000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid, qid, '{}'::jsonb, 80000, 0, 80000, 'SUCCESS', now() + interval '10 minutes')
  RETURNING id INTO bid;

  INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
  VALUES (bid, 'MOCK_GATEWAY', 'TX-REFUND-001', 80000, 'SUCCESS', now() + interval '10 minutes')
  RETURNING id INTO pid;

  -- AWAITING_APPROVAL with NULL processed_by is allowed
  INSERT INTO refunds (payment_id, processed_by, amount, reason, status)
  VALUES (pid, NULL, 80000, 'Showtime cancelled', 'AWAITING_APPROVAL');

  -- PENDING without processed_by must be rejected
  BEGIN
    INSERT INTO refunds (payment_id, processed_by, amount, reason, status)
    VALUES (pid, NULL, 80000, 'Missing processor', 'PENDING');
  EXCEPTION
    WHEN check_violation THEN
      rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'expected check_violation for PENDING refund with NULL processed_by';
  END IF;
END;
$$;

ROLLBACK;
