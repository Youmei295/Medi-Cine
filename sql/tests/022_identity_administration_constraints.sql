-- Expect: idempotency_secret singleton, normalized identity uniqueness, partial unique indexes & showtime_seat_label (019_identity_administration)
BEGIN;

DO $$
DECLARE
  rejected_singleton_dup boolean := false;
  rejected_singleton_false boolean := false;
  rejected_email_norm boolean := false;
  rejected_movie_norm boolean := false;
  rejected_cancel_notif boolean := false;
  rejected_pending_refund boolean := false;
  uid BIGINT;
  sid BIGINT;
  seat_id BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
  pid BIGINT;
  seat_lbl TEXT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT sh.id, s.id INTO sid, seat_id
  FROM showtimes sh
  JOIN seats s ON s.room_id = sh.room_id
  ORDER BY sh.id, s.id
  LIMIT 1;

  -- 1. idempotency_secret singleton enforcement
  BEGIN
    INSERT INTO idempotency_secret DEFAULT VALUES;
  EXCEPTION
    WHEN unique_violation THEN
      rejected_singleton_dup := true;
  END;
  IF NOT rejected_singleton_dup THEN
    RAISE EXCEPTION 'expected unique_violation for second idempotency_secret row';
  END IF;

  BEGIN
    INSERT INTO idempotency_secret (singleton) VALUES (FALSE);
  EXCEPTION
    WHEN check_violation THEN
      rejected_singleton_false := true;
  END;
  IF NOT rejected_singleton_false THEN
    RAISE EXCEPTION 'expected check_violation for idempotency_secret(singleton=FALSE)';
  END IF;

  -- 2. uq_users_email_normalized
  INSERT INTO users (email, password_hash, full_name, role)
  VALUES ('norm.test@example.com', 'hash', 'Norm Test', 'CUSTOMER');

  BEGIN
    INSERT INTO users (email, password_hash, full_name, role)
    VALUES ('  NORM.TEST@Example.COM  ', 'hash', 'Norm Dup', 'CUSTOMER');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_email_norm := true;
  END;
  IF NOT rejected_email_norm THEN
    RAISE EXCEPTION 'expected unique_violation on uq_users_email_normalized';
  END IF;

  -- 3. uq_movies_identity
  INSERT INTO movies (title, duration_min, age_rating, status)
  VALUES ('The Matrix Test', 136, 'T16', 'NOW_SHOWING');

  BEGIN
    INSERT INTO movies (title, duration_min, age_rating, status)
    VALUES ('  the   matrix   test ', 136, 'T16', 'COMING_SOON');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_movie_norm := true;
  END;
  IF NOT rejected_movie_norm THEN
    RAISE EXCEPTION 'expected unique_violation on uq_movies_identity';
  END IF;

  -- 4. uq_cancel_notification
  INSERT INTO notifications (user_id, type, title, summary, details, related_type, related_id)
  VALUES (uid, 'SHOWTIME_CANCELLED', 'Cancelled', 'Summary', 'Details', 'SHOWTIME', sid);

  BEGIN
    INSERT INTO notifications (user_id, type, title, summary, details, related_type, related_id)
    VALUES (uid, 'SHOWTIME_CANCELLED', 'Cancelled Again', 'Summary 2', 'Details 2', 'SHOWTIME', sid);
  EXCEPTION
    WHEN unique_violation THEN
      rejected_cancel_notif := true;
  END;
  IF NOT rejected_cancel_notif THEN
    RAISE EXCEPTION 'expected unique_violation on uq_cancel_notification';
  END IF;

  -- 5. uq_pending_full_refund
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
  VALUES (bid, 'MOCK_GATEWAY', 'TX-ID-019', 80000, 'SUCCESS', now() + interval '10 minutes')
  RETURNING id INTO pid;

  INSERT INTO refunds (payment_id, processed_by, amount, reason, status)
  VALUES (pid, NULL, 80000, 'Showtime cancelled', 'AWAITING_APPROVAL');

  BEGIN
    INSERT INTO refunds (payment_id, processed_by, amount, reason, status)
    VALUES (pid, NULL, 80000, 'Duplicate refund', 'AWAITING_APPROVAL');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_pending_refund := true;
  END;
  IF NOT rejected_pending_refund THEN
    RAISE EXCEPTION 'expected unique_violation on uq_pending_full_refund';
  END IF;

  -- 6. showtime_seat_label returns non-null label
  seat_lbl := showtime_seat_label(sid, seat_id);
  IF seat_lbl IS NULL OR length(btrim(seat_lbl)) = 0 THEN
    RAISE EXCEPTION 'expected non-empty label from showtime_seat_label';
  END IF;
END;
$$;

ROLLBACK;
