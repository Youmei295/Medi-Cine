# BE-02 booking persistence verification

The BE-02 fixture and transaction probes are **TEST / DEMO ONLY**. Each `#[sqlx::test]` applies repository migrations and loads the fixture into a separate PostgreSQL database. Use a disposable PostgreSQL instance with a database-creation role. The Rust helpers take a fixed UTC time per operation and call PostgreSQL directly.

From the repository root, set `DATABASE_URL` to the disposable instance and run the gates below. For the migration gate, target a new empty database.

```sh
sqlx migrate run --source sql/migrations
cargo fmt --check --manifest-path backend/Cargo.toml
cargo build --locked --manifest-path backend/Cargo.toml
cargo test --locked --manifest-path backend/Cargo.toml
```

To load the baseline into a local demo database after migration, run the following command. Re-running the seed preserves existing rows. Use a fresh disposable database to reset the sequence.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f backend/tests/fixtures/be02.sql
```

The demo seed uses the existing UUID columns. Use `be02_demo.id('shw_demo_01')` to look up a UUID by its alias. SQLx then loads `be02_contract_ids.sql` in each isolated test database. That fixture stores the literal contract IDs for the actors `usr_demo_01`, `usr_demo_02`, `stf_demo_01` and `adm_user_01`, the movie `mov_demo_01`, the room `rom_demo_01`, the showtime `shw_demo_01` and the seats `seat_a01` and `seat_a02`. The synthetic actors have role-bound sessions with fixed issue and expiry times. Test transactions create `hld_demo_01`, `qte_demo_01`, the optional `qte_demo_02`, `bkg_demo_01` and the payment UUID derived from `pay_demo_01`.

The fixture clock starts at `2026-11-20T10:00:00Z`. The initial layout version is 1, inventory version is 42, and pricing version is 1 at 100,000 VND per seat. The demo schema contains fixed and percentage promotions, expired and ineligible promotions, and a minimum payable threshold of 5,000 VND. The pricing and promotion doubles can coexist with the development seed.

| Foundation | Contract scenarios exercised at the database boundary |
| --- | --- |
| Holds | SC-U02-B03, SC-U02-A02, SC-U02-A05, SC-U03-A02, SC-X-SEAT-RACE, SC-X-PARTIAL |
| Quotes and booking | SC-U03-B01 through B03, SC-U03-A01, SC-U03-A03, SC-U03-A04, SC-U18-B02, SC-U18-A01, SC-U18-A02, SC-X-QUOTE-EXPIRY |
| Payment fulfillment and events | SC-U04-B03, SC-U04-A01, SC-U04-A02, SC-X-PAYMENT-EXPIRY-RACE and the cancellation fence from SC-X-CANCEL-RACE |

Migration `017` creates the payment domain event ledger and protects the committed booking snapshot against updates. The tests check schema version 1 and aggregate version 1 for the first event of each payment. For the seeded upgrade, run `sqlx migrate run --source sql/migrations --target-version 16` against a separate disposable database. Load both development seeds and `backend/tests/fixtures/be02.sql`, then run `sqlx migrate run --source sql/migrations` and rerun the seeds. If a disposable environment needs rollback, recreate it at migration `016` and reapply the seeds.

### Local verification (2026-12-01)

The checks ran on `main` at `a29b514` plus the BE-02 working-tree changes, using PostgreSQL 16.15 bound to loopback with disposable fresh and seeded databases.

| Check | Result | Evidence |
| --- | --- | --- |
| `cargo fmt --check` and `cargo build --locked` | PASS | Formatting and build succeeded. The build reported an unused `tower-http` dependency. |
| `sqlx migrate run --source sql/migrations` | PASS | Applied `001`–`017` to an empty database. |
| Seeded migration `016` to `017` | PASS | Loaded the development and BE-02 seeds before upgrading. Refreshed both seeds after upgrading. |
| `cargo test --locked` | PASS | 28 passed, including all 11 BE-02 tests. Two existing tests are ignored by default. The database readiness/session test passed when run separately on the seeded database. The BE-04 discovery test remains ignored pending its API. |
| PostgreSQL constraint checks | PASS | All 18 files in `sql/tests/` passed via `psql`. The table count was 35, excluding migration history. |
| Historical provider verifier unit tests | PASS (original checkout) | Superseded; current mock verification is recorded in mock-gateway-handoff.md. |
| `python docs/api/validate_contract.py` | PASS | OpenAPI and traceability validation covered all 20 use cases and 90 alternative flows. |

## Q-01 mock gateway follow-up

The earlier external-provider setup and access checks are superseded by the approved
2026-12-06 mock gateway decision. They are not verification of the mock Worker.
See [mock gateway setup](../../mock-payment-gateway/README.md) and
[current verification](mock-gateway-handoff.md). The database/concurrency evidence
above remains historical evidence for its original checkout.

### Sandbox evidence (2026-12-01)

Historical external-provider evidence is retained in Git history. Use the current
mock gateway handoff for executable commands and validation status.
