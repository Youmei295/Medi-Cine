-- Expect: one logical payment per booking (ADR-06) + IPN fingerprint dedup (Q-01)
BEGIN;

DO $$
DECLARE
  rejected_pay boolean := false;
  rejected_ipn boolean := false;
  uid BIGINT;
  sid BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
  pid BIGINT;
  fp CHAR(64) := repeat('a', 64);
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
  VALUES (bid, 'MOCK_GATEWAY', 'TX-ONE-PAY-001', 80000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO pid;

  BEGIN
    INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
    VALUES (bid, 'MOCK_GATEWAY', 'TX-ONE-PAY-002', 80000, 'PENDING', now() + interval '10 minutes');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_pay := true;
  END;

  IF NOT rejected_pay THEN
    RAISE EXCEPTION 'expected unique_violation on payments.booking_id';
  END IF;

  INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at)
  VALUES (pid, 'VNP123', fp, 'SUCCESS', 80000, '{"responseCode":"00"}'::jsonb, now());

  BEGIN
    INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at)
    VALUES (pid, 'VNP123', fp, 'SUCCESS', 80000, '{"responseCode":"00"}'::jsonb, now());
  EXCEPTION
    WHEN unique_violation THEN
      rejected_ipn := true;
  END;

  IF NOT rejected_ipn THEN
    RAISE EXCEPTION 'expected unique_violation on payment_events(payment_id, payload_fingerprint)';
  END IF;

  -- Distinct conflicting fingerprint for the same payment IS allowed (for reconciliation)
  INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at)
  VALUES (pid, 'VNP124', repeat('b', 64), 'FAILED', 80000, '{"responseCode":"24"}'::jsonb, now());
END;
$$;

ROLLBACK;
