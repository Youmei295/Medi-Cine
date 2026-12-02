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
| VNPAY verifier unit tests | PASS | 6 tests, including signed IPN, QueryDr signature verification and IPN/QueryDr correlation. |
| `python docs/api/validate_contract.py` | PASS | OpenAPI and traceability validation covered all 20 use cases and 90 alternative flows. |

## Q-01 VNPAY Sandbox

The **TEST / DEMO SIMULATION** supplies confirmed, cancelled and unknown outcomes directly to the isolated transaction probes. The checkout fixture uses the reserved `example.invalid` domain and the simulation uses no merchant credentials.

The standalone verification tool reads `VNP_TMN_CODE`, `VNP_HASH_SECRET`, `VNP_URL`, and `VNP_RETURN_URL` from the environment or repository-root `.env`. Use the checkout URL supplied in the merchant registration email. The tool accepts the project email's `sandbox.vnpaytest.vn` checkout and the `sandbox.vnpayment.vn` checkout listed in VNPAY's documentation. `VNP_QUERYDR_URL` defaults to the API URL in the QueryDr guide. The tool keeps the hash secret local for signing and verification. [VNPAY checkout and IPN documentation](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html) · [VNPAY QueryDr documentation](https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr%26refund.html)

```sh
python -m unittest discover -s scripts -p test_verify_vnpay_sandbox.py -v
python scripts/verify_vnpay_sandbox.py checkout --amount 200000
python scripts/verify_vnpay_sandbox.py verify-ipn --input path/to/ipn.txt --ref REF --amount 200000
python scripts/verify_vnpay_sandbox.py querydr --ref REF --created YYYYMMDDHHMMSS --amount 200000 --ipn-input path/to/ipn.txt
```

Use a merchant-registered HTTPS IPN URL that VNPAY Sandbox can reach. Then open the generated `checkout_url` with VNPAY test payment data. Use the `ref` and `created` from the same checkout in the remaining commands. Save the raw server-to-server IPN query outside tracked source. When given `--ipn-input`, the tool verifies the IPN before sending QueryDr, uses its provider transaction number and checks that the signed response agrees with the IPN status.

To inspect the browser return in PowerShell, copy the full URL into the prompt. The browser return is evidence for the checkout step.

```powershell
$checkout = python scripts/verify_vnpay_sandbox.py checkout --amount 200000 | ConvertFrom-Json
# Open $checkout.checkout_url and complete the test checkout before pasting the return URL.
(Read-Host "Paste the full return URL") | python scripts/verify_vnpay_sandbox.py verify-return --ref $checkout.ref --amount $checkout.amount_vnd
```

### Sandbox evidence (2026-12-01)

| Check | Result | Evidence |
| --- | --- | --- |
| Generate signed checkout with project credentials | PASS | Signed checkout accepted by the merchant Sandbox host. NCB rejected 5,000 VND under its test-bank limits and accepted 200,000 VND. |
| Sandbox test checkout and signed browser return | PASS | NCB test checkout created at 22:40:55 UTC+7 completed with response code `00` and transaction status `00`. The verifier checked the merchant, reference, amount and HMAC from the redirect to localhost. |
| Provider IPN | NOT RUN | The hostname supplied at registration, `medi-cine-example.com`, did not resolve in DNS. No reachable HTTPS receiver or captured provider IPN was available. |
| Signed QueryDr response matching that payment | FAIL | Both Sandbox hosts returned unsigned code `99` for the completed transaction. An independently signed JSON request to the documented host also returned HTTP `200` with code `99` and message `Unexpected error`. Repeating that request with the caller's public IPv4 gave the same result. |

The QueryDr checks confirmed the original checkout creation time, GMT+7 formatting, the documented signing order, fresh request IDs and the transaction identifiers from the signed browser return. The cause of code `99` remains unknown. The attempt at `20261201233900` (GMT+7) can be traced with the request ID from the local test capture. Keep the signed request and merchant secret out of Git.

The BE-02 database and test deliverables are ready for handoff. Q-01 stays **OPEN** until the merchant has a reachable HTTPS IPN callback, receives a signed provider IPN and obtains a matching signed QueryDr response.
