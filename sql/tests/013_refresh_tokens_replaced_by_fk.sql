-- Expect: sessions enforces user_id FK, unique token_hash, and expires_at > created_at (ADR-01)
BEGIN;

DO $$
DECLARE
  rejected_fk boolean := false;
  rejected_dup boolean := false;
  rejected_exp boolean := false;
  uid BIGINT;
BEGIN
  SELECT id INTO uid FROM users ORDER BY id LIMIT 1;

  INSERT INTO sessions (user_id, token_hash, expires_at)
  VALUES (uid, 'hash-sess-base-001', now() + interval '8 hours');

  BEGIN
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (uid, 'hash-sess-base-001', now() + interval '8 hours');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_dup := true;
  END;

  BEGIN
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (uid + 999999, 'hash-sess-bad-user', now() + interval '8 hours');
  EXCEPTION
    WHEN foreign_key_violation THEN
      rejected_fk := true;
  END;

  BEGIN
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (uid, 'hash-sess-bad-exp', now() - interval '1 minute');
  EXCEPTION
    WHEN check_violation THEN
      rejected_exp := true;
  END;

  IF NOT (rejected_dup AND rejected_fk AND rejected_exp) THEN
    RAISE EXCEPTION 'expected sessions constraints to reject dup/fk/expired';
  END IF;
END;
$$;

ROLLBACK;
