# Mock Payment Gateway

The Rust Cloudflare Worker handles payment initiation, signed callbacks,
status queries and approved full refunds for UC04. It serves the
React/TypeScript QR checkout built in `src/frontend`.

## Use the deployed Worker

For the project demo, set these values in the backend's root `.env` and
restart the backend. The frontend opens the signed checkout URL returned
by the backend.

```dotenv
MOCK_GATEWAY_BASE_URL=https://medi-cine-mock-payment-gateway-rust.medi-cine.workers.dev/
MOCK_GATEWAY_WEBHOOK_SECRET=<same value as the Worker secret>
```

| Setting | Where to set it |
| --- | --- |
| `MOCK_GATEWAY_BASE_URL` | Repository root `.env`, read by the cinema backend. |
| `MOCK_GATEWAY_WEBHOOK_SECRET` | Repository root `.env` and Cloudflare Worker Secrets. |
| `BACKEND_WEBHOOK_URL` | Cloudflare Worker environment. Use the reachable HTTPS URL plus `/api/v1/integrations/payments/gateway/webhook`. |
| `CHECKOUT_RETURN_ORIGINS` | Cloudflare Worker environment when the cinema frontend is hosted outside loopback. Use a comma-separated list of allowed origins. |

For a cinema backend running on your machine, keep PostgreSQL, the backend,
Vite and the webhook-only tunnel running. A Worker sends callbacks to one
backend. Use a separate Worker if you need an independent end-to-end
environment. See the [deployed Worker health check](https://medi-cine-mock-payment-gateway-rust.medi-cine.workers.dev/health)
and [operating runbook](../docs/test/payment-worker-ngrok.md).

## Deploy to Cloudflare Workers

The [Worker](cloudflare/src/lib.rs) compiles to WebAssembly with
`workers-rs` and serves the React checkout. Each provider reference has a
SQLite-backed Durable Object. Its alarm continues scheduled callbacks and
retries between requests.

From the repository root, build the checkout and install the Wasm tooling.

```sh
npm --prefix src/frontend ci
npm --prefix src/frontend run build:gateway
rustup target add wasm32-unknown-unknown
cargo install worker-build --locked --version 0.9.0
cd mock-payment-gateway/cloudflare
npx --yes --package wrangler@4.171.0 wrangler deploy --dry-run
```

After Wrangler authentication, deploy from `mock-payment-gateway/cloudflare`.
Use a dedicated JSON file containing only `MOCK_GATEWAY_WEBHOOK_SECRET` with
the same value as the backend. Keep this file outside version control.

```sh
npx --yes --package wrangler@4.171.0 wrangler deploy --secrets-file PATH_TO_GATEWAY_SECRETS_JSON --var "BACKEND_WEBHOOK_URL:https://YOUR_NGROK_DOMAIN/api/v1/integrations/payments/gateway/webhook"
```

Use the public backend origin in the callback URL when the cinema backend is
already hosted. For a local backend, run this from the repository root.

```sh
ngrok http 3000 --url https://YOUR_NGROK_DOMAIN --traffic-policy-file mock-payment-gateway/cloudflare/ngrok-webhook.yml
```

The [ngrok policy](cloudflare/ngrok-webhook.yml) forwards only POST requests
to the webhook route. If the tunnel URL changes, redeploy the existing Worker
with the updated `--var "BACKEND_WEBHOOK_URL:..."`. Wrangler retains its
existing secret when the secrets file flag is omitted. Without a destination,
the Worker persists signed callbacks for later delivery and answers signed
status queries.

Verify the deployed Worker with its `/health` endpoint and [smoke test](cloudflare/smoke.ts).
The smoke test's TypeScript project uses the Node.js types installed by
`npm --prefix src/frontend ci` from the repository root.
The smoke test reads the shared secret from the process environment. Against
the public Worker it uses a fresh synthetic reference and the timeout scenario.

```sh
node smoke.ts https://YOUR_WORKER.YOUR_SUBDOMAIN.workers.dev
```

The Rust Worker has a separate storage namespace from the historical
JavaScript Worker. Use the original gateway for any reconciliation or
refund work on its historical records. The project backend has switched to
the Rust Worker for new payments. See the [cutover and verification record](../docs/test/payment-worker-ngrok.md#worker-rust-đã-triển-khai).

## Protocol

| Endpoint | Behavior |
| --- | --- |
| `POST /payments` | Registers a payment. The same reference, account, amount and dates reuse the record. |
| `GET /checkout` | Opens signed QR checkout and displays values from the registered payment. |
| `GET /checkout/mobile` | Loads the signed session from the QR link without submitting. |
| `POST /checkout/confirm` | Accepts a signed checkout session and one submission per payment before expiry. |
| `GET /checkout/status` | Reports collection and backend acknowledgement separately. |
| `GET /payments/{providerRef}` | Returns the signed collection status or the signed refund record after refund submission. |
| `POST /refunds` | Returns a signed full refund for a collected payment. Retrying the same request ID reuses its transaction ID. |
| `POST /webhook/payment` | Queues a scenario using a signed administrative request. |
| `POST /events` | Returns callback payloads and delivery diagnostics to signed administrative requests. |
| `POST /replay` | Retries undelivered callbacks with a stored payload. Delayed events that have yet to produce a payload keep their due time. |

Webhook JSON uses `accountId`, `providerRef`, integer VND `amount`, `responseCode`,
`statusCode`, `transactionId`, `paidAt` and a 64-hex `signature`. Webhook and
checkout signing sorts scalar fields by name, omits `signature`, form-encodes
each pair (space as `+`, star as `%2A`, tilde unchanged) and joins them with `&`.
Query and refund signatures use ordered fields joined with `|`. See
[protocol.rs](cloudflare/src/protocol.rs) for the field lists. Checkout session signatures
authorize the mobile page, confirmation and status of that payment.

The phone checkout offers success, failure, timeout, delay, late success,
duplicate and conflict. Delay accepts whole seconds from 1 to 86,400 in the UI.
Late success runs at least five seconds after stored expiry. Timeout leaves
provider status pending without a callback. Duplicate sends identical signed
payloads. Conflict sends success followed by a failure callback while signed
status stays successful.

Payment state and callback batches commit together in SQLite. The gateway
persists each signed payload before delivery. HTTP success with `RspCode` `00`
or `02` ends delivery. Failed attempts retry after 30 seconds, including after
a restart. Redirects are recorded as failed responses. `/events` includes
`attempts`, `lastAttemptAt`, `lastHttpStatus`, `lastAck` and failure diagnostics
such as `NON_JSON_RESPONSE`, `BACKEND_REJECTED`, `TIMEOUT` and `FETCH_ERROR`.

The React desktop and phone pages poll the gateway every three seconds. On the
result screen, the return action asks the original Medi-Cine tab to refresh
using the existing origin, source and nonce checks. If the original tab is
gone, an allowed `mediCineReturn` booking URL can be used for navigation.
The backend determines booking and ticket status from verified provider evidence.

## Exercise and replay

With the gateway URL and shared secret in your shell, run from the repository root.

```sh
python scripts/verify_mock_gateway.py scenario --ref REFERENCE --scenario duplicate
python scripts/verify_mock_gateway.py events --ref REFERENCE
python scripts/verify_mock_gateway.py replay --ref REFERENCE
```

For manual backend replay, save the original signed `payload` from the events
response to an untracked file.

```sh
python scripts/verify_mock_gateway.py verify-webhook --input callback.json
python scripts/verify_mock_gateway.py replay-backend --input callback.json --backend-url http://127.0.0.1:3000/api/v1/integrations/payments/gateway/webhook
```

## Verification

```sh
cargo test --locked --manifest-path mock-payment-gateway/cloudflare/Cargo.toml
cargo check --locked --target wasm32-unknown-unknown --manifest-path mock-payment-gateway/cloudflare/Cargo.toml
npm --prefix src/frontend run test:gateway
```

Rust unit tests cover signing and payment scenario rules. The Playwright test
uses the Worker URL and secret from the root `.env`. It checks the deployed QR
checkout with a synthetic timeout and verifies that it queues no callback. It
uses Chrome by default and accepts `PLAYWRIGHT_CHANNEL=msedge` for Edge.

## Build output and local state

Keep `cloudflare/src/`, `cloudflare/wrangler.jsonc`, `cloudflare/Cargo.toml`
and `cloudflare/Cargo.lock`. Cargo and the Worker build recreate
`cloudflare/target/` and `cloudflare/build/`.
Wrangler working directories can contain caches, logs and local data. Check
any `state/` and `pgdata/` directories before removing the parent `.wrangler/`.
