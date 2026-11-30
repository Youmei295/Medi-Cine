# BE-01 handoff

## Scope and revision

Owner Lê Hoàng Nam. Sprint 5 deadline 30 November 2026.

Base commit `ab1d975a5956ddb900b2c0de36f539894718dc5b`.
Implementation and usage revision `9641b7dc5a7602b65b6e4339a9a42ded68848d37`.
Branch `feat/be-01-http-sessions`.
Inspect the implementation with `git diff ab1d975..9641b7d`.

The router exposes capabilities, login, session introspection and logout under
`/api/v1`, alongside the existing probes. The actor extractor checks active
server records, absolute expiry and revocation on every protected request.
Authorization policies enforce CUSTOMER, STAFF and ADMIN access and independent
SHOWTIME_CANCEL and REFUND_APPROVE grants. Permission decisions and role denials
use the PostgreSQL audit log. Token generation uses 32 random bytes, persisted
as SHA-256 digests. Password verification uses Argon2 PHC hashes.

The Reviewer finding for SC-U06-A01 was fixed in `5c3edb0`. Missing email and
password produce safe field details, with regression assertions through the router.

## Changed files

- `backend/Cargo.toml`, `backend/Cargo.lock`
- `backend/src/config.rs`, `backend/src/main.rs`, `backend/src/lib.rs`
- `backend/src/http/mod.rs`, `auth.rs`, `error.rs`, `sessions.rs`, `tests.rs`
- `backend/src/http/fixtures/be01.sql`
- `sql/migrations/010_http_sessions.sql`
- `scripts/test_db.sh`
- `README.md`, `docs/api/README.md`

## Verification

Checks completed on Windows with PostgreSQL 16.6 in a disposable Docker container.
SQLx creates a fresh migrated database per router test. The test clock starts at
2026-11-20T10:00:00Z and explicitly crosses the eight-hour expiry boundary.
The cinema fixture uses mov_demo_01, rom_demo_01 and shw_demo_01 at the documented time.

| Command or scenario | Result | Evidence |
| --- | --- | --- |
| `cargo fmt --manifest-path backend/Cargo.toml --check` | PASS | Final implementation revision |
| `cargo build --locked --manifest-path backend/Cargo.toml` | PASS | Final implementation revision |
| `cargo test --locked --manifest-path backend/Cargo.toml` | PASS | Two router suites, zero ignored tests |
| `python docs/api/validate_contract.py` | PASS | 66 operations, 82 schemas, 504 examples, 199 scenarios |
| `git diff --check ab1d975..HEAD` | PASS | Final implementation revision |
| `bash scripts/migrate.sh`, `bash scripts/seed.sh`, `bash scripts/test_db.sh` | PASS | Disposable Compose environment, 14 database checks |
| Seeded upgrade from migrations 001–009 to 010 | PASS | Applied SQL using psql with ON_ERROR_STOP, preserved three users and backfilled three unique public IDs |
| All `sql/tests/*.sql` after seeded upgrade | PASS | All 13 constraint tests |
| SC-U06-B02, SC-U06-B05, SC-U06-A01, SC-U06-A03, SC-U06-A04 | PASS | Login, introspection, logout, token reuse rejection, field details, inactive account, wrong role |
| Role and independent permission policies | PASS | Database principals, test-only guarded routes, live grants and audit assertions |
| Probes and request IDs | PASS | Health 200, ready 200/503, success IDs and matching error IDs |
| Full-project load and latency NFR checks | NOT RUN | BE-01 scope covers sessions, authorization and probes |

An initial test attempt during Docker startup failed to connect. After recreating
the disposable PostgreSQL instance, both suites passed.

Reproduce router tests with `DATABASE_URL=postgres://postgres@127.0.0.1:55541/postgres`.
The container `medi-cine-be01-pg` exposes this address. It uses disposable test
authentication and must be used only for isolated verification.

## Decisions and follow-up

The implementation selects eight-hour default sessions, 20 login attempts per
minute per direct peer per process, four concurrent password checks, a 20-seat
hold limit, and P/K/T13/T16/T18 capability classifications. The approved cinema
classification configuration remains open under Q-06.

Migration 010 adds user public IDs, HTTP sessions and permission grants.
Coordination with Huỳnh Vĩnh An is pending. The attempt to create the coordination
issue through the GitHub integration returned 403 Resource not accessible by
integration. Check for a conflicting migration reservation before merge.

The candidate was delivered to the existing independent Reviewer task on
1 December 2026 for final verification.
