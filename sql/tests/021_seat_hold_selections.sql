-- Expect: seat_hold_selections PK uniqueness & new quote/payment columns (018_hold_selections)
BEGIN;

DO $$
DECLARE
  rejected_dup boolean := false;
  uid BIGINT;
  sid BIGINT;
  ssid BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id, showtime_id INTO ssid, sid FROM showtime_seats WHERE status = 'AVAILABLE' ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'ACTIVE', now() + interval '10 minutes')
  RETURNING id INTO hid;

  INSERT INTO seat_hold_selections (hold_id, showtime_seat_id)
  VALUES (hid, ssid);

  -- Duplicate (hold_id, showtime_seat_id) must fail PK constraint
  BEGIN
    INSERT INTO seat_hold_selections (hold_id, showtime_seat_id)
    VALUES (hid, ssid);
  EXCEPTION
    WHEN unique_violation THEN
      rejected_dup := true;
  END;

  IF NOT rejected_dup THEN
    RAISE EXCEPTION 'expected unique_violation for duplicate seat_hold_selections';
  END IF;

  -- quotes.seat_price_versions and payments.provider_merchant_code accept values
  INSERT INTO quotes (hold_id, showtime_id, pricing_version, seat_price_versions, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid, sid, 1, ARRAY[1], 80000, 0, 80000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid, qid, '{}'::jsonb, 80000, 0, 80000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO bid;

  INSERT INTO payments (booking_id, gateway, transaction_ref, provider_merchant_code, amount, status, expires_at)
  VALUES (bid, 'MOCK_GATEWAY', 'TX-HOLD-SEL-001', 'MC_TEST_01', 80000, 'SUCCESS', now() + interval '10 minutes');
END;
$$;

ROLLBACK;
