# MEDI-CINE

Current payment demo: Cloudflare Worker hosts QR-only checkout; ngrok forwards signed
webhooks to the local Rust backend. Start with the [Worker + ngrok runbook](docs/test/payment-worker-ngrok.md).

Medi-Cine is a student project for cinema ticket booking and operations. The target workflows cover browsing movies and showtimes, reserving seats, paying through Mock Payment Gateway, retrieving e-tickets, and checking guests in at the cinema.

Developed by Group 04. The database uses PostgreSQL 16, with the v6 schema and subsequent API alignment migrations in `sql/migrations/`.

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
| `PUT /api/v1/me/credentials` | Verifies the old password, changes it and revokes every session. |
| `POST /api/v1/auth/sessions` | Email and password login, returning an opaque bearer token. |
| `GET /api/v1/auth/session` | Authenticated user and absolute expiry. |
| `DELETE /api/v1/auth/session` | Revokes the current session and returns 204. |

**Admin room and scheduling upgrade (UC08–UC09).** Stop the old API and workers, back up PostgreSQL, run `make migrate` through `027_room_lifecycle.sql`, then start the matching backend and frontend. Existing `INACTIVE` rooms become `MAINTENANCE` and keep their seats. New rooms start in `DRAFT` and require activation before scheduling. No reset or reseed is needed. See the [upgrade and rollback notes](docs/test/UC06-UC09-handoff.md#room-lifecycle-027).

Apply migrations with `make migrate` before login. Provision accounts with Argon2id PHC password hashes and assign privileged grants in `user_permissions`. Legacy seed accounts have placeholder hashes. The independent dev/test seed `sql/seed/003_uc0609.sql` provides usable accounts with stable UUIDs; see the [UC06–UC09 handoff](docs/test/UC06-UC09-handoff.md) for credentials, migrations and verification. Generate a provisioning hash by piping a password to `cargo run --locked --manifest-path backend/Cargo.toml --example dev_account_hash`; privileged account provisioning remains deployment-only. Sessions default to eight hours, configurable with `SESSION_TTL_SECONDS`. Login accepts 20 attempts per minute per direct peer per process, with four concurrent password checks. Deploy behind TLS.

For router tests, point `DATABASE_URL` at a disposable PostgreSQL instance with database creation privileges and run `cargo test --locked --manifest-path backend/Cargo.toml`. SQLx creates and migrates a separate database per test.

The `/admin/movies`, `/admin/rooms` and `/admin/showtimes` collections implement versioned management with durable idempotency and audit. Room layouts retain surviving seat IDs and immutable historical snapshots. Showtime cancellation requires the separate `SHOWTIME_CANCEL` grant and a current impact token. The process runs a PostgreSQL cancellation worker; failed transactions retry without losing the durable job.

Public `GET /movies`, `/movies/{id}`, `/showtimes` and `/showtimes/{id}` use the `/api/v1` base and contract response shapes. Seat inventory supports REST and WebSocket updates at `/api/v1/realtime/seats`. The mock gateway integration handles signed webhook callbacks and reconciliation when configured. The booking UI reads the payment outcome from the backend.

UC01 has a shared HTTP acceptance matrix for isolated SQLx tests and the integrated executable. These Cargo tests also require Python with PyYAML and jsonschema (`PYTHON` may select the interpreter). See [UC01 verification](docs/test/UC01-handoff.md) and run `python scripts/check_uc01_build.py` against the dedicated test PostgreSQL container.

UC14 provides public review lists plus Customer-only eligibility and submission at `/api/v1/movies/{movieId}/reviews` and `/api/v1/movies/{movieId}/review-eligibility`. Submission requires a SUCCESS booking, its SUCCESS/VERIFIED payment and a USED ticket for the same movie and owner. Reviews are unique per Customer/movie; public movie averages and counts are derived from stored reviews. See [UC14 evidence](docs/test/UC14-handoff.md).

Set `DATABASE_URL` to a PostgreSQL connection URL in `.env` or the process environment. The backend loads `.env` from the working directory or the nearest parent before starting; existing environment variables take precedence. A missing `.env` is allowed, while an unreadable or malformed file stops startup. `BIND_ADDR` is optional and defaults to `127.0.0.1:3000`.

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
| `make test` | Runs `sql/tests/` and checks for 38 public tables, excluding migration history. |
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

Run PostgreSQL, the Rust backend, and the Vite frontend in three separate terminals on your development machine. The browser connects to Vite on port `5173`. Vite proxies `/api`, `/health`, and `/ready` to the backend, so this development setup does not require backend CORS configuration.

```text
Browser --> Vite frontend :5173 --> Rust backend :3000 --> PostgreSQL :5432
                                HTTP proxy               SQL
```

### Prerequisites

- Docker, Docker Compose, `make`, and Bash
- A stable Rust toolchain supporting edition 2024, including Cargo
- Node.js 22 or later, including npm

### First-Time Setup

Run these commands from the repository root. If you already have a `.env` file, keep your existing settings.

```bash
cp .env.example .env                          # Database credentials and port
cp src/frontend/.env.example src/frontend/.env # Backend address for the frontend proxy
(cd src/frontend && npm install)
```

### Start the Services

**Terminal 1: PostgreSQL, migrations, and seed data**

```bash
make up              # Start PostgreSQL 16 and wait for readiness
make migrate         # Apply pending migrations; safe to rerun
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

The backend automatically loads `.env` from the working directory or the nearest parent containing that file. Both the repository root and `backend/` can therefore use the root `.env`. You do not need to export `DATABASE_URL`; existing terminal environment variables take precedence over `.env`. If you change the PostgreSQL user, password, or port, update `DATABASE_URL` in `.env` and restart the backend.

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

The frontend stores only the `accessToken` in the tab's `sessionStorage`. The token is removed when the tab closes and is never placed in a URL or `localStorage`; roles are not persisted. After a page reload, the frontend calls `GET /api/v1/auth/session` and permits access to `/staff` or `/admin` only after the server confirms the role. If the server is unavailable, these areas remain inaccessible and a retry button is shown. Signing out calls `DELETE /api/v1/auth/session` and removes the client token whether or not the request succeeds.

### Troubleshooting

| Symptom | Cause and Resolution |
| --- | --- |
| Sample account login reports an incorrect email or password | Run `make seed-dev-auth`, including after reseeding. |
| Login reports that the server is unavailable | Start the backend and check that `VITE_BACKEND_ORIGIN` matches `BIND_ADDR`. Verify with `curl http://127.0.0.1:3000/health`. |
| `/ready` returns `503` | Check that PostgreSQL is running and `DATABASE_URL` is correct. |
| Port `5432` or `3000` is already in use | Change `POSTGRES_PORT` and `DATABASE_URL` in `.env`, or change `BIND_ADDR` and the corresponding `VITE_BACKEND_ORIGIN`. |

## Repository Layout

- `backend/` contains the Rust crate and Cargo lockfile. [main.rs](backend/src/main.rs) starts the server, [config.rs](backend/src/bootstrap/config.rs) loads settings, [pool.rs](backend/src/infrastructure/database/pool.rs) initializes the SQLx pool, and [http/](backend/src/http) defines the router and handlers.
- `src/frontend/` contains the Vite + React web app: customer screens and the Staff/Admin shell ([README](src/frontend/README.md)).
- `docs/api/` contains the [target API guide](docs/api/README.md), the [OpenAPI 3.1 contract](docs/api/openapi.yaml), and the use-case mappings and acceptance scenarios. The contract validator checks the specification and related documents.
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

## Mock Payment Gateway

UC04 uses a Cloudflare Worker for checkout, signed webhook, payment polling and
approved full refunds. Set `MOCK_GATEWAY_BASE_URL` and
`MOCK_GATEWAY_WEBHOOK_SECRET` in backend `.env`. The base URL is
`https://medi-cine-mock-payment-gateway.medi-cine.workers.dev/`; use the same secret
in the Worker. Run `ngrok http 3000` for the local backend and set the Worker
`BACKEND_WEBHOOK_URL` to the ngrok HTTPS origin plus the webhook path. Redeploy
the Worker whenever that destination changes. See the
[operating runbook](docs/test/payment-worker-ngrok.md) for exact steps and checks.
See [deploy/local setup, scenario controls and replay](mock-payment-gateway/README.md)
and [verification evidence](docs/test/mock-gateway-handoff.md).
The webhook is now `POST /api/v1/integrations/payments/gateway/webhook` with JSON,
HMAC-SHA256 and integer VND. Other payment operation IDs and paths are unchanged.

The customer booking page now has an active **Thanh toán giả lập** action. Checkout
opens in a separate tab showing QR immediately, with no card-entry option. Scan
and confirm on the phone, or continue on the same device. The confirmation page
has a collapsed **Kịch bản mô phỏng** selector: success (default), failure, timeout,
delay, late success, duplicate and conflict. Choose a preset before confirming;
use a new booking for each case. See the
[7-case checklist and expected results](docs/test/payment-simulation-checklist.md).
Returning to the booking
page refreshes the server result
and offers electronic tickets after SUCCESS. See [frontend payment verification](docs/test/frontend-payment-handoff.md).
