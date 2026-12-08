-- Run on the UC0609 seed. Roll back every probe; preserve the historical payment.
BEGIN;
DO $$
DECLARE payment_id BIGINT;
BEGIN
  SELECT id INTO STRICT payment_id FROM payments WHERE transaction_ref='UC0609-HISTORY';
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
