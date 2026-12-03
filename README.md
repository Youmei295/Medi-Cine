# MEDI-CINE

Medi-Cine is a student project for cinema ticket booking and operations. The target workflows cover browsing movies and showtimes, reserving seats, paying through VNPAY Sandbox, retrieving e-tickets, and checking guests in at the cinema.

Hệ thống quản lý rạp chiếu phim và đặt vé trực tuyến (Group 04). Schema database v6 + API alignment (`001`–`018`): 38 bảng, PostgreSQL 16.

Tài liệu ERD: [`docs/database/`](docs/database/). Ghi chú cho backend: [`docs/database/db-notes.md`](docs/database/db-notes.md).

## Backend Status

The [Rust backend](backend/Cargo.toml) uses Axum, Tokio, and a SQLx connection pool for PostgreSQL. The server implements UC06–UC09 and UC14, public movie/showtime discovery, ticket retrieval and staff admission. The operational and identity endpoints are listed below.

| Endpoint | Behavior |
| --- | --- |
| `GET /health` | Returns `200` when the HTTP process is running. |
| `GET /ready` | Returns `200` when PostgreSQL answers `SELECT 1` within two seconds, or `503` otherwise. |
| `GET /api/v1/capabilities` | Public booking settings and feature flags. |
| `POST /api/v1/auth/registrations` | Creates a CUSTOMER account; login remains separate. |
| `GET/PATCH /api/v1/me/profile` | Reads or edits the current Customer display name. |
| `PUT /api/v1/me/credentials` | Verifies the old password, changes it and revokes every session. |
| `POST /api/v1/auth/sessions` | Email and password login, returning an opaque bearer token. |
| `GET /api/v1/auth/session` | Authenticated user and absolute expiry. |
| `DELETE /api/v1/auth/session` | Revokes the current session and returns 204. |

Apply migrations with `make migrate` before login. Provision accounts with Argon2id PHC password hashes and assign privileged grants in `user_permissions`. Legacy seed accounts have placeholder hashes. The independent dev/test seed `sql/seed/003_uc0609.sql` provides usable accounts with stable UUIDs; see the [UC06–UC09 handoff](docs/test/UC06-UC09-handoff.md) for credentials, migrations and verification. Generate a provisioning hash by piping a password to `cargo run --locked --manifest-path backend/Cargo.toml --example dev_account_hash`; privileged account provisioning remains deployment-only. Sessions default to eight hours, configurable with `SESSION_TTL_SECONDS`. Login accepts 20 attempts per minute per direct peer per process, with four concurrent password checks. Deploy behind TLS.

For router tests, point `DATABASE_URL` at a disposable PostgreSQL instance with database creation privileges and run `cargo test --locked --manifest-path backend/Cargo.toml`. SQLx creates and migrates a separate database per test.

The `/admin/movies`, `/admin/rooms` and `/admin/showtimes` collections implement versioned management with durable idempotency and audit. Room layouts retain surviving seat IDs and immutable historical snapshots. Showtime cancellation requires the separate `SHOWTIME_CANCEL` grant and a current impact token. The process runs a PostgreSQL cancellation worker; failed transactions retry without losing the durable job.

Public `GET /movies`, `/movies/{id}`, `/showtimes` and `/showtimes/{id}` use the `/api/v1` base and contract page shapes. BE-04 discovery acceptance now runs by default. [UC06–UC09 evidence](docs/test/UC06-UC09-handoff.md) records the shared-build results. Provider IPN/QueryDr, gateway refunds, WSS delivery and the remaining booking/payment HTTP endpoints remain separate integration work.

UC01 has a shared HTTP acceptance matrix for isolated SQLx tests and the integrated executable. These Cargo tests also require Python with PyYAML and jsonschema (`PYTHON` may select the interpreter). See [UC01 verification](docs/test/UC01-handoff.md) and run `python scripts/check_uc01_build.py` against the dedicated test PostgreSQL container.

UC14 provides public review lists plus Customer-only eligibility and submission at `/api/v1/movies/{movieId}/reviews` and `/api/v1/movies/{movieId}/review-eligibility`. Submission requires a SUCCESS booking, its SUCCESS/VERIFIED payment and a USED ticket for the same movie and owner. Reviews are unique per Customer/movie; public movie averages and counts are derived from stored reviews. See [UC14 evidence](docs/test/UC14-handoff.md).

Set `DATABASE_URL` to a PostgreSQL connection URL. `BIND_ADDR` is optional and defaults to `127.0.0.1:3000`.

## Database (PostgreSQL 16)

