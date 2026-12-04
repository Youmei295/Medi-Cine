ifeq ($(OS),Windows_NT)
  ifneq ($(wildcard /bin/bash),)
    SHELL := /bin/bash
  else ifneq ($(wildcard C:/PROGRA~1/Git/bin/bash.exe),)
    SHELL := C:/PROGRA~1/Git/bin/bash.exe
  else ifneq ($(wildcard C:/msys64/usr/bin/bash.exe),)
    SHELL := C:/msys64/usr/bin/bash.exe
  else
    SHELL := bash
  endif
else
  SHELL := /bin/bash
endif
.PHONY: up down psql migrate seed seed-dev-auth reseed test test-upgrade reset

up:
	docker compose up -d
	@echo "Waiting for postgres health..."
	@until docker compose exec -T postgres pg_isready -U "$${POSTGRES_USER:-medi_cine}" -d "$${POSTGRES_DB:-medi_cine}" >/dev/null 2>&1; do sleep 1; done
	@echo "Postgres is ready."

down:
	docker compose down

psql:
	docker compose exec postgres psql -U "$${POSTGRES_USER:-medi_cine}" -d "$${POSTGRES_DB:-medi_cine}"

migrate:
	$(SHELL) scripts/migrate.sh

seed:
	$(SHELL) scripts/seed.sh

# Dev-only: real password hashes for the seeded accounts (see sql/dev/001_dev_accounts.sql).
seed-dev-auth:
	$(SHELL) scripts/dev_accounts.sh

reseed:
	$(SHELL) scripts/seed.sh --reset

test:
	$(SHELL) scripts/test_db.sh

test-upgrade:
	$(SHELL) scripts/test_upgrade_v6.sh

# Dev-only: destroys the named volume. Requires CONFIRM=yes
reset:
	@if [ "$(CONFIRM)" != "yes" ]; then \
		echo "Refusing to reset. Re-run with: make reset CONFIRM=yes"; \
		exit 1; \
	fi
	docker compose down -v
	$(MAKE) up
	$(MAKE) migrate
	$(MAKE) seed
