-- Expect: payment_domain_events payload/version checks & immutable booking price snapshot (017_booking_payment_domain_events)
BEGIN;

DO $$
DECLARE
  rejected_missing_reason boolean := false;
  rejected_mismatch boolean := false;
  rejected_dup_ver boolean := false;
  rejected_price_update boolean := false;
  uid BIGINT;
  sid BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
  pid BIGINT;
  p_pub UUID;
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
  VALUES (uid, hid, qid, '{}'::jsonb, 80000, 0, 80000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO bid;

  INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
  VALUES (bid, 'MOCK_GATEWAY', 'TX-DOM-EVT-001', 80000, 'SUCCESS', now() + interval '10 minutes')
  RETURNING id, public_id INTO pid, p_pub;

  -- Valid EVT-PAYMENT-CONFIRMED succeeds
  INSERT INTO payment_domain_events (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload)
  VALUES (
    'EVT-PAYMENT-CONFIRMED',
    p_pub,
    1,
    now(),
    'corr-001',
    jsonb_build_object('paymentId', p_pub::text, 'bookingId', bid::text)
  );

  -- EVT-PAYMENT-FAILED without reason must fail CHECK constraint
  BEGIN
    INSERT INTO payment_domain_events (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload)
    VALUES (
      'EVT-PAYMENT-FAILED',
      p_pub,
      2,
      now(),
      'corr-002',
      jsonb_build_object('paymentId', p_pub::text, 'bookingId', bid::text)
    );
  EXCEPTION
    WHEN check_violation THEN
      rejected_missing_reason := true;
  END;

  IF NOT rejected_missing_reason THEN
    RAISE EXCEPTION 'expected check_violation for EVT-PAYMENT-FAILED without reason';
  END IF;

  -- Mismatched paymentId in payload must fail CHECK constraint
  BEGIN
    INSERT INTO payment_domain_events (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload)
    VALUES (
      'EVT-PAYMENT-CONFIRMED',
      p_pub,
      2,
      now(),
      'corr-003',
      jsonb_build_object('paymentId', gen_random_uuid()::text, 'bookingId', bid::text)
    );
  EXCEPTION
    WHEN check_violation THEN
      rejected_mismatch := true;
  END;

  IF NOT rejected_mismatch THEN
    RAISE EXCEPTION 'expected check_violation for mismatched payload paymentId';
  END IF;

  -- Duplicate (aggregate_id, aggregate_version) must fail UNIQUE constraint
  BEGIN
    INSERT INTO payment_domain_events (event_type, aggregate_id, aggregate_version, occurred_at, correlation_id, payload)
    VALUES (
      'EVT-PAYMENT-FAILED',
      p_pub,
      1,
      now(),
      'corr-004',
      jsonb_build_object('paymentId', p_pub::text, 'bookingId', bid::text, 'reason', 'DECLINED')
    );
  EXCEPTION
    WHEN unique_violation THEN
      rejected_dup_ver := true;
  END;

  IF NOT rejected_dup_ver THEN
    RAISE EXCEPTION 'expected unique_violation for duplicate (aggregate_id, aggregate_version)';
  END IF;

  -- Updating non-price fields (status) on bookings succeeds
  UPDATE bookings SET status = 'SUCCESS' WHERE id = bid;

  -- Updating price snapshot fields on bookings must be rejected by trigger (23514)
  BEGIN
    UPDATE bookings SET total_amount = 90000 WHERE id = bid;
  EXCEPTION
    WHEN check_violation THEN
      rejected_price_update := true;
  END;

  IF NOT rejected_price_update THEN
    RAISE EXCEPTION 'expected check_violation when mutating committed booking total_amount';
  END IF;
END;
$$;

ROLLBACK;