### Yêu cầu

- Docker + Docker Compose
- `make` (MSYS2/Git Bash trên Windows)
- File `.env` (sao chép từ `.env.example`)

### Dựng từ đầu

```bash
cp .env.example .env
make up
make migrate
make seed
make test
```

Làm mới dữ liệu mẫu mà không xóa volume (`TRUNCATE ... RESTART IDENTITY` bảng nghiệp vụ, giữ `schema_migrations` và `system_settings`):

```bash
make reseed
```

Reset môi trường **dev** (xóa volume named `medi_cine_pgdata`):

```bash
make reset CONFIRM=yes
```

### Lệnh Makefile

| Lệnh | Việc |
|---|---|
| `make up` | Chạy Postgres 16, đợi healthcheck |
| `make down` | Dừng container (giữ volume) |
| `make migrate` | Chạy `sql/migrations/` theo thứ tự (idempotent) |
| `make seed` | Nạp và làm mới `sql/seed/` (suất chiếu tương lai, fixture `PENDING` TTL 24 giờ) |
| `make reseed` | Xóa sạch bảng nghiệp vụ rồi nạp lại `sql/seed/` (`scripts/seed.sh --reset`) |
| `make test` | Chạy `sql/tests/` + kiểm tra đủ 34 bảng |
| `make test-upgrade` | Kiểm thử nâng cấp dữ liệu v6 (`001`–`009` → `010`–`016`) và làm mới seed trên DB tạm |
| `make psql` | Mở `psql` trong container |
| `make reset CONFIRM=yes` | `down -v` → up → migrate → seed |

### Kết nối

| Từ đâu | Host | Port | DB / user |
|---|---|---|---|
| Máy host | `localhost` | `POSTGRES_PORT` (5432) | xem `.env` |
| Container khác (cùng network) | `postgres` | `5432` | xem `.env` |

Ví dụ URL host: `postgresql://medi_cine:medi_cine_dev_password@localhost:5432/medi_cine`

## Chạy toàn bộ hệ thống (Postgres + Rust BE + Vite FE)

Ba thành phần chạy cùng lúc trên máy dev, mỗi thành phần một terminal. Trình duyệt chỉ nói chuyện với Vite (`:5173`); Vite chuyển `/api`, `/health`, `/ready` sang backend, nên backend không cần CORS.

```text
Trình duyệt ──► Vite FE :5173 ──proxy /api──► Rust BE :3000 ──SQL──► Postgres :5432
```

### Yêu cầu

- Docker + Docker Compose, `make`
- Rust toolchain (stable, edition 2024) cho `cargo`
- Node.js 22+ cho `npm`

### Lần đầu

```bash
cp .env.example .env                          # DB: user, mật khẩu, cổng
cp src/frontend/.env.example src/frontend/.env # FE: địa chỉ backend cho proxy
(cd src/frontend && npm install)
```

### Mỗi lần chạy

**Terminal 1: Postgres, migration, dữ liệu mẫu**

```bash
make up              # Postgres 16, đợi healthcheck
make migrate         # 001–018, chạy lại được
make seed            # catalog, suất chiếu tương lai, 3 tài khoản mẫu
make seed-dev-auth   # CHỈ DEV: đặt mật khẩu thật cho 3 tài khoản mẫu
```

`make seed` chỉ tạo tài khoản với hash giả nên **chưa đăng nhập được**. `make seed-dev-auth` ([`sql/dev/001_dev_accounts.sql`](sql/dev/001_dev_accounts.sql)) gán hash Argon2id cho mật khẩu `MediCine#Dev2026` và cấp quyền `SHOWTIME_CANCEL`, `REFUND_APPROVE` cho admin. Chạy lại `make reseed` hoặc `make reset` thì chạy lại `make seed-dev-auth`. Không dùng lệnh này trên DB dùng chung hay production: mật khẩu là công khai.

| Tài khoản | Vai trò | Vào được |
|---|---|---|
| `customer@example.com` | CUSTOMER | trang khách hàng |
| `staff@example.com` | STAFF | `/staff/*` |
| `admin@example.com` | ADMIN | `/admin/*` và `/staff/*` |

**Terminal 2: Rust backend**

```bash
export DATABASE_URL=postgresql://medi_cine:medi_cine_dev_password@localhost:5432/medi_cine
cargo run --manifest-path backend/Cargo.toml     # nghe 127.0.0.1:3000 (đổi bằng BIND_ADDR)
```

Backend không tự đọc `.env`; `DATABASE_URL` phải có trong môi trường của terminal này (giá trị mẫu khớp `.env.example`).

