# Mock Payment Gateway

UC04 uses this Cloudflare Worker for initiation, checkout, signed webhook delivery,
status polling and approved full refunds. No real money is moved. Backend operation IDs
remain unchanged. The breaking callback contract is now
`POST /api/v1/integrations/payments/gateway/webhook` with JSON.

## Configure and deploy

Backend `.env` needs:

```dotenv
MOCK_GATEWAY_BASE_URL=https://medi-cine-mock-payment-gateway.medi-cine.workers.dev/
MOCK_GATEWAY_WEBHOOK_SECRET=<a-random-shared-secret>
```

Use the same secret in the Worker. From this directory:

```sh
npm install
npx wrangler login
npx wrangler secret put MOCK_GATEWAY_WEBHOOK_SECRET
npx wrangler deploy --durable-objects-code-update-mode immediate
```

Set `vars.BACKEND_WEBHOOK_URL` in `wrangler.jsonc` to the reachable backend URL,
including `/api/v1/integrations/payments/gateway/webhook`, then deploy again.
The current setup uses ngrok HTTPS forwarding to the local Rust backend (`ngrok http 3000`).
See the [Worker + ngrok runbook](../docs/test/payment-worker-ngrok.md) for startup,
URL changes, webhook probes, QR acceptance and troubleshooting. An empty
URL keeps callbacks durably queued for manual export/replay. The Worker never
accepts a backend destination from checkout input.

Local development: create an ignored `.dev.vars` with
`MOCK_GATEWAY_WEBHOOK_SECRET` and optionally `BACKEND_WEBHOOK_URL`, run
`npm run dev`, and set the backend base URL to `http://localhost:8787/`.
The adapter permits HTTP only on loopback and HTTPS for remote gateways.

Storage uses a SQLite-backed Durable Object per provider reference, with durable
alarms for delay and delivery retries. See [Cloudflare storage documentation](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/).
Deployment is an operator action; local test results do not imply a deployed Worker.

## Protocol

- `POST /payments`: register a checkout; same reference/amount/account/dates reuse
  the existing record. The backend commits its logical payment and UUID first.
  A timeout returns the existing backend payment with an uncertain session; retry
  creation using that reference. The returned checkout URL is signed and contains no secret.
- `GET /checkout?...`: Medi-Cine styled QR checkout with a fixed amount and countdown.
  Scan on a phone or continue on the same device to confirm simulated payment.
- `GET /checkout/mobile?...`: signed mobile session opened by QR. Scanning is
  read-only; the customer explicitly confirms simulated payment.
- `POST /checkout/confirm`: signed session confirmation, expiry guarded and
  idempotent across tabs/devices. Browser confirmation defaults to success.
  The phone confirmation page offers a collapsed **Kịch bản mô phỏng** selector.
  Scenario and delay query parameters also remain available for API test tools.
- `GET /checkout/status?...`: signed browser-session status, polls every three
  seconds. Reports gateway outcome separately from backend acknowledgement;
  neither the page nor its session token can grant tickets or invoke admin tools.
- `POST /webhook/payment?scenario=duplicate&delaySeconds=0`: choose an outcome
  using signed administrative controls from the Python tool below.
- `GET /payments/{providerRef}`: authenticated signed status query, equivalent to
  provider polling. Pending status (`01`) remains unresolved.
- `POST /refunds`: authenticated full refund with stable `requestId` from the
  approved refund intent UUID. Repeated submission returns the same transaction.
  Status polling returns the refund record after submission. The backend verifies
  its type, original reference, amount and refund identity before completing it.
- `POST /events`: signed request exports durable events and replayable payloads.
  Delivery diagnostics include `attempts`, `lastAttemptAt`, `lastHttpStatus`,
  `lastAck` and, on failure, `lastError`/a bounded `lastResponsePreview`.
  `NON_JSON_RESPONSE` distinguishes a tunnel/Cloudflare HTML error from
  `BACKEND_REJECTED` (JSON ACK such as 97), `TIMEOUT` and `FETCH_ERROR`.
  These fields are admin-tool diagnostics, not checkout status or payment evidence.
