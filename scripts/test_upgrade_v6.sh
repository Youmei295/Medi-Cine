#!/usr/bin/env bash
# Verify upgrading a populated schema-v6 database (001-009) through 010-016,
# plus refreshable seed & --reset behavior on a clean temporary database.
# Always creates and drops temporary databases so the main dev DB is untouched.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

_ENV_POSTGRES_USER="${POSTGRES_USER:-}"
_ENV_POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-}"
_ENV_POSTGRES_DB="${POSTGRES_DB:-}"
_ENV_POSTGRES_HOST="${POSTGRES_HOST:-}"
_ENV_POSTGRES_PORT="${POSTGRES_PORT:-}"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

POSTGRES_USER="${_ENV_POSTGRES_USER:-${POSTGRES_USER:-medi_cine}}"
POSTGRES_PASSWORD="${_ENV_POSTGRES_PASSWORD:-${POSTGRES_PASSWORD:-}}"
POSTGRES_DB="${_ENV_POSTGRES_DB:-${POSTGRES_DB:-medi_cine}}"
POSTGRES_HOST="${_ENV_POSTGRES_HOST:-${POSTGRES_HOST:-localhost}}"
POSTGRES_PORT="${_ENV_POSTGRES_PORT:-${POSTGRES_PORT:-5432}}"

USE_COMPOSE=false
if [[ -z "${POSTGRES_CONTAINER:-}" ]] && docker compose ps --status running --services 2>/dev/null | grep -qx postgres; then
  USE_COMPOSE=true
fi

psql_on_db() {
  local target_db="$1"
  shift
  if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
    docker exec -i "$POSTGRES_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$target_db" "$@"
  elif [[ "$USE_COMPOSE" == "true" ]]; then
    docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$target_db" "$@"
  else
    PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 \
      -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "$POSTGRES_USER" -d "$target_db" "$@"
  fi
}

SUFFIX="$$_$(date +%s)"
UPGRADE_DB="medi_cine_upgrade_test_${SUFFIX}"
SEED_DB="medi_cine_seed_test_${SUFFIX}"

cleanup() {
  psql_on_db postgres -q -c "DROP DATABASE IF EXISTS \"${UPGRADE_DB}\" WITH (FORCE);" >/dev/null 2>&1 || true
  psql_on_db postgres -q -c "DROP DATABASE IF EXISTS \"${SEED_DB}\" WITH (FORCE);" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "==> [1/2] Testing populated v6 (001-009) -> API-aligned (010-016) upgrade in ${UPGRADE_DB}"
psql_on_db postgres -q -c "CREATE DATABASE \"${UPGRADE_DB}\";"

for file in sql/migrations/00[1-9]_*.sql; do
  psql_on_db "$UPGRADE_DB" -q -o /dev/null -f - < "$file"
done

# Populate legacy v6 data covering FINISHED showtime, PAID/CANCELLED/PENDING bookings,
# HELD seats (active + stale), duplicate payment attempts + REFUNDED payment, VALID ticket,
# and BOOKING_CONFIRMATION email log.
psql_on_db "$UPGRADE_DB" -q -o /dev/null <<'SQL'
INSERT INTO users (id, email, password_hash, full_name, phone, role, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'v6-customer@example.com', '$2b$12$FAKE_V6_CUST',  'V6 Customer', '0902000001', 'CUSTOMER', 'ACTIVE'),
  (2, 'v6-staff@example.com',    '$2b$12$FAKE_V6_STAFF', 'V6 Staff',    '0902000002', 'STAFF',    'ACTIVE'),
  (3, 'v6-admin@example.com',    '$2b$12$FAKE_V6_ADMIN', 'V6 Admin',    '0902000003', 'ADMIN',    'ACTIVE');

INSERT INTO movies (id, title, duration_min, age_rating, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'V6 Active Movie', 120, 'T13', 'NOW_SHOWING'),
  (2, 'V6 Ended Movie',  100, 'P',   'ENDED');

INSERT INTO rooms (id, name, format, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'V6 Room 1', '2D', 'ACTIVE'),
  (2, 'V6 Room 2', '3D', 'MAINTENANCE');

INSERT INTO seat_types (id, name)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'Standard'),
  (2, 'VIP'),
  (3, 'Couple');