**Terminal 3: Vite frontend**

```bash
cd src/frontend
npm run dev          # http://localhost:5173
```

### Kiểm tra nhanh

```bash
curl -i http://127.0.0.1:3000/health                 # 200
curl -i http://127.0.0.1:3000/ready                  # 200 khi Postgres trả lời, 503 khi không
curl -i http://localhost:5173/health                 # 200, qua proxy của Vite
```

Rồi mở http://localhost:5173/login và đăng nhập từng tài khoản ở bảng trên: staff vào `/staff/check-in`, admin vào `/admin`. Nếu một tab bị `CUSTOMER` hay `STAFF` mở `/admin`, màn hình "Không có quyền truy cập" hiện ra; chưa đăng nhập thì chuyển về `/login`.

### Cấu hình frontend (`src/frontend/.env`)

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `VITE_BACKEND_ORIGIN` | `http://127.0.0.1:3000` | Backend mà proxy của Vite chuyển tới (khớp `BIND_ADDR`) |
| `VITE_API_BASE_URL` | `/api/v1` | Đường dẫn gốc FE gọi API; dev giữ nguyên, bản build production đặt URL API công khai |
| `VITE_USE_MOCK_AUTH` | `false` | `true`: đăng nhập bằng tài khoản mock (`src/mocks/data/users.json`), chỉ cho màn hình khách; `/staff` và `/admin` cần phiên thật |

`.env` không được commit (đã có trong `.gitignore`); chỉ `.env.example`. Mọi biến `VITE_*` đều đọc được trong trình duyệt, không đặt bí mật vào đó. Đổi `.env` thì khởi động lại `npm run dev`.

### Phiên đăng nhập

Chỉ chuỗi `accessToken` được giữ trong `sessionStorage` của tab (mất khi đóng tab, không bao giờ vào URL hay `localStorage`); vai trò không được lưu. Sau khi tải lại trang, FE gọi `GET /api/v1/auth/session` và chỉ mở `/staff` hoặc `/admin` khi server xác nhận vai trò. Server không phản hồi thì khu vực nội bộ vẫn đóng (hiện nút "Thử lại"). Đăng xuất gọi `DELETE /api/v1/auth/session` và xoá token ở client dù lời gọi thành công hay không.

### Sự cố thường gặp

| Triệu chứng | Nguyên nhân và cách xử lý |
|---|---|
| Đăng nhập báo email hoặc mật khẩu sai với tài khoản mẫu | Chưa chạy `make seed-dev-auth` (hoặc vừa `reseed`) |
| Đăng nhập báo máy chủ không phản hồi | Backend chưa chạy, hoặc `VITE_BACKEND_ORIGIN` lệch `BIND_ADDR`; kiểm tra `curl http://127.0.0.1:3000/health` |
| `/ready` trả 503 | Postgres chưa chạy hoặc `DATABASE_URL` sai |
| Cổng 5432 hoặc 3000 đã bị chiếm | Đổi `POSTGRES_PORT` trong `.env` (và `DATABASE_URL`), hoặc `BIND_ADDR` (và `VITE_BACKEND_ORIGIN`) |

## Repository Layout

- `backend/` contains the Rust crate and Cargo lockfile. [main.rs](backend/src/main.rs) starts the server, [config.rs](backend/src/bootstrap/config.rs) loads settings, [pool.rs](backend/src/infrastructure/database/pool.rs) initializes the SQLx pool, and [http/](backend/src/http) defines the router and handlers.
- `src/frontend/` contains the Vite + React web app: customer screens and the Staff/Admin shell ([README](src/frontend/README.md)).
- `docs/api/` contains the [target API guide](docs/api/README.md), the [OpenAPI 3.1 contract](docs/api/openapi.yaml), and the use-case mappings and acceptance scenarios. The contract validator checks the specification and related documents.
- `pa/` contains course deliverables, including the cinema requirements and architecture.

## Team Members

| No. | Full name | Student ID | Role |
| --- | --- | --- | --- |
| 1 | Vân Hoàng Nhật |  |  |
| 2 | Trần Tấn Phát |  |  |
| 3 | Lê Hoàng Nam |  |  |
| 4 | Nguyễn Hoàng Nam |  |  |
| 5 | Huỳnh Vĩnh An |  |  |

## Team Working Rules

- Hold regular team meetings; every meeting has minutes recording discussions, decisions and task assignments.
- Every task has a responsible person and a clear deadline.
- Members report difficulties early so the whole team can help.

## License

This project is for educational purposes.
