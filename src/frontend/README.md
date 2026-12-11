# MEDI-CINE — Customer Web App (frontend)

React + TypeScript + Vite + Tailwind CSS v4 + React Router.
SAD component 1 (Customer Web App) and component 2 (Admin & Staff Dashboard,
`/staff/*` and `/admin/*`) in one app.

## Run

Requires Node.js 22+ (team machine: Node 26 LTS).

```bash
cd src/frontend
npm ci
npm run dev       # http://localhost:5173
npm run build     # type-check (tsc -b) + production build to dist/
npm run lint      # oxlint
```

## Folders

| Path | Content |
|---|---|
| `src/index.css` | Design tokens (`@theme`) from `docs/analysis and design/UI_Design_Brief.md` §3 |
| `src/app/` | Router and root layout |
| `src/pages/` | One file per screen (Home, catalogue, details, login, seats, checkout, PENDING booking); `pages/home/` and `pages/movie-detail/` hold their data hooks |
| `src/components/` | `BookingSteps`, `seat-map/` (seat map, seat drawing, legend, labels), `movie/` (poster with fallback tile, poster tile, poster rail with < > buttons, age badge) |
| `src/hooks/` | `useCountdown` (hold timer) |
| `src/types/api.ts` | Types copied from `docs/api/openapi.yaml` (PROPOSED contract) |
| `src/api/` | One client file per API area (`client.ts` + discovery, reservations, tickets, reviews, admin…), operation names from `docs/api/openapi.yaml` |
| `src/lib/` | Formatters (VND, Vietnam time, countdown), age rating meanings, movie ordering, page titles, session management |

Screens: Home (`/`: movies showing today, now showing and coming soon
rails), catalogue (`/movies`: tabs, search, genre filter, all kept in the URL:
`?status=coming-soon&q=…&genre=…`), movie details + showtimes
(`/movies/:movieId`, `?date=YYYY-MM-DD` picks the day), seat selection
(`/showtimes/:showtimeId/seats`) and login / register (`/login`, `?mode=register`;
from a seat page it shows the movie, showtime and picked seats, then returns there). The header has
"Đang chiếu", "Sắp chiếu" and a search field that opens the catalogue.
Booking review (`/checkout?holdId=…&showtimeId=…`: server quote, discount code,
confirm dialog before releasing the hold) and the PENDING booking
(`/bookings/:bookingId`: reference, "Chờ thanh toán", time left to pay; payment
active **Thanh toán giả lập** button opening the Cloudflare Worker QR checkout)
complete the booking flow. The Worker posts signed results through ngrok to the
local backend; the booking page reads authoritative status and tickets from the
backend. Card entry has been removed. See the
[Worker + ngrok runbook](../../docs/test/payment-worker-ngrok.md) for setup and checks.
The phone confirmation page includes **Kịch bản mô phỏng** (7 presets, success
by default). The desktop QR page keeps polling. Use a new booking for each
preset and verify backend status/tickets with the
[payment simulation checklist](../../docs/test/payment-simulation-checklist.md).

## Staff and Admin area (FE-03)

| Path | Who | Notes |
|---|---|---|
| `/staff` → `/staff/check-in` | STAFF, ADMIN | Check-in and manual ticket lookup (UC12, UC19) |
| `/admin` | ADMIN | Overview; also `movies`, `rooms`, `showtimes`, `pricing`, `promotions`, `reports` |

- `src/app/AdminRouter.tsx` holds the route tree; `router.tsx` mounts it. To
  add a route, keep existing paths stable.
- `src/app/RoleGuard.tsx` (`RequireRole`) calls `getSession` before anything is
  rendered and fails closed: placeholder while checking, `/login?redirect=…`
  without a valid session, a retry notice when the server cannot be reached, a
  403 panel for the wrong role. The shell is never shown before this finishes.
  The backend still enforces the role on every call.
- `src/app/AdminLayout.tsx` is the shell: sidebar (items filtered by role) and
  header (user, customer site link, logout). Pages go in `<main>`; use `Panel`
  for their blocks (the content area is `house`, the sidebar and header `wall`).
- Session (`src/lib/session.tsx`): only the bearer token is kept, in
  `sessionStorage` (this tab, never in a URL or `localStorage`). The role is not
  stored; after a reload `getSession` provides it. `useSession()` gives
  `session`, `status` (`checking` | `authenticated` | `unauthenticated` | `error`),
  `signIn`, `signOut`, `verifySession`.

