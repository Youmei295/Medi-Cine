# MEDI-CINE

Current payment demo: Cloudflare Worker hosts QR-only checkout; ngrok forwards signed
webhooks to the local Rust backend (or run the Worker locally with zero external tunnel).
Jump to [Mock Payment Gateway](#mock-payment-gateway) or the [Worker + ngrok runbook](docs/test/payment-worker-ngrok.md).

Medi-Cine is a student project for cinema ticket booking and operations. The target workflows cover browsing movies and showtimes, reserving seats, paying through Mock Payment Gateway, retrieving e-tickets, and checking guests in at the cinema.

Developed by Group 04. The database uses PostgreSQL 16, with the v6 schema and subsequent API alignment and security migrations (`001`–`026`) in `sql/migrations/`.

Database diagrams and documentation: [`docs/database/`](docs/database/). Backend integration notes: [`docs/database/db-notes.md`](docs/database/db-notes.md).

## Backend Status

The [Rust backend](backend/Cargo.toml) uses Axum, Tokio, and a SQLx connection pool for PostgreSQL. It serves public discovery, seat inventory and holds, quotes and bookings, payment, tickets and staff admission, accounts, reviews, notifications, and the admin APIs. The operational and identity endpoints are listed below.

| Endpoint | Behavior |
| --- | --- |
| `GET /health` | Returns `200` when the HTTP process is running. |
| `GET /ready` | Returns `200` when PostgreSQL answers `SELECT 1` within two seconds, or `503` otherwise. |
| `GET /api/v1/capabilities` | Public booking settings and feature flags. |
| `POST /api/v1/auth/registrations` | Creates a CUSTOMER account; login remains separate. |
| `GET/PATCH /api/v1/me/profile` | Reads or edits the current Customer display name. |
| `PUT /api/v1/me/credentials` | Verifies the old password, changes it, and revokes every access session and refresh token of the account. |
| `POST /api/v1/auth/sessions` | Email and password login; returns a short-lived opaque bearer access token (default 15 minutes) and sets the `HttpOnly; SameSite=Strict` `mc_refresh` cookie (default 7 days). |
| `POST /api/v1/auth/sessions/refresh` | Rotates the `mc_refresh` cookie and issues a new opaque access token within the same token family. Enforces CSRF checks (`X-Requested-With: fetch` + `Origin`/`Sec-Fetch-Site`). Reusing a rotated or revoked refresh token revokes the entire token family and writes an audit record. |
| `GET /api/v1/auth/session` | Authenticated user and absolute expiry of the current access token. |
| `DELETE /api/v1/auth/session` | Revokes the current access session and refresh token family, clears `mc_refresh`, and returns `204`. |

Apply migrations with `make migrate` before login. Provision accounts with Argon2id PHC password hashes and assign privileged grants in `user_permissions`. Legacy seed accounts have placeholder hashes. The independent dev/test seed `sql/seed/003_uc0609.sql` provides usable accounts with stable UUIDs; see the [UC06–UC09 handoff](docs/test/UC06-UC09-handoff.md) for credentials, migrations and verification. Generate a provisioning hash by piping a password to `cargo run --locked --manifest-path backend/Cargo.toml --example dev_account_hash`; privileged account provisioning remains deployment-only. Access tokens default to 15 minutes (`ACCESS_TOKEN_TTL_SECONDS=900`, falling back to `SESSION_TTL_SECONDS` when set) and refresh tokens default to 7 days (`REFRESH_TOKEN_TTL_SECONDS=604800`). Set `COOKIE_SECURE=false` for local HTTP development; `APP_ENV=production` requires `COOKIE_SECURE=true` and a strong payment webhook secret (`>= 16` chars). Deploy behind TLS.

For router tests, point `DATABASE_URL` at a disposable PostgreSQL instance with database creation privileges and run `cargo test --locked --manifest-path backend/Cargo.toml`. SQLx creates and migrates a separate database per test.

The `/admin/movies`, `/admin/rooms` and `/admin/showtimes` collections implement versioned management with durable idempotency and audit. Room layouts retain surviving seat IDs and immutable historical snapshots. Showtime cancellation requires the separate `SHOWTIME_CANCEL` grant and a current impact token. The process runs a PostgreSQL cancellation worker; failed transactions retry without losing the durable job.

Public `GET /movies`, `/movies/{id}`, `/showtimes` and `/showtimes/{id}` use the `/api/v1` base and contract response shapes. Seat inventory supports REST and WebSocket updates at `/api/v1/realtime/seats`. The mock gateway integration handles signed webhook callbacks and reconciliation when configured. The booking UI reads the payment outcome from the backend.

UC01 has a shared HTTP acceptance matrix for isolated SQLx tests and the integrated executable. These Cargo tests also require Python with PyYAML and jsonschema (`PYTHON` may select the interpreter). See [UC01 verification](docs/test/UC01-handoff.md) and run `python scripts/check_uc01_build.py` against the dedicated test PostgreSQL container.

UC14 provides public review lists plus Customer-only eligibility and submission at `/api/v1/movies/{movieId}/reviews` and `/api/v1/movies/{movieId}/review-eligibility`. Submission requires a SUCCESS booking, its SUCCESS/VERIFIED payment and a USED ticket for the same movie and owner. Reviews are unique per Customer/movie; public movie averages and counts are derived from stored reviews. See [UC14 evidence](docs/test/UC14-handoff.md).

Set `DATABASE_URL` to a PostgreSQL connection URL in `.env` or the process environment. The backend loads `.env` from the working directory or the nearest parent before starting; existing environment variables take precedence. A missing `.env` is allowed, while an unreadable or malformed file stops startup. `BIND_ADDR` is optional and defaults to `127.0.0.1:3000`.

### Security & Non-Functional Hardening

- **Rate limiting & anti-hold-hogging:** Bounded in-memory rate limiters (no Redis required for the single-node backend) throttle global IP requests, combined IP + normalized email auth attempts, seat holds, payment initiation/polling, and ticket lookup/preview (`429 RATE_LIMITED` + `Retry-After`). PostgreSQL `system_settings` enforce `max_active_holds_per_showtime_per_customer=1` and `max_active_holds_per_customer=2` (`422 LIMIT_EXCEEDED`).
- **Body size limits:** Tiered `DefaultBodyLimit` guards return `413 PAYLOAD_TOO_LARGE` (`16 KiB` auth/hold/payment/lookup/webhook, `32 KiB` profile/review/booking/assistant/push, `256 KiB` admin, `64 KiB` default).
- **Database & outbound client resilience:** SQLx pool applies `statement_timeout` (10s), `lock_timeout` (3s), `max_connections` (20), and `acquire_timeout` (5s). Pooled `reqwest::Client` instances enforce `connect_timeout` and concurrency semaphores for payment, AI, and push providers (read-only `query-status` allows at most one retry).
- **Headers, CORS & CSRF:** Every API response sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cache-Control: no-store`, and `Strict-Transport-Security` when `HSTS_ENABLED=true`. CORS is disabled by default unless `CORS_ALLOWED_ORIGINS` is configured. Cookie refresh requires `X-Requested-With: fetch` and same-origin/allowlisted `Origin`/`Sec-Fetch-Site`.
- **Webhook & supply-chain security:** Payment webhooks support `keyId` multi-secret rotation (`MOCK_GATEWAY_WEBHOOK_SECRETS`), `eventId` deduplication (`02`), and a signed 5-minute `sentAt` window (valid-signature stale webhooks are durably saved and routed to `JOB-PAYMENT-RECONCILE` with ACK `00`, never discarded as `97`). Log redaction helpers live in [redact.rs](backend/src/shared/redact.rs). GitHub Actions CI ([ci.yml](.github/workflows/ci.yml)) runs `npm audit --audit-level=high`, `cargo audit`, `cargo deny`, and `Gitleaks`, alongside [dependabot.yml](.github/dependabot.yml).

## Database (PostgreSQL 16)

### Prerequisites

- Docker and Docker Compose
- `make` and Bash (MSYS2/Git Bash on Windows)
- A `.env` file copied from `.env.example`

### Initial Setup

```bash
cp .env.example .env
make up
make migrate
make seed
make test
```

To replace an older local demo catalogue (including previously seeded test films) without deleting the volume, run the following command. It truncates application tables with `TRUNCATE ... RESTART IDENTITY` while preserving `schema_migrations` and `system_settings`.

```bash
make reseed
```

To reset the **development** environment, including deleting the named volume `medi_cine_pgdata`, run:

```bash
make reset CONFIRM=yes
```

### Makefile Commands

| Command | Description |
| --- | --- |
| `make up` | Starts PostgreSQL 16 and waits for it to become ready. |
| `make down` | Stops the containers and preserves the volume. |
| `make migrate` | Applies pending migrations from `sql/migrations/` in order; safe to rerun. |
| `make seed` | Loads the demo movie catalogue, showtimes, rooms, prices and accounts from `sql/seed/`. Synthetic booking and payment scenarios live in `sql/fixtures/` for isolated tests. |
| `make reseed` | Clears application tables and reloads `sql/seed/` using `scripts/seed.sh --reset`. |
| `make test` | Runs `sql/tests/` and checks for 40 public tables, excluding migration history. |
| `make test-upgrade` | Tests the v6 data upgrade (`001`–`009` to `010`–`016`) and seed refresh in a temporary database. |
| `make psql` | Opens `psql` inside the database container. |
| `make reset CONFIRM=yes` | Deletes the volume, then starts PostgreSQL, applies migrations, and loads seed data. |

### Connection Settings

| Client | Host | Port | Database / User |
| --- | --- | --- | --- |
| Host machine | `localhost` | `POSTGRES_PORT` (default: `5432`) | See `.env`. |
| Another container on the same network | `postgres` | `5432` | See `.env`. |

Example connection URL from the host: `postgresql://medi_cine:medi_cine_dev_password@localhost:5432/medi_cine`

## Run the Full Stack

Run PostgreSQL, the Rust backend, and the Vite frontend in three separate terminals on your development machine (plus an optional fourth terminal for Mock Payment Gateway). The browser connects to Vite on port `5173`. Vite proxies `/api`, `/health`, and `/ready` to the backend, so this development setup does not require backend CORS configuration.

```text
Browser --> Vite frontend :5173 --> Rust backend :3000 --> PostgreSQL :5432
                                HTTP proxy  |   ^
                                            v   | signed webhook
                               Mock Payment Gateway (:8787 local
                               or Cloudflare Worker + ngrok)
```

### Prerequisites

- Docker, Docker Compose, `make`, and Bash
- A stable Rust toolchain supporting edition 2024, including Cargo
- Node.js 22 or later, including npm

### First-Time Setup

Run these commands from the repository root. If you already have a `.env` file, keep your existing settings and compare against `.env.example`.

```bash
cp .env.example .env                           # Database, session security, and gateway settings
cp src/frontend/.env.example src/frontend/.env # Backend address for the frontend proxy
(cd src/frontend && npm install)
```

For local HTTP development, make sure `.env` includes:

```dotenv
APP_ENV=development
COOKIE_SECURE=false
```

### Start the Services

**Terminal 1: PostgreSQL, migrations, and seed data**

```bash
make up              # Start PostgreSQL 16 and wait for readiness
make migrate         # Apply pending migrations (001-026); safe to rerun
make seed            # Load the catalogue, future showtimes, and sample accounts
make seed-dev-auth   # DEVELOPMENT ONLY: enable password login for the three sample accounts
```

The three sample accounts created by `make seed` have placeholder password hashes and **cannot log in yet**. Run `make seed-dev-auth` ([`sql/dev/001_dev_accounts.sql`](sql/dev/001_dev_accounts.sql)) to assign Argon2id hashes for the password `MediCine#Dev2026` and grant `SHOWTIME_CANCEL` and `REFUND_APPROVE` to the administrator. Run this command again after `make reseed` or `make reset`. Use it only on a local development database: the password is public and must not be used on shared or production databases.

| Account | Role | Access |
| --- | --- | --- |
| `customer@example.com` | CUSTOMER | Customer pages |
| `staff@example.com` | STAFF | `/staff/*` |
| `admin@example.com` | ADMIN | `/admin/*` and `/staff/*` |

**Terminal 2: Rust backend**

```bash
cargo run --manifest-path backend/Cargo.toml     # Listen on 127.0.0.1:3000; override with BIND_ADDR
```

The backend automatically loads `.env` from the working directory or the nearest parent containing that file. Both the repository root and `backend/` can therefore use the root `.env`. You do not need to export `DATABASE_URL`; existing terminal environment variables take precedence over `.env`. If you change the PostgreSQL user, password, port, or gateway settings, update `.env` and restart the backend.

**Terminal 3: Vite frontend**

```bash
cd src/frontend
npm run dev          # http://localhost:5173
```

### Smoke Checks

```bash
curl -i http://127.0.0.1:3000/health                 # 200
curl -i http://127.0.0.1:3000/ready                  # 200 if PostgreSQL responds; otherwise 503
curl -i http://localhost:5173/health                 # 200 through the Vite proxy
```

Open http://localhost:5173/login and sign in with the accounts listed above. Staff can open `/staff/check-in`, and administrators can open `/admin`. A customer or staff session attempting to open `/admin` sees an access-denied screen. Unauthenticated users are redirected to `/login`.

### Frontend Configuration (`src/frontend/.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_BACKEND_ORIGIN` | `http://127.0.0.1:3000` | Backend address used by the Vite proxy; must match `BIND_ADDR`. |
| `VITE_API_BASE_URL` | `/api/v1` | API base path. Keep the default for development; set the public API URL for production builds. |
| `VITE_SEAT_REALTIME_ENABLED` | `true` | Enable WebSocket seat updates. Set to `false` to refresh seat inventory over REST only. |

Customer, staff and admin sign in through the backend. The assistant uses the backend `aiEnabled` capability and requires backend configuration. It has no `VITE_*` setting.

Commit only `.env.example`; `.env` files are excluded by `.gitignore`. All `VITE_*` values are accessible in the browser, so do not store secrets in them. Restart `npm run dev` after changing the frontend `.env`.

### Authentication Sessions

The frontend keeps the short-lived opaque `accessToken` (default 15 minutes) **strictly in JavaScript memory** — never in `sessionStorage`, `localStorage`, URLs, or logs. Roles are never persisted client-side. On page reload, the frontend sends `POST /api/v1/auth/sessions/refresh` with `X-Requested-With: fetch` and the browser's `HttpOnly; SameSite=Strict` `mc_refresh` cookie (`Path=/api/v1/auth`) to silently rotate tokens and restore the session. Concurrent `401` responses share a single-flight refresh request and retry once automatically. Access to `/staff` or `/admin` is granted only after the server confirms the role; if the server is unreachable, protected areas fail closed with a retry action. Signing out calls `DELETE /api/v1/auth/session`, revoking the entire token family and clearing `mc_refresh`.

### Validation & Tests

```bash
# OpenAPI 3.1 contract, traceability, and whitespace checks (from repo root)
python docs/api/validate_contract.py
git diff --check

# Backend Rust format, lints, unit tests, and PostgreSQL integration tests
(cd backend && cargo fmt --all -- --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked)

# Frontend lint, typecheck/build, dependency audit, and Playwright E2E
(cd src/frontend && npm run lint && npm run build && npm audit --audit-level=high)

# Mock Payment Gateway unit tests and dependency audit
(cd mock-payment-gateway && npm test && npm audit --audit-level=high)
```

### Troubleshooting

| Symptom | Cause and Resolution |
| --- | --- |
| Sample account login reports an incorrect email or password | Run `make seed-dev-auth`, including after reseeding. |
| Login succeeds, then reload signs you out over HTTP | Set `COOKIE_SECURE=false` in `.env` for local non-TLS dev and restart the backend. |
| Login reports that the server is unavailable | Start the backend and check that `VITE_BACKEND_ORIGIN` matches `BIND_ADDR`. Verify with `curl http://127.0.0.1:3000/health`. |
| `/ready` returns `503` | Check that PostgreSQL is running and `DATABASE_URL` is correct. |
| Port `5432`, `3000`, or `8787` is already in use | Change `POSTGRES_PORT` and `DATABASE_URL` in `.env`, change `BIND_ADDR` and `VITE_BACKEND_ORIGIN`, or stop the conflicting process. |

## Mock Payment Gateway

UC04 uses the Cloudflare Worker in [`mock-payment-gateway/`](mock-payment-gateway/README.md) for checkout, signed webhooks, payment status polling, and approved full refunds. No real money moves. Callbacks arrive at `POST /api/v1/integrations/payments/gateway/webhook` as JSON signed with HMAC-SHA256 using integer VND amounts.

You can run it **locally** (no Cloudflare account or ngrok required) or **publicly** via Cloudflare Worker + ngrok for phone QR demos over the internet.

### Option A: Run Locally (Offline / Dev)

1. **Install dependencies:**

   ```bash
   cd mock-payment-gateway
   npm install
   ```

2. **Create `mock-payment-gateway/.dev.vars`** (git-ignored) with a shared random secret:

   ```dotenv
   MOCK_GATEWAY_WEBHOOK_SECRET=replace-with-a-random-local-secret-at-least-16-chars
   BACKEND_WEBHOOK_URL=http://127.0.0.1:3000/api/v1/integrations/payments/gateway/webhook
   # Optional: set when scanning QR from a phone on the same Wi-Fi LAN
   # CHECKOUT_PUBLIC_ORIGIN=http://192.168.1.10:8787
   # Optional: set when testing keyId multi-secret rotation
   # MOCK_GATEWAY_WEBHOOK_KEY_ID=k1
   ```

3. **Configure root `.env`** to point at the loopback Worker with the **exact same secret** (then restart the Rust backend):

   ```dotenv
   MOCK_GATEWAY_BASE_URL=http://localhost:8787/
   MOCK_GATEWAY_WEBHOOK_SECRET=replace-with-a-random-local-secret-at-least-16-chars
   # Optional multi-key rotation ring (first entry is active signing key; all entries verify inbound):
   # MOCK_GATEWAY_WEBHOOK_SECRETS=k2:new-secret-value-2222,k1:old-secret-value-1111
   ```

   The backend adapter permits `http://` only on loopback (`localhost`, `127.0.0.1`, `[::1]`) and requires `https://` for remote gateways.

4. **Start the local Worker** (Terminal 4):

   ```bash
   cd mock-payment-gateway
   npm run dev                  # Listens on http://localhost:8787
   # Or expose to phones on the same Wi-Fi (allow port 8787 in firewall + set CHECKOUT_PUBLIC_ORIGIN):
   # npm run dev -- --ip 0.0.0.0
   ```

5. **Run local checks:**

   ```bash
   cd mock-payment-gateway
   npm test                     # Node built-in tests (signing, scenarios, replay, refunds)
   # With `npm run dev` running and env vars exported in your terminal:
   node scripts/runtime-smoke.js
   ```

### Option B: Public Cloudflare Worker + ngrok (Phone QR Demo)

1. Start PostgreSQL and the Rust backend (see [Run the Full Stack](#run-the-full-stack)). Confirm `curl -i http://127.0.0.1:3000/ready` returns `200`.
2. Start ngrok in a separate terminal and copy the `https://` forwarding URL:

   ```bash
   ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>   # first time only
   ngrok http 3000
   ```

3. Update **only** `vars.BACKEND_WEBHOOK_URL` in [`mock-payment-gateway/wrangler.jsonc`](mock-payment-gateway/wrangler.jsonc) to:

   ```text
   https://<YOUR_NGROK_DOMAIN>/api/v1/integrations/payments/gateway/webhook
   ```

4. Set the public Worker URL and shared secret in root `.env`, then restart the backend:

   ```dotenv
   MOCK_GATEWAY_BASE_URL=https://medi-cine-mock-payment-gateway.medi-cine.workers.dev/
   MOCK_GATEWAY_WEBHOOK_SECRET=<your-shared-secret>
   ```

5. From `mock-payment-gateway/`, configure the Worker secret (first time or when rotating) and deploy:

   ```bash
   cd mock-payment-gateway
   npm ci
   npx wrangler login
   npx wrangler secret put MOCK_GATEWAY_WEBHOOK_SECRET
   npx wrangler deploy --durable-objects-code-update-mode immediate
   ```

   Redeploy whenever the ngrok URL changes.

6. Probe the tunnel and webhook route:

   ```bash
   curl -i -H "ngrok-skip-browser-warning: true" https://<YOUR_NGROK_DOMAIN>/ready
   curl -i -X POST -H "Content-Type: application/json" -d "{}" https://<YOUR_NGROK_DOMAIN>/api/v1/integrations/payments/gateway/webhook
   ```

   `/ready` must return `200`; the empty POST must return `RspCode: "97"` (invalid/missing signature), confirming requests reach the backend.

### Exercising Checkout & Simulation Scenarios

1. Sign in as a Customer (`customer@example.com`), select seats, and create a `PENDING` booking.
2. Click **Thanh toán giả lập**. A separate checkout tab opens with a QR code (no card entry form).
3. Scan with a phone camera or click **Tiếp tục trên thiết bị này**. Scanning alone is read-only until you confirm.
4. Optionally expand **Kịch bản mô phỏng** on the confirmation page before confirming to test any of the 7 presets: `success` (default), `fail`, `timeout`, `delay`, `late`, `duplicate`, or `conflict`. Use a new booking for each case.
5. Return to the booking tab — it polls the backend and displays electronic tickets only after backend-confirmed `SUCCESS` (late collections on `EXPIRED` bookings route to reconciliation/refund approval instead).

For signed event inspection, manual replay, and scenario triggers from the CLI (with `MOCK_GATEWAY_BASE_URL` and `MOCK_GATEWAY_WEBHOOK_SECRET` set in your shell):

```bash
python scripts/verify_mock_gateway.py events --ref <PROVIDER_REF>
python scripts/verify_mock_gateway.py replay --ref <PROVIDER_REF>
python scripts/verify_mock_gateway.py scenario --ref <PROVIDER_REF> --scenario duplicate
python scripts/verify_mock_gateway.py scenario --ref <PROVIDER_REF> --scenario late --delay-seconds 605
```

References:
- [Worker + ngrok operating runbook](docs/test/payment-worker-ngrok.md)
- [Gateway protocol, deploy, and replay guide](mock-payment-gateway/README.md)
- [7-case simulation checklist](docs/test/payment-simulation-checklist.md)
- [Mock gateway verification evidence](docs/test/mock-gateway-handoff.md)
- [Frontend payment verification](docs/test/frontend-payment-handoff.md)

## Repository Layout

- `backend/` contains the Rust crate and Cargo lockfile. [main.rs](backend/src/main.rs) starts the server, [config.rs](backend/src/bootstrap/config.rs) loads settings, [pool.rs](backend/src/infrastructure/database/pool.rs) initializes the SQLx pool, [http/](backend/src/http) defines the router, middleware, and handlers, and [deny.toml](backend/deny.toml) holds dependency policy.
- `src/frontend/` contains the Vite + React web app: customer screens and the Staff/Admin shell ([README](src/frontend/README.md)).
- `mock-payment-gateway/` contains the Cloudflare Worker simulated payment gateway, Durable Object storage, QR checkout, and Node test suite ([README](mock-payment-gateway/README.md)).
- `sql/` contains PostgreSQL migrations (`001`–`026`), seeds, fixtures, and SQL constraint tests.
- `docs/api/` contains the [target API guide](docs/api/README.md), the [OpenAPI 3.1 contract](docs/api/openapi.yaml), and the use-case mappings and acceptance scenarios. The contract validator checks the specification and related documents.
- `.github/` contains CI workflows ([ci.yml](.github/workflows/ci.yml)) and [dependabot.yml](.github/dependabot.yml).
- `pa/` contains course deliverables, including the cinema requirements and architecture.

## Team Members

| No. | Full name | Student ID | Role |
| --- | --- | --- | --- |
| 1 | Vân Hoàng Nhật |  |  |
| 2 | Trần Tấn Phát |  |  |
| 3 | Lê Hoàng Nam |  |  |
| 4 | Nguyễn Hoàng Nam |  |  |
| 5 | Huỳnh Vĩnh An |  |  |

## Team Working Rules

- Hold regular team meetings; every meeting has minutes recording discussions, decisions and task assignments.
- Every task has a responsible person and a clear deadline.
- Members report difficulties early so the whole team can help.

## License

This project is for educational purposes.
