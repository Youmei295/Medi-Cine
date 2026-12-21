# MEDI-CINE — Web App (frontend)

React 19 + TypeScript + Vite + Tailwind CSS v4 + React Router. One app holds
SAD component 1 (Customer Web App) and component 2 (Staff and Admin
Dashboard, `/staff/*` and `/admin/*`). Every screen reads the real backend
through `/api/v1`; there is no mock data in the app.

## Run

Use Node.js 24, which is also the version used in CI.

```bash
cd src/frontend
npm ci
npm run dev           # http://localhost:5173, proxies /api, /health, /ready to the backend
npm run build         # type-check and build the cinema app plus the gateway checkout
npm run build:gateway # build the gateway checkout into dist/gateway/
npm run lint          # oxlint
npm run test:e2e      # every Playwright spec in tests/ (API stubbed, no backend needed)
npm run test:payment  # the payment spec only
```

Screens that read cinema data need PostgreSQL and the Rust backend.
The full-stack setup lists development accounts for each role.
[Run the full stack](../../README.md#run-the-full-stack).

Vite uses the defaults below without a frontend `.env`. Copy
`.env.example` when you need to override a value.

| Variable in `src/frontend/.env` | Use |
|---|---|
| `VITE_BACKEND_ORIGIN` | Where the dev proxy sends `/api` (default `http://127.0.0.1:3000`) |
| `VITE_API_BASE_URL` | Base path in the browser; keep `/api/v1` in development |
| `VITE_SEAT_REALTIME_ENABLED` | `false` refreshes the seat map over REST only |
| `VITE_PUSH_VAPID_PUBLIC_KEY` | Public VAPID key (P-256 base64url) matching backend `PUSH_VAPID_PUBLIC_KEY` when Web Push (UC20) is enabled |

Store the gateway secret in the backend's root `.env` and the gateway's
secret configuration. The browser can read every `VITE_*` value.

## Routes

| Path | Who | Use case |
|---|---|---|
| `/` | everyone | Home: movies showing today, now showing and coming soon (UC01) |
| `/movies` | everyone | Catalogue; tab, search and genre stay in the URL (`?status=coming-soon&q=…&genre=…`) (UC01) |
| `/movies/:movieId` | everyone | Details, trailer, showtimes by day (`?date=YYYY-MM-DD`), reviews (UC01, UC14) |
| `/login` | everyone | Sign in; `?mode=register` to register; `?redirect=` returns to the page that asked (UC06) |
| `/showtimes/:showtimeId/seats` | everyone (hold: customer) | Seat map, live updates, hold timer (UC02) |
| `/checkout?holdId=…&showtimeId=…` | customer | Server quote, discount code, confirm (UC03, UC18) |
| `/bookings/:bookingId` | customer | Booking status and payment through the mock gateway (UC03, UC04) |
| `/bookings`, `/bookings/:bookingId/tickets`, `/tickets/:ticketId` | customer | History and QR e-tickets (UC11, UC05) |
| `/profile`, `/notifications`, `/notifications/:notificationId` | customer | Profile and password; inbox, bell, and browser Web Push toggle (UC06, UC16, UC20) |
| `/staff/check-in` | staff, admin | Ticket check-in and read-only lookup (UC12, UC19) |
| `/admin` and `movies`, `rooms`, `showtimes`, `pricing`, `promotions`, `reports` | admin | Overview, catalogue, rooms and seats, schedule, prices, promotions, reports (UC07–UC10, UC13, UC15) |
| `/dev/ui-kit` | development build only | Shared components and tokens in one page |

The assistant bubble (UC17) appears on customer pages when the backend
reports `aiEnabled`. Browser Web Push controls (UC20) appear on `/notifications`
when the backend reports `pushEnabled` (or when this browser still holds a
subscription to deactivate), backed by `public/sw.js` and `public/manifest.webmanifest`.
See [Optional: Browser Web Push Notifications (UC20)](../../README.md#optional-browser-web-push-notifications-uc20)
for VAPID key generation and local setup.

## Folders

| Path | Content |
|---|---|
| `src/index.css` | Design tokens (`@theme`) and the reduced-motion block |
| `src/app/` | Routers (`router.tsx`, `AdminRouter.tsx`), layouts, `RoleGuard`, lazy page imports |
| `src/pages/` | One file per customer screen; `admin/` and `staff/` for the workspace; `home/`, `movie-detail/` hold their hooks |
| `src/components/ui/` | Shared kit: `Button`, `LinkButton`, `Panel`, `Field`, `Input`, `Select`, `Textarea`, `StatusBadge`, `Notice`, `ConfirmDialog`, `DataTable`, `CursorPagination`, loading, empty and error views |
| `src/components/` | `seat-map/`, `movie/`, `tickets/`, `staff/`, `admin/room-layout/`, `notifications/`, `assistant/`, `PaymentCheckout`, `BookingSteps`, `HoldUrgency`, `RequireCustomer` |
| `src/api/` | `client.ts` (`apiRequest`, `ApiHttpError`, bearer token, `Idempotency-Key`) and one file per API area, named after the `openapi.yaml` operations |
| `src/types/api.ts` | Types matching `docs/api/openapi.yaml` |
| `src/lib/` | Formatters (VND, Vietnam time), session, capabilities, API error copy, realtime seats, page titles |
| `src/hooks/` | `useCountdown`, `useRouteAnnouncer` |
| `gateway/` and `src/gateway/` | HTML entry point, React checkout and checkout browser smoke test |
| `tests/` | Playwright specs and `tests/support/api.ts` (API stub) |

## Session and access

- Only the bearer token is kept, in `sessionStorage` for this tab (never in a
  URL or `localStorage`). After a reload `getSession` restores the user and
  role; a new tab signs in again.
- `RequireCustomer` and `RequireRole` (`src/app/RoleGuard.tsx`) check the
  session with the server before showing anything: a skeleton while
  checking, `/login?redirect=…` when signed out, a retry notice when the
  server cannot be reached, and a 403 panel for the wrong role. The backend
  still enforces the role on every call.

## Booking and payment

The page never decides a price, a seat state or a ticket (D4). Checkout
asks for a fresh server quote and confirms before it uses a changed one. An
uncertain booking response is recovered by reading the hold, and a retry
reuses the same `Idempotency-Key`. A booking stays **Chờ thanh toán** until
the backend verifies payment. **Thanh toán giả lập** opens the signed QR
checkout URL from the backend. The project Worker serves the React bundle
produced by `npm run build:gateway`. Set `MOCK_GATEWAY_BASE_URL`
in the backend's root `.env`. See the [gateway setup](../../mock-payment-gateway/README.md#use-the-deployed-worker)
and the [payment simulation checklist](../../docs/test/payment-simulation-checklist.md).

## Design rules (read before changing the UI)

| Source | What it settles |
|---|---|
| `docs/analysis and design/UI_Design_Brief.md` | Direction "Phòng chiếu", tokens, screens, seat states, required states, copy rules, motion limits |
| `DESIGN.md` (repo root) | The system as built: components, admin and staff patterns, motion table, do's and don'ts |
| `src/index.css` | The tokens themselves: use `bg-wall`, `text-lamp`, `rounded-control`, `text-step-2`…, never raw hex or px |

Fixed conventions: UI text in Vietnamese, code comments in English. Amber
(`lamp`) only for actions, selection, focus and time; `moss` only for
confirmed or valid states. Status never by colour alone. Errors say what
happened and what to do, without "Vui lòng" or apologies; one action keeps
one name on every screen. Skeletons are static. Motion stays within
150–250 ms on `transform` / `opacity`, with a reduced-motion branch.

## Add a screen

1. **Data.** Add the operation to `src/api/<area>.ts` with the name and shape
   from `docs/api/openapi.yaml` (types in `src/types/api.ts`), through
   `apiRequest`; pass `idempotencyKey` where the contract requires it. Map
   error codes to Vietnamese copy (`src/lib/apiErrorMessages.ts`).
2. **Page.** `src/pages/<Name>Page.tsx`. Call `usePageTitle('<title>')`,
   passing `null` while loading. Cover loading (skeleton in the real
   layout's shape), empty and error ("Thử lại") from the start.
3. **Route.** A stable English path; customer pages are lazy imports in
   `src/app/lazyPages.ts` mounted in `router.tsx`, workspace pages go under
   the right guard in `AdminRouter.tsx`.
4. **Selectors.** Give each input and button a stable `id` (and `name` for
   inputs) and add it to [frontend-selectors.md](../../docs/test/frontend-selectors.md),
   which the Katalon scripts use.
5. **Verify.** Normal, loading, empty and error states in a browser; allowed
   and refused roles for protected pages; a Playwright spec when the screen
   changes data.

If new Tailwind classes have no effect in `npm run dev`, restart the dev
server (the build is not affected).

## Tests

`tests/*.spec.ts` run against the Vite dev server with `/api/v1` stubbed by
`page.route`. They need no backend, account or secret. The seat and pricing
specs use `tests/support/api.ts` and reject unanswered calls. The payment
spec has its own mock gateway and returns HTTP 500 for unexpected calls.

| Spec | Covers |
|---|---|
| `payment.spec.ts` | Pending booking, gateway session, retries, expiry (UC04) |
| `seat-selection.spec.ts` | Seat states in words, keyboard selection, sign-in redirect, hold, conflict, release (UC02) |
| `admin-pricing.spec.ts` | Price matrix, validation, confirm before edit, create, version conflict, role refusal (UC10) |
| `push-notifications.spec.ts` | Enable/disable Web Push, denied permission, 409/422 handling, idempotency retry, manifest & Service Worker rules (UC20) |

`@playwright/test` expects its own Chromium build. If it is not installed,
run the specs with the installed Chrome: `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e`.

`npm run test:gateway` runs a browser smoke test against the deployed Cloudflare
checkout using the gateway URL and secret from the root `.env`.
See the [gateway verification commands](../../mock-payment-gateway/README.md#verification).

## Verify states

Use the sample data from the full-stack setup for normal screens and an
isolated database for scenarios that change data.

| State | How to reproduce in the browser |
|---|---|
| Loading | Delay the API response with Playwright `page.route`; a static, labelled skeleton shows while it waits. |
| Empty | A search with no results, a new customer with no activity, or a stubbed empty list. |
| Error and retry | Answer the request with HTTP 503; the Vietnamese error and "Thử lại" appear, and recover once the stub is removed. |
| Access denied | Open protected URLs signed out, with the wrong role, and with another customer's booking. |

## Screenshots

- PA4-b screenshots: `docs/analysis and design/ui-prototype-screenshots/`
  (21/11/2026), described in `UI_Prototype_v1.0.md` with a PDF copy
  (`UI_Prototype_v1.0.pdf`; rebuild it after editing the Markdown).
- Current screens: start the full stack, sign in in the same tab, and
  capture at 1440 px (customer pages also at 768 and 375 px).

## Before a commit

`npm run build`, `npm run lint` and `npm run test:e2e` pass; the console
stays clean on the main flow (Home → details → seats → sign in → hold →
checkout → booking); no page scrolls sideways at 375 px. Phase-end checks
add `npx impeccable detect` and a browser pass over every route.
