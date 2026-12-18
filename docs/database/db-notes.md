# MEDI-CINE — Ghi chú database (Schema v6 + API Alignment 010–016)

Từ migration `010`–`015`, database lấy **`docs/api/openapi.yaml`** (cùng `DECISIONS.md`, `API_GUIDE.md`, `STATE_AND_EVENTS.md`) làm nguồn chuẩn. Các migration cũ `001`–`009` được giữ nguyên để đảm bảo nâng cấp không phá vỡ lịch sử.

Tổng số bảng hiện tại: **34 bảng** (không tính `schema_migrations`).

## A. Các thay đổi chính từ migration 010–016

| Migration | Nội dung |
|---|---|
| `010_api_accounts_platform.sql` | Thêm `users.public_id` (UUID opaque); đổi `refresh_tokens` → `sessions` (bỏ `replaced_by` theo ADR-01); thêm `idempotency_keys` (ADR-06), `system_settings` (ADR-11/Q-06), `outbox_events` |
| `011_api_catalog_rooms.sql` | `movies`: `public_id`, `version`, `supported_formats`, `title_review_required`, URL 2048, bỏ `ENDED`; `seat_types`: chuẩn hóa `REGULAR`/`VIP`/`SWEETBOX`; `seats`: tọa độ `(row_index, col_index)` + `label` + `retired_at`; `rooms`: `public_id`, `version`, `row_count`, `column_count`, `layout_version`, bỏ `MAINTENANCE` |
| `012_api_showtimes_pricing.sql` | `showtimes`: `pricing_category` (`WEEKDAY`/`WEEKEND`/`EARLY`), `cleaning_minutes`/`occupied_until` (exclusion constraint tính cả thời gian dọn phòng), `layout_version`, `capacity_snapshot`, `inventory_version`, `stream_epoch`, `cancellation_status`, gỡ CHECK cũ trước khi đổi `FINISHED` → `COMPLETED`; `price_rules`: `UNIQUE(seat_type_id, category)`, `price BIGINT`, `version`; `promotions`: `name`, `max_discount`, `active`, `PERCENTAGE` (basis points `1..10000`) / `FIXED_AMOUNT`, bảng điều kiện `promotion_movies`, `promotion_showtimes`, `promotion_seat_types` |
| `013_api_holds_quotes_bookings.sql` | Thêm `seat_holds` và `quotes`; gỡ CHECK cũ trước khi đổi `PAID` → `SUCCESS` / `CANCELLED` → `EXPIRED`; backfill 1-1 `seat_holds`, `quotes`, `quote_snapshot` cho booking cũ trước khi đặt `NOT NULL`; chuyển `showtime_seats.held_booking_id` → `held_hold_id` cho ghế `HELD` trước khi xóa cột cũ (giải phóng ghế `HELD` mồ côi/quá hạn); `booking_items`: `unit_price`, `discount_amount`, `price` (payable); `payments`: backfill `expires_at` và gộp trùng trước khi bật `UNIQUE(booking_id)`, tách `refund_status`/`refunded_amount`, thêm trường xác minh/đối soát MOCK_GATEWAY; thêm `payment_events` (IPN inbox + SHA-256 fingerprint dedup); `refunds`: hỗ trợ `AWAITING_APPROVAL`, `processed_by` nullable, thêm `requested_by`/`approved_by` |
| `014_api_tickets_notifications_push.sql` | Thêm `room_layout_versions` (snapshot bất biến theo `layout_version`, ADR-13); `tickets`: `qr_code` 2048, gỡ CHECK cũ trước khi đổi `VALID` → `UNUSED`; `ticket_scans`: `showtime_id`, `attempt_id`, `reason`, `is_admission` + partial unique 1 admission/ticket và 1 attempt/actor; thêm `notifications` (UC16), gỡ CHECK cũ trước khi đồng bộ `email_logs.type` (`BOOKING_CONFIRMATION` → `BOOKING_CONFIRMED`), thêm `push_subscriptions` (UC20) |
| `015_api_indexes.sql` | Indexes cho các bảng và cột truy vấn mới; bỏ `ix_payments_booking_id` (đã phủ bởi `uq_payments_booking_id`) |
| `016_user_permissions.sql` | BE-01 thêm các quyền độc lập SHOWTIME_CANCEL và REFUND_APPROVE cho tài khoản |
| `027_movie_credits_and_open_duration.sql` | `movies`: thêm `directors`, `cast_members` (mảng tên, theo thứ tự); `duration_min` được `NULL` khi chưa công bố, trừ phim `NOW_SHOWING` (`ck_movies_showing_has_duration`); `uq_movies_identity` coi `NULL` là 0 |

## B. Việc backend phải xử lý (không làm bằng trigger DB)