INSERT INTO seats (id, room_id, seat_type_id, row_label, seat_number, col_index, is_active)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, 'A', 1, 1, TRUE),
  (2, 1, 1, 'A', 2, 2, TRUE),
  (3, 1, 2, 'A', 3, 4, TRUE),
  (4, 1, 2, 'A', 4, 5, TRUE);

INSERT INTO price_rules (seat_type_id, day_type, from_time, to_time, priority, effective_from, price)
VALUES
  (1, 'WEEKDAY', '08:00', '17:00', 1, '2026-01-01', 70000),
  (1, 'WEEKDAY', '17:00', '23:00', 5, '2026-01-01', 80000),
  (2, 'WEEKEND', '08:00', '23:00', 1, '2026-01-01', 140000);

INSERT INTO promotions (id, code, discount_type, discount_value, min_order, start_at, end_at, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 'V6SAVE10', 'PERCENT', 10, 0, '2026-01-01 00:00:00+00', '2027-01-01 00:00:00+00', 'ACTIVE'),
  (2, 'V6FLAT',   'FIXED',   20000, 50000, '2026-01-01 00:00:00+00', '2027-01-01 00:00:00+00', 'INACTIVE');

INSERT INTO showtimes (id, movie_id, room_id, start_time, end_time, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, '2026-10-01 10:00:00+00', '2026-10-01 12:00:00+00', 'FINISHED'),
  (2, 1, 1, '2026-10-02 10:00:00+00', '2026-10-02 12:00:00+00', 'CANCELLED'),
  (3, 1, 1, '2026-12-20 10:00:00+00', '2026-12-20 12:00:00+00', 'ACTIVE');

INSERT INTO bookings (id, user_id, promotion_id, subtotal, discount_amount, total_amount, status, created_at, expires_at)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1,    80000, 8000, 72000, 'PAID',      '2026-10-01 09:00:00+00', '2026-10-01 09:10:00+00'),
  (2, 1, NULL, 80000, 0,    80000, 'PENDING',   '2026-12-01 10:00:00+00', '2026-12-01 10:15:00+00'),
  (3, 1, NULL, 140000, 0,  140000, 'CANCELLED', '2026-11-01 09:00:00+00', '2026-11-01 09:10:00+00'),
  (4, 1, NULL, 140000, 0,  140000, 'FAILED',    '2026-11-02 09:00:00+00', '2026-11-02 09:10:00+00');

INSERT INTO showtime_seats (id, showtime_id, seat_id, status, held_booking_id, held_until)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 3, 1, 'SOLD',      NULL, NULL),
  (2, 3, 2, 'HELD',      2,    '2026-12-01 10:15:00+00'),
  (3, 3, 3, 'HELD',      3,    '2026-11-01 09:10:00+00'),
  (4, 3, 4, 'AVAILABLE', NULL, NULL);

INSERT INTO booking_items (id, booking_id, showtime_seat_id, price, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, 72000,  'ACTIVE'),
  (2, 2, 2, 80000,  'ACTIVE'),
  (3, 3, 3, 140000, 'RELEASED');

-- Booking 1 has two legacy payment rows (FAILED + REFUNDED) to exercise deduplication & refund backfill
INSERT INTO payments (id, booking_id, gateway, transaction_ref, amount, status, paid_at)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 'MOCK_GATEWAY', 'V6-TXN-1A', 72000,  'FAILED',   NULL),
  (2, 1, 'MOCK_GATEWAY', 'V6-TXN-1B', 72000,  'REFUNDED', '2026-10-01 09:05:00+00'),
  (3, 2, 'MOCK_GATEWAY', 'V6-TXN-2',  80000,  'PENDING',  NULL),
  (4, 4, 'MOCK_GATEWAY', 'V6-TXN-4',  140000, 'FAILED',   NULL);

INSERT INTO refunds (id, payment_id, processed_by, amount, reason, status, processed_at)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 2, 3, 72000, 'V6 customer refund', 'SUCCESS', '2026-10-01 09:30:00+00');

INSERT INTO tickets (id, booking_item_id, qr_code, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 'V6-QR-001', 'VALID');

INSERT INTO ticket_scans (ticket_id, scanned_by, scanned_code, result)
VALUES
  (1, 2, 'V6-QR-001', 'VALID');

