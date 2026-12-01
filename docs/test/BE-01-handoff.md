# BE-01 handoff

## Scope and revision

Owner Lê Hoàng Nam. Sprint 5 deadline 30 November 2026.

Base commit `ab1d975a5956ddb900b2c0de36f539894718dc5b`.
Final implementation revision `a1fce9c43775fb06d742903d3903036201495c46`.
Branch `feat/be-01-http-sessions`.
Inspect the implementation with `git diff ab1d975..a1fce9c`.

The router exposes capabilities, login, session introspection and logout under
`/api/v1`, alongside the existing probes. The actor extractor checks active
server records, absolute expiry and revocation on every protected request.
Authorization policies enforce CUSTOMER, STAFF and ADMIN access and independent
SHOWTIME_CANCEL and REFUND_APPROVE grants. Permission decisions and role denials
use the PostgreSQL audit log. Token generation uses 32 random bytes, persisted
as SHA-256 digests. Password verification uses Argon2 PHC hashes.

The Reviewer finding for SC-U06-A01 was fixed in `5c3edb0`. Missing email and
password produce safe field details, with regression assertions through the router.
Review revisions `8105f49` and `4a4a33d` reject non-object login JSON and
validate stored display names and email addresses before returning a User.
Login holds an account lock through profile validation and session insertion.
Revision `a1fce9c` returns persisted expiry precision, covered by a fractional-second clock.
Invalid stored profiles return a documented 503 error and require provisioning
repair. Session revocation remains available.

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
A regression fixture initially exceeded the database email limit. It was corrected
to exercise a database-valid 255-character email. The final run passed both suites,
formatting and build on `a1fce9c`.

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

## Independent review result

APPROVED on `a1fce9c43775fb06d742903d3903036201495c46`.
All confirmed findings were rechecked and closed. The Reviewer independently
passed formatting, build, OpenAPI validation, both SQLx suites and all 14 database
checks. Live HTTP verification covered schemas, the session lifecycle, expiry,
digest storage, secret redaction, readiness failure, request IDs and fallbacks.
The Reviewer also verified the role policies and both directions of independent
permission grants through test-only routes. Exact login and introspection expiry
equality passed with the real clock.

Migration version reservation with Huỳnh Vĩnh An remains an external coordination
item. The reviewed BE-01 implementation has no outstanding blocking findings.

## Main integration

Merged main revision `823c5d3` after its database alignment migrations 010–015.
BE-01 now uses the shared `sessions.token_hash` storage with SHA-256 hex digests
and UUID public IDs serialized as text. Permission grants use migration
`016_user_permissions.sql`. The earlier branch-only migration
`010_http_sessions.sql` is superseded. The combined schema has 34 tables.
Contract aliases remain confined to test fixtures. An additional router test
uses production UUID columns and the shared sessions table.

Merge verification passed with three router tests, 19 database checks,
migration replay, OpenAPI validation, Cargo formatting and build.
The original approval above describes the pre-merge implementation revision.