Staff and Admin need the real backend. Full set-up with PostgreSQL, the Rust
backend and this app: [Run the Full Stack](../../README.md#run-the-full-stack).
For a different backend origin, copy the frontend `.env.example` to `.env`
and set `VITE_BACKEND_ORIGIN`. Leave `VITE_API_BASE_URL=/api/v1` to use the proxy.

## Verify booking against the backend

Start PostgreSQL, apply the migrations, and run the Rust backend and Vite
proxy as described in the root README. Register a customer or sign in with
a seeded development account. Choose an
upcoming showtime with priced seats from the catalogue, hold a seat, and
continue to Checkout. Confirm the quote and reload the resulting booking
URL. The page reads the same booking and price snapshot from PostgreSQL
through `getBooking`. A booking with no completed payment reads `PENDING`.

Checkout requests a fresh quote and asks for confirmation if the old quote
expires or changes. After an uncertain booking response it reads the hold
to recover the booking ID. Retrying the same quote in the open checkout
uses the same `Idempotency-Key`.

## Verify loading, empty and error states

Use the sample data installed by the full-stack setup for normal screens.
Use an isolated development database for scenarios that create or change data.

| State | How to reproduce in the browser |
|---|---|
| Loading | Delay the relevant API response with Playwright `page.route`. Check for a static, labelled loading state while the request is pending. |
| Empty | Use a search with no results, a newly registered customer with no activity, or intercept a list request and return its normal response shape with an empty list. |
| Error and retry | Intercept the API request and fulfil it with HTTP 503. Verify the Vietnamese error and retry action. Remove the interception, activate “Thử lại” and verify recovery. |
| Access denied | Visit protected URLs signed out, with the wrong role, and with an independent customer account. Verify the redirect or refusal and that protected data stays hidden. |

Add route interceptions before navigating and remove them after the case.
Use the live backend to verify authorization, booking and payment results.

## Design rules (read before changing the UI)

| Source | What it settles |
|---|---|
| `docs/analysis and design/UI_Design_Brief.md` (v0.9) | Direction "Phòng chiếu", colour and type tokens, screens, seat states, states to cover, responsive rules, motion limits (§8) |
| `DESIGN.md` (repo root) | The design system as built: components, named rules, motion table, do's and don'ts |
| `PRODUCT.md` (repo root) | Users, purpose and principles, read by the Impeccable tools |
| `src/index.css` | The tokens themselves (`@theme`): use `bg-wall`, `text-lamp`, `rounded-control`, `text-step-2`…, never raw hex or px |

Fixed conventions: UI text in Vietnamese, code comments in English. Amber
(`lamp`) only for actions, selection, focus and time. Seat states never by
colour alone. Money is integer VND from the server quote; the page never
computes a price. Motion 150–250 ms on `transform` / `opacity`, with a
reduced-motion branch in the unlayered block at the end of `index.css`.

## Shared UI Kit & API Foundation (for parallel FE work)

To keep all Customer, Staff and Admin screens visually consistent across contributors:

- **Shared UI primitives (`src/components/ui/`):** import `Button`, `LinkButton`, `Panel`, `Field`, `Input`, `Select`, `Textarea`, `StatusBadge`, `Notice`, `ConfirmDialog`, `DataTable`, `CursorPagination`, `LoadingSkeleton`, `EmptyState`, and `ErrorState` from `../components/ui` instead of duplicating raw Tailwind classes.
- **Live UI preview (dev only):** run `npm run dev` and open `http://localhost:5173/dev/ui-kit` to inspect all shared components, tokens (including `--color-moss` for `VALID`/`SUCCESS`/`ACTIVE`), and states in one place. This route is gated by `import.meta.env.DEV` and omitted from production builds.
- **API client & proxy (`src/api/`):** `client.ts` wraps `/api/v1` (proxied in `vite.config.ts` to `http://127.0.0.1:3000` or `VITE_BACKEND_ORIGIN`), attaches the in-memory Bearer token (`SessionProvider`, ADR-01) and `Idempotency-Key`, and normalizes `ApiHttpError`.
- **Staff & Admin shell (`src/app/AdminLayout.tsx`, `src/app/RoleGuard.tsx`):** `/staff/*` (`STAFF`, `ADMIN`) and `/admin/*` (`ADMIN`) share one layout on the same "Phòng chiếu" palette.

## Add a screen

1. **Data.** Add the operation to the matching `src/api/<area>.ts` file with
   the same name and shape as `docs/api/openapi.yaml` (types in
   `src/types/api.ts`), through `apiRequest` (pass `idempotencyKey` for
   mutations that require it). Map errors to Vietnamese copy with
   `getApiErrorMessage` (`src/lib/apiErrorMessages.ts`).
2. **Page.** `src/pages/<Name>Page.tsx`. Call `usePageTitle('<title>')`
   (`src/lib/pageTitle.ts`), passing `null` while the data loads. Cover the
   loading (skeleton in the real layout's shape), empty and error ("Thử lại")
   states from the start.
3. **Route.** Use a stable English path and a lazy import in `src/app/lazyPages.ts`
   for customer pages. Mount them in `src/app/router.tsx`, and keep staff and
   admin routes under the appropriate guard in `src/app/AdminRouter.tsx`.
4. **Verify.** Exercise the normal, loading, empty and error states in a browser.
   For protected pages, check access with the allowed and disallowed roles.

If new Tailwind classes have no effect in `npm run dev`, restart the dev
server (the build is not affected).

## Screenshots and the PA4-b document

- Screenshots live in `docs/analysis and design/ui-prototype-screenshots/`
  (47 PNG, 21/11/2026): main screens as `NN-<screen>-1440.png` (full page)
  and `-375.png` (phone, first screen); states as
  `uc01-*`, `uc02-*`, `uc03-*`, `uc18-*`, `loading-*`, `not-found-page`, all
  at 1440 px.
- For current screenshots, start the full stack and follow the browser checks
  above. Sign in in the same tab before opening a protected screen.
- `UI_Prototype_v1.0.md` is the source; `UI_Prototype_v1.0.pdf` (A4, images
  embedded) is the copy to submit. After editing the Markdown, rebuild the
  PDF (it was rendered with `markdown-it-py` and Playwright for Python) so the
  two stay the same.

## Before a commit

`npm run build` and `npm run lint` must pass, the browser console must stay
clean on the main flow (Home → details → seats → login → hold → review →
booking), and pages must not scroll sideways at 375 px. Phase-end UI checks
use `npx impeccable detect <url or file>` and Playwright CLI.