INSERT INTO email_logs (user_id, booking_id, type, status)
VALUES
  (1, 1, 'BOOKING_CONFIRMATION', 'SENT');

SELECT setval(pg_get_serial_sequence('users', 'id'), 3);
SELECT setval(pg_get_serial_sequence('movies', 'id'), 2);
SELECT setval(pg_get_serial_sequence('rooms', 'id'), 2);
SELECT setval(pg_get_serial_sequence('seat_types', 'id'), 3);
SELECT setval(pg_get_serial_sequence('seats', 'id'), 4);
SELECT setval(pg_get_serial_sequence('promotions', 'id'), 2);
SELECT setval(pg_get_serial_sequence('showtimes', 'id'), 3);
SELECT setval(pg_get_serial_sequence('bookings', 'id'), 4);
SELECT setval(pg_get_serial_sequence('showtime_seats', 'id'), 4);
SELECT setval(pg_get_serial_sequence('booking_items', 'id'), 3);
SELECT setval(pg_get_serial_sequence('payments', 'id'), 4);
SELECT setval(pg_get_serial_sequence('refunds', 'id'), 1);
SELECT setval(pg_get_serial_sequence('tickets', 'id'), 1);
SQL

for file in sql/migrations/01[0-9]_*.sql; do
  psql_on_db "$UPGRADE_DB" -q -o /dev/null -f - < "$file"
done

psql_on_db "$UPGRADE_DB" -q <<'SQL'
DO $$
DECLARE
  v_status TEXT;
  v_count  INTEGER;
  v_hold   BIGINT;
BEGIN
  -- 012: FINISHED -> COMPLETED, CANCELLED -> cancellation_status=COMPLETED
  SELECT status INTO v_status FROM showtimes WHERE id = 1;
  IF v_status <> 'COMPLETED' THEN
    RAISE EXCEPTION 'expected showtime 1 COMPLETED, got %', v_status;
  END IF;

  SELECT cancellation_status INTO v_status FROM showtimes WHERE id = 2;
  IF v_status <> 'COMPLETED' THEN
    RAISE EXCEPTION 'expected showtime 2 cancellation_status COMPLETED, got %', v_status;
  END IF;

  -- 013: bookings statuses + NOT NULL backfills
  SELECT count(*) INTO v_count
  FROM bookings
  WHERE hold_id IS NULL OR quote_id IS NULL OR quote_snapshot IS NULL;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'expected 0 bookings with NULL hold/quote/snapshot, got %', v_count;
  END IF;

  SELECT status INTO v_status FROM bookings WHERE id = 1;
  IF v_status <> 'SUCCESS' THEN
    RAISE EXCEPTION 'expected booking 1 SUCCESS, got %', v_status;
  END IF;

  SELECT ticket_issuance_status INTO v_status FROM bookings WHERE id = 1;
  IF v_status <> 'READY' THEN
    RAISE EXCEPTION 'expected booking 1 ticket_issuance_status READY, got %', v_status;
  END IF;

  SELECT status INTO v_status FROM bookings WHERE id = 3;
  IF v_status <> 'EXPIRED' THEN
    RAISE EXCEPTION 'expected booking 3 EXPIRED, got %', v_status;
  END IF;

  -- 013: HELD seat on PENDING booking 2 preserved with matching held_hold_id; stale HELD seat 3 released
  SELECT hold_id INTO v_hold FROM bookings WHERE id = 2;
  SELECT count(*) INTO v_count
  FROM showtime_seats
  WHERE id = 2 AND status = 'HELD' AND held_hold_id = v_hold AND held_until IS NOT NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected showtime_seat 2 to remain HELD with held_hold_id=%', v_hold;
  END IF;

  SELECT count(*) INTO v_count
  FROM showtime_seats
  WHERE id = 3 AND status = 'AVAILABLE' AND held_hold_id IS NULL AND held_until IS NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected stale HELD showtime_seat 3 to be released to AVAILABLE';
  END IF;

  -- 013: payments dedup, REFUNDED -> SUCCESS + refund_status=REFUNDED, expires_at backfilled
  SELECT count(*) INTO v_count FROM payments WHERE booking_id = 1;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected 1 payment for booking 1 after dedup, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM payments
  WHERE booking_id = 1
    AND status = 'SUCCESS'
    AND refund_status = 'REFUNDED'
    AND refunded_amount = 72000
    AND expires_at IS NOT NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected payment for booking 1 to migrate cleanly';
  END IF;

  SELECT count(*) INTO v_count FROM payments WHERE expires_at IS NULL;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'expected 0 payments with NULL expires_at, got %', v_count;
  END IF;

  -- 014: tickets VALID -> UNUSED, email_logs BOOKING_CONFIRMATION -> BOOKING_CONFIRMED
  SELECT status INTO v_status FROM tickets WHERE id = 1;
  IF v_status <> 'UNUSED' THEN
    RAISE EXCEPTION 'expected ticket 1 UNUSED, got %', v_status;
  END IF;

  SELECT count(*) INTO v_count FROM email_logs WHERE type = 'BOOKING_CONFIRMED';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected email_logs BOOKING_CONFIRMED count=1, got %', v_count;
  END IF;
