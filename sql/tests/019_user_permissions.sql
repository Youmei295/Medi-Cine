-- Expect: user_permissions only accepts valid permissions and rejects duplicates (016_user_permissions)
BEGIN;

DO $$
DECLARE
  rejected_invalid boolean := false;
  rejected_dup boolean := false;
  uid BIGINT;
BEGIN
  SELECT id INTO uid FROM users WHERE role = 'STAFF' LIMIT 1;

  INSERT INTO user_permissions (user_id, permission)
  VALUES (uid, 'SHOWTIME_CANCEL'), (uid, 'REFUND_APPROVE')
  ON CONFLICT DO NOTHING;

  -- Invalid permission must fail CHECK constraint
  BEGIN
    INSERT INTO user_permissions (user_id, permission)
    VALUES (uid, 'INVALID_PERM');
  EXCEPTION
    WHEN check_violation THEN
      rejected_invalid := true;
  END;

  IF NOT rejected_invalid THEN
    RAISE EXCEPTION 'expected check_violation for invalid user permission';
  END IF;

  -- Duplicate (user_id, permission) must fail PK constraint
  BEGIN
    INSERT INTO user_permissions (user_id, permission)
    VALUES (uid, 'SHOWTIME_CANCEL');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_dup := true;
  END;

  IF NOT rejected_dup THEN
    RAISE EXCEPTION 'expected unique_violation for duplicate user permission';
  END IF;
END;
$$;

ROLLBACK;
