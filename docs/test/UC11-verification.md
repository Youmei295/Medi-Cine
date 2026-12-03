# UC11 booking history verification

The HTTP integration tests send requests through the Axum router with real PostgreSQL sessions. SQLx applies the repository migrations and loads the BE-02 and BE-05 fixtures into isolated local test databases. Payment confirmation uses the repository's signed simulation callback. The hold-expiry job creates the expired booking state.

## Booking history integration tests

Run `cargo test --locked --manifest-path backend/Cargo.toml --test be05 uc11_ -- --nocapture` with `DATABASE_URL` set to the local PostgreSQL test connection.

| Contract scenario | Result | Evidence |
| --- | --- | --- |
| SC-U11-B01 | PASS | A customer's own history sorts newest first. Two bookings created at the same instant paginate by descending public ID. A booking inserted after page one appears on refresh, and the continuation returns the other original booking exactly once. |
| SC-U11-B02 | PASS | The detail response preserves the saved seat, showtime and price snapshot and payment deadline after pricing changes. A confirmed booking shows `SUCCESS` and issuance changes from `PENDING` to `READY` after the issuer runs. |
| SC-U11-A01 | PASS | A customer with no booking and a valid status filter with no matches each receive `200`, an empty array and a null cursor. |
| SC-U11-A02 | PASS | The expired booking stays visible with `EXPIRED`, `HOLD_EXPIRED`, issuance `NOT_REQUESTED` and zero ticket rows. The existing verified decline test also asserts that history returns `FAILED`, `PROVIDER_PAYMENT_FAILED` and issuance `NOT_REQUESTED`. |
| SC-U11-A03 | PASS | At the deadline, both reads still see the stored `PENDING` status and detail reports zero seconds. The expiry job subsequently commits the transition. An initiated payment with no final result returns `PENDING` and provider outcome `UNKNOWN`. |
| SC-U11-A04 | PASS | Both endpoints return `401 AUTH_REQUIRED` for missing and expired sessions. |
| SC-U11-A05 | PASS | Both endpoints return `503 SERVICE_UNAVAILABLE` through the production router with the PostgreSQL pool closed. Booking detail returns the same stored data after reconnecting. |
| Ownership and validation | PASS | Another customer receives an empty list and the same 404 code, message and details for a foreign booking and a missing booking. Both routes return 403 for an administrator. Trace IDs are assigned per request. A client-supplied owner, invalid status, repeated status, invalid limit, malformed cursor, another customer's cursor and a cursor for a different filter are rejected. |

```text
test uc11_history_conceals_foreign_bookings_and_validates_auth_and_queries ... ok
test uc11_history_pages_current_states_and_immutable_snapshots ... ok
test uc11_production_router_reads_history_and_reports_database_outage ... ok
```

## Backend regression tests

`cargo test --locked --manifest-path backend/Cargo.toml` passed 103 tests, including two UC11 unit tests and three dedicated UC11 integration tests. Two pre-existing seed-dependent tests were ignored by the default suite.

## Contract and formatting checks

`python docs/api/validate_contract.py`, `cargo fmt --check --manifest-path backend/Cargo.toml` and `git diff --check` passed.

## Cursor review

The keyset predicate and sort use the same timestamp and public ID tuple. The token stores that tuple and a fingerprint of the operation, owner, sort and status filter. No sequential database ID is encoded. The authenticated owner is applied to every SQL read, including continuation requests.