END;
$$;
SQL
echo "PASS  populated v6 -> v16 upgrade"

echo "==> [2/2] Testing rolling seed refresh and --reset in ${SEED_DB}"
psql_on_db postgres -q -c "CREATE DATABASE \"${SEED_DB}\";"

for file in sql/migrations/*.sql; do
  psql_on_db "$SEED_DB" -q -o /dev/null -f - < "$file"
done

fixture_files=(sql/seed/001_seed.sql sql/seed/003_uc0609.sql sql/fixtures/*.sql)
for file in "${fixture_files[@]}"; do
  psql_on_db "$SEED_DB" -q -o /dev/null -f - < "$file"
done

# Simulate stale showtimes and expired PENDING fixture, then re-run seeds (without --reset)
psql_on_db "$SEED_DB" -q <<'SQL'
UPDATE showtimes
SET start_time     = '2026-01-01 10:00:00+00',
    end_time       = '2026-01-01 12:00:00+00',
    occupied_until = '2026-01-01 12:15:00+00',
    status         = 'COMPLETED'
WHERE id = 1;

UPDATE seat_holds
SET status     = 'EXPIRED',
    created_at = now() - interval '2 hours',
    expires_at = now() - interval '1 hour'
WHERE id = 1;

UPDATE bookings
SET status     = 'EXPIRED',
    expires_at = now() - interval '1 hour'
WHERE id = 1;

UPDATE payments
SET status     = 'EXPIRED',
    expires_at = now() - interval '1 hour'
WHERE id = 1;

UPDATE showtime_seats ss
SET status = 'AVAILABLE', held_hold_id = NULL, held_until = NULL
FROM seats s
WHERE ss.seat_id = s.id AND ss.showtime_id = 1 AND s.label = 'A1';
SQL

for file in "${fixture_files[@]}"; do
  psql_on_db "$SEED_DB" -q -o /dev/null -f - < "$file"
done

psql_on_db "$SEED_DB" -q <<'SQL'
DO $$
DECLARE
  v_count INTEGER;
BEGIN
  IF (SELECT count(*) FROM movies WHERE backdrop_url IS NOT NULL) <> 4 THEN
    RAISE EXCEPTION 'expected four fixture movies with backdrops';
  END IF;

  SELECT count(*) INTO v_count
  FROM showtimes
  WHERE id IN (1, 2) AND status = 'ACTIVE' AND start_time > now();
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'expected both seeded showtimes to be ACTIVE in the future after re-seed, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM seat_holds sh
  JOIN bookings b ON b.hold_id = sh.id
  JOIN payments p ON p.booking_id = b.id
  WHERE sh.id = 1
    AND sh.status = 'ACTIVE'
    AND b.status = 'PENDING'
    AND p.status = 'PENDING'
    AND sh.expires_at > now() + interval '12 hours'
    AND b.expires_at  > now() + interval '12 hours'
    AND p.expires_at  > now() + interval '12 hours';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected PENDING fixture id=1 to be refreshed with >12h TTL';
  END IF;

  SELECT count(*) INTO v_count
  FROM showtime_seats ss
  JOIN seats s ON s.id = ss.seat_id
  WHERE ss.showtime_id = 1
    AND s.label = 'A1'
    AND ss.status = 'HELD'
    AND ss.held_hold_id = 1
    AND ss.held_until > now() + interval '12 hours';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected Showtime 1 seat A1 to be restored to HELD';
  END IF;
END;
$$;
SQL

# Verify scripts/seed.sh --reset works cleanly and preserves system_settings
if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
  POSTGRES_CONTAINER="$POSTGRES_CONTAINER" POSTGRES_DB="$SEED_DB" POSTGRES_USER="$POSTGRES_USER" \
    bash scripts/seed.sh --reset >/dev/null
elif [[ "$USE_COMPOSE" == "true" ]]; then
  POSTGRES_DB="$SEED_DB" POSTGRES_USER="$POSTGRES_USER" bash scripts/seed.sh --reset >/dev/null
else
  POSTGRES_DB="$SEED_DB" POSTGRES_USER="$POSTGRES_USER" POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
    POSTGRES_HOST="$POSTGRES_HOST" POSTGRES_PORT="$POSTGRES_PORT" \
    bash scripts/seed.sh --reset >/dev/null
fi

psql_on_db "$SEED_DB" -q <<'SQL'
DO $$
DECLARE
  v_settings INTEGER;
  v_showtimes INTEGER;
BEGIN
  SELECT count(*) INTO v_settings FROM system_settings;
  IF v_settings = 0 THEN
    RAISE EXCEPTION 'expected system_settings to be preserved across seed --reset';
  END IF;

  -- 12 movies of 004 and 29 of 006.
  IF (SELECT count(*) FROM movies) <> 41 OR EXISTS (
    SELECT 1 FROM movies WHERE poster_url IS NULL
       OR public_id IN (md5('uc0609/movie/published')::uuid, md5('uc0609/movie/inactive')::uuid)
  ) THEN
    RAISE EXCEPTION 'expected only the 41 demo movies with posters after reset';
  END IF;
  SELECT count(*) INTO v_showtimes FROM showtimes;
  -- 005 schedules 49 shows in rooms 1-2 (20 seats each), 008 schedules 1804 in the 20 rooms of 007.
  IF v_showtimes <> 1853 OR (SELECT count(*) FROM rooms) <> 22 OR (SELECT count(*) FROM showtime_seats) <>
     (SELECT sum((SELECT count(*) FROM seats x WHERE x.room_id = s.room_id AND x.is_active)) FROM showtimes s) THEN
    RAISE EXCEPTION 'expected 1853 demo shows in 22 rooms, each with every active seat, after seed --reset';
  END IF;
END;
$$;
SQL
# Recreate one missing slot with a pre-existing movie whose UUID differs from the demo.
psql_on_db "$SEED_DB" -q <<'SQL'
DELETE FROM showtime_seats WHERE showtime_id IN (
  SELECT id FROM showtimes WHERE public_id = 'add1d269-7aa6-47b6-8e3d-092f22872738'
);
DELETE FROM showtimes WHERE public_id = 'add1d269-7aa6-47b6-8e3d-092f22872738';
UPDATE movies SET public_id = gen_random_uuid(), title = '  ' || upper(title) || '  '
WHERE public_id = 'd9747e4a-e74e-54a8-892d-cf92806fad80';
SQL
psql_on_db "$SEED_DB" -q -f - < sql/seed/004_frontend_mock_movies.sql
psql_on_db "$SEED_DB" -q -f - < sql/seed/005_demo_showtimes.sql
psql_on_db "$SEED_DB" -q -f - < sql/seed/006_december_catalogue.sql
psql_on_db "$SEED_DB" -q -f - < sql/seed/007_demo_rooms.sql
psql_on_db "$SEED_DB" -q -f - < sql/seed/008_demo_schedule.sql
psql_on_db "$SEED_DB" -q <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM showtimes) <> 1853 OR (SELECT count(*) FROM showtime_seats) <>
     (SELECT sum((SELECT count(*) FROM seats x WHERE x.room_id = s.room_id AND x.is_active)) FROM showtimes s)
     OR EXISTS (SELECT 1 FROM movies WHERE public_id = 'd9747e4a-e74e-54a8-892d-cf92806fad80') THEN
    RAISE EXCEPTION 'expected demo slot to reuse existing movie by normalized title';
  END IF;
END;
$$;
SQL
echo "PASS  rolling seed refresh and --reset"
echo "==> All upgrade and seed checks passed"