| Việc | Gợi ý triển khai |
|---|---|
| Giữ ghế an toàn khi đồng thời | Tạo `seat_holds` rồi `UPDATE showtime_seats ... WHERE status = 'AVAILABLE' OR (status = 'HELD' AND held_until < now())`; khóa theo `seat_id` tăng dần trong transaction để tránh deadlock |
| Báo giá & làm tròn VND (Q-04/ADR-07) | Tính giảm % bằng basis points `floor((subtotal * bps + 5000) / 10000)`, chặn trần `max_discount` và `subtotal`, phân bổ largest remainder (phá hòa theo `seat_id` tăng dần), chặn tổng = 0 hoặc dưới mức tối thiểu MOCK_GATEWAY |
| Chỉ phát hành vé khi booking `SUCCESS` | Đánh dấu `ticket_issuance_status = 'PENDING'` + ghi `outbox_events` trong cùng transaction xác nhận thanh toán; worker tạo `tickets` (1 vé / `booking_item_id`) rồi cập nhật `READY` |
| Callback MOCK_GATEWAY IPN trùng / mâu thuẫn (Q-01) | Kiểm tra chữ ký, `accountId`, `providerRef`, `amount` (integer VND); chèn `payment_events` với SHA-256 fingerprint (trùng → trả `RspCode=02`; khác payload → lưu đối soát + xếp hàng `gateway status query`) |
| Check-in một lần (Q-02) | Chỉ cho phép trong `[start_time - 30m, start_time + 15m)` theo giờ server, suất không bị hủy; cập nhật `tickets` `UNUSED` → `USED` + chèn `ticket_scans(is_admission=TRUE)` trong cùng transaction |
| Hết hạn hold / booking | Job định kỳ: hết `expires_at` → `seat_holds.status = 'EXPIRED'`, ghế về `AVAILABLE`, `booking_items` → `RELEASED`, `bookings` → `EXPIRED` |
| Giới hạn mã KM | Khóa dòng `promotions` (`SELECT ... FOR UPDATE`); đếm `bookings` có `promotion_id` và `status IN ('PENDING', 'SUCCESS')` so với `usage_limit` / `per_user_limit` |
| Tổng hoàn ≤ `payments.amount` | Kiểm tra trong transaction trước khi duyệt/ghi `refunds`; tách quyền duyệt hoàn tiền (`REFUND_APPROVE`, Q-05) |
| Optimistic locking | Kiểm tra và tăng `version` trên `movies`, `rooms`, `showtimes`, `price_rules`, `promotions` theo `expectedVersion` |
| Phân quyền & opaque ID | API nhận/trả `public_id` (UUID/opaque), không lộ `BIGINT id`; kiểm tra role + `users.status = 'ACTIVE'` từ `sessions` |
| Concurrency 50 lượt đặt | Test thuộc tầng ứng dụng / load test (NFR), không thuộc `sql/tests/` |

## C. Quy ước & Assumptions đã chọn

| Điểm | Giá trị | Lý do |
|---|---|---|
| Tiền tệ | `BIGINT` (số nguyên VND, tối đa `9e12`) | ADR-02 / Q-04 |
| Tỷ lệ giảm giá `%` | `promotions.discount_value` lưu **basis points** (`1..10000`, ví dụ 10% = `1000`) | ADR-07 |
| ID công khai | Mỗi resource có `public_id UUID UNIQUE` làm ID opaque; khóa nội bộ giữ `BIGINT` để join nhanh | OpenAPI `Id` |
| Khoảng chiếm phòng | `[start_time, occupied_until)` với `occupied_until = end_time + cleaning_minutes` (mặc định 15 phút) | ADR-11 / Q-06 |
| Exclusion bỏ qua suất `CANCELLED` | Có | Cho phép xếp suất mới sau khi hủy suất |
| `promotions.usage_limit` / `per_user_limit` NULL | Không giới hạn | Giữ nguyên từ v6 |
| `refunds.processed_by` | Nullable khi `status = 'AWAITING_APPROVAL'`, bắt buộc khi `PENDING`/`SUCCESS`/`FAILED` | Q-03 / Q-05 |
| `DEFAULT now()` cho cột thời gian tạo | Áp dụng cho các bảng mới và cũ; `expires_at` **không** có default | Backend tính từ `system_settings` |
| Seed phát triển (`sql/seed/`) | `make seed` nạp danh mục phim và lịch chiếu demo. `make reseed` xóa dữ liệu nghiệp vụ rồi nạp lại, giữ `schema_migrations` và `system_settings`. | Các bộ phim và giao dịch giả lập dành cho kiểm thử nằm trong `sql/fixtures/`. |

## D. Kết nối

- Từ máy host: `localhost:${POSTGRES_PORT}` (mặc định 5432)
- Từ container khác trên cùng compose network: host = tên service `postgres`
- Kiểm thử nâng cấp dữ liệu v6 (`001`–`009` → `010`–`016`) và làm mới seed: `make test-upgrade` (`bash scripts/test_upgrade_v6.sh`)
