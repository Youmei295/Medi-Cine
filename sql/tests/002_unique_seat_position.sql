-- Expect: duplicate (room_id, row_index, col_index) and duplicate (room_id, label) rejected while active
BEGIN;

DO $$
DECLARE
  rejected_pos boolean := false;
  rejected_lbl boolean := false;
  rid BIGINT;
  stid BIGINT;
BEGIN
  SELECT id INTO rid FROM rooms ORDER BY id LIMIT 1;
  SELECT id INTO stid FROM seat_types ORDER BY id LIMIT 1;

  INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label)
  VALUES (rid, stid, 99, 99, 'Z99');

  BEGIN
    INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label)
    VALUES (rid, stid, 99, 99, 'Z100');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_pos := true;
  END;

  IF NOT rejected_pos THEN
    RAISE EXCEPTION 'expected unique_violation on seats(room_id, row_index, col_index)';
  END IF;

  BEGIN
    INSERT INTO seats (room_id, seat_type_id, row_index, col_index, label)
    VALUES (rid, stid, 99, 100, 'Z99');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_lbl := true;
  END;

  IF NOT rejected_lbl THEN
    RAISE EXCEPTION 'expected unique_violation on seats(room_id, label)';
  END IF;
END;
$$;

ROLLBACK;
