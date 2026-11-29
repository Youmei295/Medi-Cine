-- Expect: one admission per ticket + unique (scanned_by, attempt_id) (ADR-06)
BEGIN;

DO $$
DECLARE
  rejected_ticket boolean := false;
  rejected_attempt boolean := false;
  uid BIGINT;
  staff_id BIGINT;
  sid BIGINT;
  ssid BIGINT;
  hid BIGINT;
  qid BIGINT;
  bid BIGINT;
  item_id BIGINT;
  tid BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'CUSTOMER' LIMIT 1;
  SELECT id INTO staff_id FROM users WHERE role = 'STAFF' LIMIT 1;
  SELECT id, showtime_id INTO ssid, sid FROM showtime_seats WHERE status = 'AVAILABLE' ORDER BY id LIMIT 1;

  INSERT INTO seat_holds (user_id, showtime_id, status, expires_at)
  VALUES (uid, sid, 'CONSUMED', now() + interval '10 minutes')
  RETURNING id INTO hid;

  INSERT INTO quotes (hold_id, showtime_id, pricing_version, subtotal, discount_amount, total_amount, snapshot, expires_at)
  VALUES (hid, sid, 1, 80000, 0, 80000, '{}'::jsonb, now() + interval '10 minutes')
  RETURNING id INTO qid;

  INSERT INTO bookings (user_id, hold_id, quote_id, quote_snapshot, subtotal, discount_amount, total_amount, status, expires_at)
  VALUES (uid, hid, qid, '{}'::jsonb, 80000, 0, 80000, 'SUCCESS', now() + interval '10 minutes')
  RETURNING id INTO bid;

  INSERT INTO booking_items (booking_id, showtime_seat_id, unit_price, discount_amount, price, status)
  VALUES (bid, ssid, 80000, 0, 80000, 'ACTIVE')
  RETURNING id INTO item_id;

  INSERT INTO tickets (booking_item_id, qr_code, status)
  VALUES (item_id, 'QR-ADMIT-001', 'UNUSED')
  RETURNING id INTO tid;

  -- Preview scans (is_admission = FALSE) can repeat freely
  INSERT INTO ticket_scans (ticket_id, showtime_id, scanned_by, scanned_code, result, reason, is_admission)
  VALUES (tid, sid, staff_id, 'QR-ADMIT-001', 'VALID', 'NONE', FALSE);

  -- First admission succeeds
  INSERT INTO ticket_scans (ticket_id, showtime_id, attempt_id, scanned_by, scanned_code, result, reason, is_admission)
  VALUES (tid, sid, 'att_001', staff_id, 'QR-ADMIT-001', 'VALID', 'NONE', TRUE);

  -- Second admission for same ticket with different attempt_id must fail
  BEGIN
    INSERT INTO ticket_scans (ticket_id, showtime_id, attempt_id, scanned_by, scanned_code, result, reason, is_admission)
    VALUES (tid, sid, 'att_002', staff_id, 'QR-ADMIT-001', 'VALID', 'NONE', TRUE);
  EXCEPTION
    WHEN unique_violation THEN
      rejected_ticket := true;
  END;

  IF NOT rejected_ticket THEN
    RAISE EXCEPTION 'expected unique_violation for second admission on same ticket';
  END IF;

  -- Reusing same (scanned_by, attempt_id) even on non-admission scan must fail
  BEGIN
    INSERT INTO ticket_scans (ticket_id, showtime_id, attempt_id, scanned_by, scanned_code, result, reason, is_admission)
    VALUES (NULL, sid, 'att_001', staff_id, 'UNKNOWN', 'INVALID', 'NOT_FOUND', FALSE);
  EXCEPTION
    WHEN unique_violation THEN
      rejected_attempt := true;
  END;

  IF NOT rejected_attempt THEN
    RAISE EXCEPTION 'expected unique_violation on ticket_scans(scanned_by, attempt_id)';
  END IF;
END;
$$;

ROLLBACK;
