-- Create a payment for these URL probes and roll it back with the transaction.
BEGIN;
DO $$
DECLARE
  customer_id BIGINT;
  show_id BIGINT;
  hold_id_for_test BIGINT;
  quote_id_for_test BIGINT;
  booking_id_for_test BIGINT;
  payment_id BIGINT;
BEGIN
  SELECT id INTO STRICT customer_id FROM users WHERE role='CUSTOMER' ORDER BY id LIMIT 1;
  SELECT id INTO STRICT show_id FROM showtimes ORDER BY id LIMIT 1;
  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (customer_id, show_id, 'CONSUMED', now() + interval '10 minutes') RETURNING id INTO hold_id_for_test;
  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, total_amount, snapshot, expires_at)
  VALUES (hold_id_for_test, show_id, 1, 65000, 65000, '{}', now() + interval '10 minutes') RETURNING id INTO quote_id_for_test;
  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, total_amount, status, expires_at)
  VALUES (customer_id, hold_id_for_test, quote_id_for_test, '{}', 65000, 65000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO booking_id_for_test;
  INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
  VALUES (booking_id_for_test, 'MOCK_GATEWAY', 'TEST-CHECKOUT-URL', 65000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO payment_id;
  UPDATE payments SET checkout_url='http://localhost:8787/checkout?providerRef=test' WHERE id=payment_id;
  UPDATE payments SET checkout_url='http://127.0.0.1:8787/checkout' WHERE id=payment_id;
  UPDATE payments SET checkout_url='http://[::1]:8787/checkout' WHERE id=payment_id;
  UPDATE payments SET checkout_url='https://gateway.example.invalid/checkout' WHERE id=payment_id;
  BEGIN
    UPDATE payments SET checkout_url='http://remote.example.invalid/checkout' WHERE id=payment_id;
    RAISE EXCEPTION 'Expected rejection of remote HTTP';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE payments SET checkout_url='http://localhost.evil.invalid/checkout' WHERE id=payment_id;
    RAISE EXCEPTION 'Expected rejection of deceptive loopback host';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
ROLLBACK;
