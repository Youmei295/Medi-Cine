-- Verify refresh_tokens constraints, sessions.family_id, payment_events.provider_event_id uniqueness,
-- and anti-hold-hogging system_settings defaults. Everything rolls back.
BEGIN;
DO $$
DECLARE
  customer_id BIGINT;
  fam UUID := gen_random_uuid();
  tok1_id BIGINT;
  tok2_id BIGINT;
  show_id BIGINT;
  hold_id_for_test BIGINT;
  quote_id_for_test BIGINT;
  booking_id_for_test BIGINT;
  pay_id BIGINT;
  val_per_show TEXT;
  val_total TEXT;
BEGIN
  SELECT id INTO STRICT customer_id FROM users WHERE role = 'CUSTOMER' ORDER BY id LIMIT 1;

  -- Valid refresh token pair and replacement chain
  INSERT INTO refresh_tokens (family_id, user_id, token_hash, expires_at)
  VALUES (fam, customer_id, repeat('a', 64), now() + interval '7 days')
  RETURNING id INTO tok1_id;

  INSERT INTO refresh_tokens (family_id, user_id, token_hash, expires_at)
  VALUES (fam, customer_id, repeat('b', 64), now() + interval '7 days')
  RETURNING id INTO tok2_id;

  UPDATE refresh_tokens SET replaced_by_id = tok2_id, revoked_at = now() WHERE id = tok1_id;

  -- Duplicate token_hash rejected
  BEGIN
    INSERT INTO refresh_tokens (family_id, user_id, token_hash, expires_at)
    VALUES (fam, customer_id, repeat('a', 64), now() + interval '7 days');
    RAISE EXCEPTION 'Expected duplicate token_hash rejection';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- expires_at <= created_at rejected
  BEGIN
    INSERT INTO refresh_tokens (family_id, user_id, token_hash, created_at, expires_at)
    VALUES (fam, customer_id, repeat('c', 64), now(), now());
    RAISE EXCEPTION 'Expected ck_refresh_tokens_expires_after_created violation';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Invalid replaced_by_id FK rejected
  BEGIN
    INSERT INTO refresh_tokens (family_id, user_id, token_hash, replaced_by_id, expires_at)
    VALUES (fam, customer_id, repeat('d', 64), -99999, now() + interval '7 days');
    RAISE EXCEPTION 'Expected fk_refresh_tokens_replaced_by_id violation';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- sessions accepts family_id
  INSERT INTO sessions (user_id, token_hash, expires_at, family_id)
  VALUES (customer_id, repeat('e', 64), now() + interval '15 minutes', fam);

  -- payment_events partial unique index on (payment_id, provider_event_id)
  SELECT id INTO STRICT show_id FROM showtimes ORDER BY id LIMIT 1;
  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (customer_id, show_id, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hold_id_for_test;
  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, total_amount, snapshot, expires_at)
  VALUES (hold_id_for_test, show_id, 1, 65000, 65000, '{}', now() + interval '10 minutes')
  RETURNING id INTO quote_id_for_test;
  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, total_amount, status, expires_at)
  VALUES (customer_id, hold_id_for_test, quote_id_for_test, '{}', 65000, 65000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO booking_id_for_test;
  INSERT INTO payments (booking_id, gateway, transaction_ref, amount, status, expires_at)
  VALUES (booking_id_for_test, 'MOCK_GATEWAY', 'TEST-EVT-DEDUP', 65000, 'PENDING', now() + interval '10 minutes')
  RETURNING id INTO pay_id;

  INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at, provider_event_id, key_id)
  VALUES (pay_id, 'TX1', repeat('1', 64), 'SUCCESS', 65000, '{}', now(), 'evt-unique-001', 'k1');

  BEGIN
    INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at, provider_event_id, key_id)
    VALUES (pay_id, 'TX1', repeat('2', 64), 'SUCCESS', 65000, '{}', now(), 'evt-unique-001', 'k1');
    RAISE EXCEPTION 'Expected duplicate provider_event_id rejection';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- NULL provider_event_id remains allowed multiple times (legacy events)
  INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at)
  VALUES (pay_id, 'TX2', repeat('3', 64), 'SUCCESS', 65000, '{}', now());
  INSERT INTO payment_events (payment_id, provider_txn_no, payload_fingerprint, outcome, amount, raw_payload, occurred_at)
  VALUES (pay_id, 'TX3', repeat('4', 64), 'SUCCESS', 65000, '{}', now());

  -- system_settings defaults exist
  SELECT value::text INTO STRICT val_per_show FROM system_settings WHERE key = 'max_active_holds_per_showtime_per_customer';
  SELECT value::text INTO STRICT val_total FROM system_settings WHERE key = 'max_active_holds_per_customer';
  IF val_per_show <> '1' OR val_total <> '2' THEN
    RAISE EXCEPTION 'Unexpected hold limit defaults: per_show=%, total=%', val_per_show, val_total;
  END IF;
END $$;
ROLLBACK;