- `POST /replay`: signed request schedules immediate retry of already-created,
  undelivered payloads. Future delayed callbacks retain their original due time.

Webhook JSON fields: `accountId`, `providerRef`, `amount` (integer VND),
`responseCode`, `statusCode`, `transactionId`, optional `paidAt`, `signature`.
The backend rejects duplicate/unknown JSON fields. HMAC-SHA256 signatures are
64 hexadecimal characters and verified before domain changes. Webhooks/checkout
sign all scalar fields except `signature`, sorted by field name and form-encoded
(`+` for spaces, `%2A` for `*`, `~` unescaped), joined with `&`.
Query/refund requests and responses use the explicit ordered field lists in
`src/protocol.js`, joined with `|`; the backend uses the same lists.
Amounts represent integer VND everywhere; webhooks and responses use JSON integers, while signed registration/refund metadata use decimal strings. Signing converts values to decimal strings.
The existing 5,000 VND business minimum is retained in backend quote/payment validation.

## QR checkout

Checkout displays QR immediately. Card selection, bank selection and card entry
have been removed. Scan with a phone camera and explicitly confirm simulated
payment, or choose **Tiếp tục trên thiết bị này** to confirm on the same device.
The amount is rendered from the stored payment and cannot be edited. Browser
confirmation defaults to success. Open **Kịch bản mô phỏng** on the phone
confirmation page for fail, timeout, delay, late success, duplicate or conflict.
Delay accepts whole seconds from 1 to 86,400. For late success, confirm before
expiry; the Worker schedules the result at least five seconds after its stored
expiry, independently of the phone clock. Selecting a preset alone does not submit.
The desktop QR page keeps polling; it has no scenario selector. Each payment
accepts its first confirmation only; reload does not switch the submitted preset.
Use a new booking for another case. See the
[7-case acceptance checklist](../docs/test/payment-simulation-checklist.md) for
expected backend results, executable checks and public-test evidence limits.

QR is generated inside the Worker (no third-party QR API). Its signed link is
scoped to one payment/session and cannot export events, replay callbacks, issue
refunds or query another payment. The link is a bearer capability: do not share
checkout links/screenshots for active transactions. Opening the link does not pay.
Confirmation before expiry queues one durable event batch. Delayed batches may
complete later; normal booking expiry/reconciliation rules still apply.

Both phone and desktop poll gateway status. A queued response does not mean
success. Gateway collection and backend receipt have separate messages. Always
return to the Medi-Cine booking tab for authoritative booking/ticket status.
Existing frontend polling is reused; the backend/API contract is unchanged.

The result action is **Quay lại Medi-Cine để xem vé**, replacing manual status
refresh. On click it focuses the original booking tab, requests a backend refresh,
and closes the script-opened checkout. The original tab keeps `opener` detached;
a message bridge validates source, origin and a per-tab nonce. No payment result
is accepted from a message. Checkout never closes itself just because success arrived.

When the original tab is gone or the link was opened manually, the validated
`mediCineReturn` URL fragment is a fallback for navigation in the current tab.
Loopback frontend origins are allowed by default. Other frontend origins must be
explicitly listed in `CHECKOUT_RETURN_ORIGINS` (comma-separated exact origins,
for example `https://cinema.example.com`; an explicit HTTP LAN origin is supported
for local demos). Only `/bookings/{id}` paths are accepted, without credentials,
queries or fragments. This fragment is navigation context, not signed payment
evidence. QR does not copy a computer's localhost return URL onto the phone.
The phone action is **Hoàn tất và đóng trang**; if closure is blocked, it explains
how to close manually and return to the computer's Medi-Cine tab.

