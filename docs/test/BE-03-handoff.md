# BE-03 — Sửa migration nâng cấp 012–014 và tái tạo dữ liệu mẫu

## Phạm vi và kết quả

- **Nền nhánh:** `fix/be-03-migrations-and-seeds` tách từ `origin/main` (`0e0ad18`, đã gộp PR #8 và PR #9).
- **Mục tiêu:** Sửa 4 lỗi review trên BE-03 để nâng cấp an toàn từ DB schema v6 đã có dữ liệu (`001`–`009` → `010`–`016`) và đảm bảo dữ liệu mẫu (`sql/seed/`) luôn ổn định theo thời gian và tái tạo được.
- **Thay đổi đã thực hiện:**
  - `sql/migrations/012_api_showtimes_pricing.sql`: Gỡ `ck_showtimes_status` (và `ex_showtimes_no_overlap`) trước khi chuyển `showtimes.status` từ `FINISHED` sang `COMPLETED`.
  - `sql/migrations/013_api_holds_quotes_bookings.sql`:
    - Gỡ `ck_bookings_*` trước khi chuyển `bookings.status` (`PAID` → `SUCCESS`, `CANCELLED` → `EXPIRED`).
    - Thêm `bookings.hold_id`, `bookings.quote_id`, `bookings.quote_snapshot` ở dạng nullable, backfill 1-1 `seat_holds`, `quotes`, `quote_snapshot` cho booking cũ (và gán `ticket_issuance_status = 'READY'` nếu đã có vé), sau đó mới đặt `NOT NULL` và thêm ràng buộc.
    - Chuyển `showtime_seats.held_booking_id` → `held_hold_id` cho các ghế `HELD` thuộc booking `PENDING` (chuẩn hóa ghế `HELD` gắn với booking `SUCCESS` sang `SOLD` và giải phóng ghế `HELD` mồ côi/kết thúc sang `AVAILABLE`) **trước** khi xóa cột `held_booking_id` và bật `ck_showtime_seats_held_fields`.
    - Thêm `payments.expires_at` ở dạng nullable, backfill từ `bookings.expires_at` (fallback `paid_at` / `now()`), gộp các bản ghi payment trùng theo `booking_id` (chuyển FK `refunds.payment_id` về bản ghi có thẩm quyền và backfill `refunded_amount`), sau đó mới đặt `NOT NULL` và bật `uq_payments_booking_id`.
  - `sql/migrations/014_api_tickets_notifications_push.sql`: Gỡ `ck_tickets_status` trước khi đổi `VALID` → `UNUSED`; gỡ `ck_email_logs_type` trước khi đổi `BOOKING_CONFIRMATION` → `BOOKING_CONFIRMED`.
  - `sql/seed/001_seed.sql` và `sql/seed/002_seed_payments.sql`:
    - Neo 2 suất chiếu mẫu ở `UTC 00:00 + 2 ngày` (`10:00–12:00` và `13:00–14:45`, +15 phút dọn phòng) và khuyến mãi trong `[now() - 30 days, now() + 365 days]`.
    - Tăng TTL của fixture `PENDING` (`id = 1`) lên 24 giờ (`now() + interval '24 hours'`).
    - Dùng `ON CONFLICT (id) DO UPDATE` và cập nhật lại trạng thái ghế `A1`–`A4` trên suất 1 để chạy lại `scripts/seed.sh` làm mới toàn bộ mốc thời gian và trạng thái fixture.
  - `scripts/seed.sh`, `scripts/test_db.sh`, `scripts/test_upgrade_v6.sh`, `Makefile`, `docs/database/db-notes.md`, `README.md`:
    - Thêm `scripts/seed.sh --reset` (`make reseed`) để `TRUNCATE ... RESTART IDENTITY CASCADE` toàn bộ bảng nghiệp vụ trong khi bảo toàn `schema_migrations` và `system_settings`.
    - Thêm `scripts/test_upgrade_v6.sh` (`make test-upgrade`) để tự động kiểm thử nâng cấp v6 có dữ liệu và kiểm thử làm mới / reset seed trên DB tạm.
- **Giữ nguyên ngoài phạm vi:** `backend/src/http/fixtures/be01.sql` và `backend/src/http/fixtures/be04.sql` sử dụng đồng hồ cố định (`T0 = 2026-11-20T10:00:00Z`) trong bài test Rust `#[sqlx::test]` nên không chỉnh sửa. Schema cuối cùng sau `016` vẫn giữ nguyên 34 bảng, tên cột và tên ràng buộc.

## Bằng chứng kiểm tra

Môi trường kiểm tra: PostgreSQL 16 (`postgres:16-alpine`) chạy trong container tạm `medi-cine-be03-verify` (loopback `127.0.0.1:55433`, đã gỡ sau khi kiểm tra).

| Lệnh hoặc kịch bản | Kết quả | Môi trường, bằng chứng hoặc lý do |
| --- | --- | --- |
| `bash scripts/test_upgrade_v6.sh` | PASS | Nâng cấp DB tạm chứa dữ liệu v6 (`FINISHED`/`CANCELLED` showtime, `PAID`/`PENDING`/`CANCELLED`/`FAILED` booking, ghế `HELD` còn hiệu lực và quá hạn, 2 payment trùng + `REFUNDED`, vé `VALID`, email `BOOKING_CONFIRMATION`) qua `010`–`016`; xác nhận làm mới seed và `seed.sh --reset` giữ nguyên `system_settings` |
| `bash scripts/seed.sh` (×2) và `bash scripts/seed.sh --reset` | PASS | Áp dụng sạch trên DB mới sau `001`–`016`, chạy lặp lại không lỗi |
| `bash scripts/test_db.sh` | PASS | 19/19 đạt (`table_count=34` + 18 tệp kiểm thử ràng buộc `001`–`018`) |
| `cargo fmt --manifest-path backend/Cargo.toml --check` | PASS | Định dạng Rust sạch |
| `cargo clippy --manifest-path backend/Cargo.toml --all-targets -- -D warnings` | PASS | Không có cảnh báo |
| `DATABASE_URL=... cargo test --locked --manifest-path backend/Cargo.toml` | PASS | 17 passed, 0 failed (2 test đánh dấu `#[ignore]`: `be04_discovery_http` chờ API danh mục và `db_ready_and_session_verifier_work_against_postgres`) |
| `DATABASE_URL=... cargo test --locked --manifest-path backend/Cargo.toml --test api_v1_foundation db_ready_and_session_verifier_work_against_postgres -- --ignored` | PASS | 1 passed, 0 failed trên DB đã chạy `001`–`016` và seed mới |
| `git diff --check` | PASS | Không có lỗi khoảng trắng hay xung đột |
| `python3 docs/api/validate_contract.py` | NOT RUN | Thiếu gói Python `jsonschema` trên máy chạy; nhánh này không sửa `docs/api/` |

## Việc tiếp theo

- Đẩy nhánh `fix/be-03-migrations-and-seeds` và mở PR gộp vào `main`.
- Lưu ý vận hành: các môi trường dev đã chạy `012`–`014` cũ trên DB rỗng không cần chạy lại migration (schema đích không đổi); chỉ cần chạy `make seed` hoặc `make reseed` để làm mới dữ liệu mẫu.
