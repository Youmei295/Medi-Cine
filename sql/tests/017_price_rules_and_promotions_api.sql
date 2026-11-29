-- Expect: price_rules unique (seat_type_id, category); promotions PERCENTAGE <= 10000 bps
BEGIN;

DO $$
DECLARE
  rejected_pr boolean := false;
  rejected_bps boolean := false;
  stid BIGINT;
BEGIN
  SELECT id INTO stid FROM seat_types WHERE name = 'REGULAR';

  BEGIN
    INSERT INTO price_rules (seat_type_id, category, price)
    VALUES (stid, 'WEEKDAY', 99000);
  EXCEPTION
    WHEN unique_violation THEN
      rejected_pr := true;
  END;

  IF NOT rejected_pr THEN
    RAISE EXCEPTION 'expected unique_violation on price_rules(seat_type_id, category)';
  END IF;

  BEGIN
    INSERT INTO promotions (
      code, name, discount_type, discount_value, min_order,
      start_at, end_at, active
    )
    VALUES (
      'BADBPS', 'Over 100%', 'PERCENTAGE', 10001, 0,
      '2026-01-01 00:00:00+00', '2026-12-31 00:00:00+00', TRUE
    );
  EXCEPTION
    WHEN check_violation THEN
      rejected_bps := true;
  END;

  IF NOT rejected_bps THEN
    RAISE EXCEPTION 'expected check_violation for PERCENTAGE > 10000 bps';
  END IF;
END;
$$;

ROLLBACK;