For a phone on the same Wi-Fi as a completely local gateway, run
`npm run dev -- --ip 0.0.0.0`, allow its port in Windows Firewall, and set this in
the ignored `.dev.vars` (replace the address with the computer's LAN IP):

```dotenv
CHECKOUT_PUBLIC_ORIGIN=http://192.168.1.10:8787
```

This changes the QR destination only. Backend `MOCK_GATEWAY_BASE_URL` can remain
`http://localhost:8787/`; a local gateway can call the local backend without a
tunnel. Set `BACKEND_WEBHOOK_URL` accordingly. Without the public-origin setting,
QR uses the origin of the checkout request: a `localhost` QR cannot be opened on
a different phone. With the public Worker URL, no origin override is necessary.

Checks: `npm test`; `node scripts/checkout-browser-smoke.js` (uses Chrome plus the
existing frontend Playwright/jsQR dependencies; `PLAYWRIGHT_CHANNEL=msedge` is
also supported). For browser coverage of actual Wrangler bundling, run
`scripts/runtime-smoke.js` with `MOCK_GATEWAY_BROWSER_CHECK=1`, a running local
gateway, and the test base URL/shared secret in the environment. See the
[checkout handoff](../docs/test/gateway-checkout-handoff.md) for evidence.

Outbound delivery regression check (real workerd and a separate local HTTP mock
backend, no real bookings): bundle with `npx wrangler deploy --dry-run --outdir
.wrangler/diagnostic-dry-run`, then run `node scripts/runtime-webhook-smoke.js`.
It verifies signed delivery/ACK and that redirects are not followed. Delivery uses
`redirect: "manual"` for the pinned compatibility date; `redirect: "error"` needs
an additional Cloudflare flag and otherwise fails before sending any request.

An ACK with `RspCode` `00` or `02` ends delivery; HTTP errors, `99` and other
ACKs retry after 30 seconds. Callback payloads are persisted before forwarding,
so backend downtime and Worker restarts preserve evidence. Duplicate sends the
identical signed payload twice. Conflict sends success then failure, while the
provider status remains success for authoritative reconciliation. Timeout sends
nothing and leaves the provider pending; backend expiry and reconciliation jobs
retain their existing schedules and rules. A late collection never reopens an
expired booking; refund still requires separately audited approval.

## Exercise and replay

Set the backend environment variables in your terminal too, then from repo root:

```sh
python scripts/verify_mock_gateway.py scenario --ref REFERENCE --scenario duplicate
python scripts/verify_mock_gateway.py scenario --ref REFERENCE --scenario late --delay-seconds 605
python scripts/verify_mock_gateway.py scenario --ref REFERENCE --scenario timeout
python scripts/verify_mock_gateway.py scenario --ref REFERENCE --scenario conflict
python scripts/verify_mock_gateway.py events --ref REFERENCE
python scripts/verify_mock_gateway.py replay --ref REFERENCE
```

For an unreachable local backend, save a `payload` object from `events` output to
an untracked JSON file. It includes its signature; do not alter it before replay.

```sh
python scripts/verify_mock_gateway.py verify-webhook --input callback.json
python scripts/verify_mock_gateway.py replay-backend --input callback.json --backend-url http://localhost:3000/api/v1/integrations/payments/gateway/webhook
```

## Verification

`npm test` uses Node's built-in test runner with in-memory Durable Object storage;
it checks signing, initiation/retry, scenarios, offline replay and refund behavior.
Use `npx wrangler deploy --dry-run` to validate bundling, and `npx wrangler dev`
for real local Durable Object persistence. Backend PostgreSQL tests exercise the
state transitions and concurrency independently of a public Worker.

With `wrangler dev` running and the shared secret set in the terminal, run
`node scripts/runtime-smoke.js` from this directory for a real local Durable Object
check of initiation, checkout, signed query, queued duplicate callbacks and refund retry.

## Customer frontend

On the pending booking page, choose **Thanh toán giả lập**. The frontend creates
or reuses the booking's payment and opens this Worker's checkout in another tab.
Scan the QR and confirm simulated payment on the phone (or continue on the same
device), then return to the original booking tab. It polls the
backend and offers electronic tickets after backend-confirmed SUCCESS. If the
browser blocks the new tab, use the displayed checkout link. Keep the backend and
ngrok running for webhook delivery. See [frontend evidence](../docs/test/frontend-payment-handoff.md).
