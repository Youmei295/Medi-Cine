#!/usr/bin/env bash
# DEV ONLY: apply sql/dev/*.sql so the seeded accounts can log in to the backend
# (real Argon2id hashes, admin permission grants). Run after `make seed`.
# Same connection rules as scripts/seed.sh (POSTGRES_CONTAINER, compose service, or host psql).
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
files=(sql/dev/*.sql)
if (( ${#files[@]} == 0 )); then
  echo "No files found in sql/dev/"
  exit 1
fi

for file in "${files[@]}"; do
  echo "DEV   $(basename "$file")"
  psql_cmd -f - < "$file"
done

echo "==> Dev accounts ready: customer@example.com, staff@example.com, admin@example.com (password MediCine#Dev2026)"
