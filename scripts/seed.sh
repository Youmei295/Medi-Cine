#!/usr/bin/env bash
# Run all sql/seed/*.sql (refreshable seeds).
# Pass --reset to truncate domain data with RESTART IDENTITY before re-applying
# seeds. Preserve migration history, system settings, seat types, and the
# idempotency secret. Restore the secret if a previous reset removed it.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

RESET=false
for arg in "$@"; do
  case "$arg" in
    --reset)
      RESET=true
      ;;
    -h|--help)
      echo "Usage: bash scripts/seed.sh [--reset]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: bash scripts/seed.sh [--reset]" >&2
      exit 1
      ;;
  esac
done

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

psql_cmd() {
  if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
    docker exec -i "$POSTGRES_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  elif docker compose ps --status running --services 2>/dev/null | grep -qx postgres; then
    docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  else
    PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 \
      -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  fi
}

shopt -s nullglob
files=(sql/seed/*.sql)
if (( ${#files[@]} == 0 )); then
  echo "No seed files found in sql/seed/"
  exit 1
fi

if [[ "$RESET" == "true" ]]; then
  echo "==> Truncating domain data (preserving migration history and bootstrap rows)"
  psql_cmd <<'SQL'
BEGIN;

CREATE TEMP TABLE _preserved_system_settings ON COMMIT DROP AS
SELECT key, value, updated_at
FROM system_settings;

DO $$
DECLARE
  tbl_list TEXT;
BEGIN
  SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename)
  INTO tbl_list
  FROM pg_tables
  WHERE schemaname = 'public'
    AND tablename NOT IN ('schema_migrations', 'system_settings', 'seat_types', 'idempotency_secret');

  IF tbl_list IS NOT NULL THEN
    EXECUTE 'TRUNCATE TABLE ' || tbl_list || ' RESTART IDENTITY CASCADE';
  END IF;
END;
$$;

INSERT INTO system_settings (key, value, updated_at, updated_by)
SELECT key, value, updated_at, NULL
FROM _preserved_system_settings
ON CONFLICT (key) DO NOTHING;

INSERT INTO idempotency_secret DEFAULT VALUES ON CONFLICT (singleton) DO NOTHING;

COMMIT;
SQL
fi

for file in "${files[@]}"; do
  echo "SEED  $(basename "$file")"
  psql_cmd -f - < "$file"
done

echo "==> Seed complete"
