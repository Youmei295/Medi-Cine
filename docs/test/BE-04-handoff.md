# BE-04 — Discovery and staff session integration

## Scope and result

Prepared on 1 December 2026 against main base `0896037`. Tests use the production
router over real loopback HTTP, an ephemeral listener and a separate migrated
PostgreSQL database per SQLx test. The server clock is fixed at
`2026-11-20T10:00:00Z`; expiry is advanced without sleeping. HTTP requests have
a five-second timeout and bypass system proxies. Servers stop when tests end.

The fixture keeps production UUID columns and constraints. Movie UUID suffixes
001/002/003 mean showing/coming soon/inactive; room suffixes 010/011 mean 2D/3D;
slot suffixes 021/022 are future, 023 has started and 024 is cancelled. The 022
slot starts at 18:00Z on November 20, which is November 21 in Vietnam. Each room
has one available REGULAR seat and a 100000 VND WEEKDAY price. The coming-soon
movie has no showtimes. Staff accounts are provisioned with Argon2 hashes inside
the isolated test database, not through development seed placeholders.

No frontend, business endpoint or production migration is added. Discovery
routes are still absent from this checkout. BE-04 is **prepared, pending shared
build acceptance**, not fully accepted. Ignored discovery tests are not PASS.

## Reproduction

Use a disposable PostgreSQL 16 instance with database-creation privileges.
For example, on PowerShell:

```powershell
docker run --detach --name medi-cine-be04-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55544:5432 postgres:16.6-alpine
$env:DATABASE_URL = 'postgres://postgres@127.0.0.1:55544/postgres'
cargo fmt --manifest-path backend/Cargo.toml --check
cargo build --locked --manifest-path backend/Cargo.toml
cargo test --locked --manifest-path backend/Cargo.toml
python docs/api/validate_contract.py
git diff --check
```

Reuse the container if already created. The trust-authenticated container is
loopback-bound and for isolated verification only. SQLx creates test databases;
do not point the tests at a shared application database.

Once main has listMovies, getMovie, listShowtimes and getShowtime, record its
commit (`git rev-parse HEAD`) and run the mandatory shared-build acceptance:

```powershell
cargo test --locked --manifest-path backend/Cargo.toml be04_ -- --include-ignored --nocapture
```

Do not treat a default run with the discovery suite ignored as final acceptance.
Remove the ignore attribute once discovery is integrated and stable. A missing
route during an explicit acceptance attempt is FAIL, not an automatic skip.

## Evidence and scenario coverage

| Check / scenario | Result | Evidence or limit |
| --- | --- | --- |
| Formatting and full Cargo tests | PASS | PostgreSQL 16.6, Windows; 5 passed, 0 failed, 1 explicitly ignored discovery suite |
| Production Cargo build | PASS | `cargo build --locked --manifest-path backend/Cargo.toml` |
| Contract validator and whitespace | PASS | 66 operations, 82 schemas, 504 examples, 199 scenarios; `git diff --check` clean |
| SC-U06-B02, B05, A01, A03 | PASS | Backend portions in `be04_staff_session_http`: staff login, introspection, logout, expiry, missing credentials, invalid and locked accounts; client routing is outside this test |
| Fixture integrity and session DB outage | PASS | `be04_fixture_and_session_db_failure`: migrated UUID fixture, four available seat rows, 503 |
| Discovery prerequisite, SC-U01-B01 | FAIL | Explicit include-ignored run on current checkout: `GET /api/v1/movies` returned 404, expected 200; catalogue implementation is missing |
| Remaining SC-U01 checks and combined flow | NOT RUN | Discovery suite stops at missing catalogue route; remaining assertions cover showtimes, filtering, pagination, empty results, 404/400, DB outage, then staff login/logout |
| Full SC-U01-B02/B03 and SC-U06-A04 | NOT RUN | Reviews, seat-map navigation and real admission/report authorization are outside BE-04; BE-01 policy tests are supplementary evidence only |
| Current main-based discovery + staff acceptance | FAIL | Explicit command: 2 BE-04 tests passed, discovery failed at missing `/movies`; rerun after the four discovery operations are integrated |
| UI walkthrough and load/latency NFR | NOT RUN | Outside this backend integration scope |

## Next action

Integrate the catalogue and scheduling implementations on main, then rerun all
BE-04 tests including ignored tests against that exact revision. Record commit,
PostgreSQL version, command and output here. Any failing assertion remains a
blocking acceptance finding; preserve the contract rather than adopting the
frontend mock's array or composite ShowtimeContext response shapes.

## Shared-build follow-up — 2 December 2026

UC06–UC09 integrates all four prerequisite discovery operations. The discovery
suite is enabled by default and has passed against the production router and
PostgreSQL 16.6, together with both existing staff-session tests. The earlier
FAIL/NOT RUN rows above describe the previous checkout. See the
[UC06–UC09 handoff](UC06-UC09-handoff.md) for current shared-build evidence.

The dedicated [UC01 verification](UC01-handoff.md) extends discovery coverage with
a shared contract/schema matrix for isolated tests and the real integrated binary.
Reviews, seat-map navigation and UI acceptance remain separately tracked.
