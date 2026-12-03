-- DEV ONLY. Gives the three seeded accounts a real Argon2id password hash so the
-- backend login (POST /api/v1/auth/sessions) works on a development database.
-- sql/seed/001_seed.sql keeps placeholder hashes on purpose (they never verify).
--
--   customer@example.com   CUSTOMER
--   staff@example.com      STAFF
--   admin@example.com      ADMIN  (+ SHOWTIME_CANCEL, REFUND_APPROVE)
--   password for all three: MediCine#Dev2026
--
-- Never run this against a shared or production database: the password is public.
-- Run with `make seed-dev-auth` after `make seed`. Safe to repeat.

DO $$
DECLARE
  updated INTEGER;
BEGIN
  UPDATE users
  SET password_hash = '$argon2id$v=19$m=19456,t=2,p=1$bWVkaS1jaW5lLWRldi1zYWx0$rVRyLzFTpttdsXSEplDVt6L51XOMukEM/+gsip0YUtE'
  WHERE email IN ('customer@example.com', 'staff@example.com', 'admin@example.com');
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated <> 3 THEN
    RAISE EXCEPTION 'Expected the 3 seeded accounts, found %. Run `make seed` first.', updated;
  END IF;
END
$$;

INSERT INTO user_permissions (user_id, permission)
SELECT id, permission
FROM users, (VALUES ('SHOWTIME_CANCEL'), ('REFUND_APPROVE')) AS grants (permission)
WHERE email = 'admin@example.com'
ON CONFLICT DO NOTHING;
