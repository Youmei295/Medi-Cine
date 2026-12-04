# Bàn giao công việc — UC20: Thông báo đẩy PWA (Backend)

## Phạm vi và kết quả

- **Use case & hợp đồng:** UC20 — Receive PWA Push Notifications (OPTIONAL), đối chiếu `docs/api/openapi.yaml`, `docs/api/API_GUIDE.md`, `docs/api/STATE_AND_EVENTS.md`, `docs/api/CONTRACT_SCENARIOS.md` và `docs/api/TRACEABILITY.md`.
- **Trạng thái nhánh làm việc:** Triển khai trong `backend/`, `sql/` và `scripts/test_db.sh` (tách biệt hoàn toàn với `src/frontend/`, không đổi nhánh `feat/fe-05-e-ticket`, không commit/push).
- **Thành phần đã hoàn thành:**
  1. **Feature flag & cấu hình (`backend/src/domain/push.rs`, `backend/src/http/v1/push.rs`):**
     - `GET /api/v1/capabilities` tiếp tục phản ánh `system_settings.push_enabled` (`false` mặc định, `true` khi bật).
     - `POST /api/v1/me/push-subscriptions` trả `503 FEATURE_DISABLED` khi `push_enabled = false`, và `503 PUSH_CONFIGURATION_UNAVAILABLE` khi `push_enabled = true` nhưng thiếu cấu hình VAPID/allowlist (`PushConfig::from_env()`).
     - `DELETE /api/v1/me/push-subscriptions/{subscriptionId}` vẫn hoạt động (`204 No Content`) kể cả khi `push_enabled = false`.
  2. **Phạm vi subscription, quyền sở hữu & idempotency (`sql/migrations/023_push_dispatch_and_uniqueness.sql`, `backend/src/http/v1/push.rs`):**
     - Partial unique index `uq_push_subscriptions_active_endpoint ON push_subscriptions (endpoint) WHERE active = TRUE` ngăn 2 tài khoản cùng giữ 1 endpoint active, đồng thời cho phép chuyển giao sau khi chủ cũ hủy đăng ký.
     - Khóa advisory theo thứ tự cố định (`push_user:{user_id}` -> `push_ep:{endpoint}`) tránh deadlock dưới tải đồng thời.
     - Trả `409 PUSH_ENDPOINT_OWNED_BY_OTHER` (endpoint thuộc user khác), `409 DEVICE_SUBSCRIPTION_CONFLICT` (xung đột thiết bị/endpoint cùng user), `200 OK` upsert cùng `(user, device, endpoint)`, `422 LIMIT_EXCEEDED` (vượt `10` subscription active/user), `404 RESOURCE_NOT_FOUND` (che giấu cross-owner `DELETE`), replay `Idempotency-Key` (`200`/`204` + `idempotency-replayed: true`) và `409 IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_IN_PROGRESS`.
     - Chặn SSRF/egress trong `validate_push_endpoint`: chỉ cho phép `https://` cổng `443`, không userinfo, chặn IP literal, chặn `localhost`/`*.localhost`/`*.local`/`*.internal`, đối chiếu allowlist và tắt HTTP redirect trong `HttpPushProvider`.
     - `PushSubscriptionDto` chỉ trả `{ id, deviceId, active, createdAt }` (không lộ `endpoint`, `p256dh`, `auth`, hay internal `BIGINT id`).
  3. **Durable dispatch worker (`backend/src/jobs/push_dispatch.rs`, `backend/src/infrastructure/messaging/push.rs`, `backend/src/main.rs`):**
     - Bảng `push_dispatches` (`QUEUED`, `SUBMITTED`, `RETRYING`, `FAILED`, `STALE_DEACTIVATED`, `SKIPPED` — ràng buộc DB cấm `DELIVERED`/`DISPLAYED`).
     - Stage 1 nhận `EVT-NOTIFICATION-CREATED` (từ `notifications.rs` và `jobs/cancellation.rs`), bỏ qua gửi push khi `push_enabled = false` hoặc reminder hết điều kiện.
     - Stage 2 gửi payload tối giản (`notificationId`, `type`, `title`, `summary`, `relatedType`, `relatedId`, không QR/secret): `2xx` -> `SUBMITTED`, `404`/`410` -> hủy kích hoạt riêng thiết bị lỗi (`WHERE id = $1 AND endpoint = $2`) và đánh dấu `STALE_DEACTIVATED` mà không ảnh hưởng thiết bị khác, timeout/`429`/`5xx` -> retry hữu hạn (`30s..300s`, tối đa `5` lần -> `FAILED`).
  4. **Fallback in-app & cô lập luồng core (`backend/src/http/v1/notifications.rs`, `backend/src/jobs/cancellation.rs`):**
     - Tắt push, endpoint `410`, hoặc lỗi mạng/5xx không làm hỏng/rollback booking, payment, ticket, hay thông báo in-app và không bao giờ tự động cập nhật `notifications.read_at`.
     - `GET /api/v1/me/notifications/{notificationId}` tiếp tục yêu cầu phiên hợp lệ (`401`/`404`) và trả trạng thái mới nhất của booking/ticket/showtime.

## Bằng chứng kiểm tra

| Lệnh hoặc kịch bản | Kết quả | Môi trường, bằng chứng hoặc lý do |
| --- | --- | --- |
| `git diff --check` | **PASS** | Exit 0 tại gốc repo |
| `cargo fmt --check` (trong `backend/`) | **PASS** | Exit 0 |
| `cargo check --tests` (trong `backend/`) | **PASS** | Exit 0, 0 warnings |
| `cargo test --lib domain::push` | **PASS** | 4 passed, 0 failed (SSRF/port/allowlist, input validation, bounded backoff) |
| `cargo test --lib infrastructure::messaging::push` | **PASS** | 1 passed, 0 failed |
| `cargo test --test push_notifications` | **PASS** | 10 passed, 0 failed trên PostgreSQL 16.6 (`medi-cine-postgres` cổng `5433`): phủ `SC-U20-B01`, `SC-U20-A01`, `SC-U20-A02`, `SC-U20-A04`, `SC-U20-A05`, `SC-X-PUSH-OWNERSHIP`, `SC-X-PUSH-STALE`, `SC-X-NOTIFICATION-ISOLATION` |
| `cargo test --test reports_and_notifications` | **PASS** | 2 passed, 0 failed |
| `cargo test --lib http::uc0609_tests` | **PASS** | 11 passed, 0 failed trên PostgreSQL (`5433`) |
| `cargo test --lib http::tests::public_routes_errors_and_probes` | **PASS** | 1 passed, 0 failed trên PostgreSQL (`5433`) |
| Migrations `001..023` + `sql/tests/001..023` + `table_count=39` | **PASS** | Chạy sạch trên DB tạm trong `medi-cine-postgres` (đã dọn DB tạm sau khi kiểm tra) |
| `python docs/api/validate_contract.py` | **NOT RUN** | Thiếu gói Python `openapi_spec_validator` trên máy; `docs/api/openapi.yaml` không thay đổi |

## Việc tiếp theo

- Trước khi kết nối trực tiếp tới Web Push gateway thật trên production (FCM / Mozilla / Apple WNS), nâng cấp `HttpPushProvider::send` (`backend/src/infrastructure/messaging/push.rs`) để ký VAPID JWT (`Authorization: vapid ...`) và mã hóa payload theo RFC 8291 (`aes128gcm` dùng `p256dh` + `auth`).
- Khi nhánh frontend `feat/fe-05-e-ticket` hoàn tất, tách commit phần backend UC20 (`backend/`, `sql/`, `scripts/test_db.sh`, `docs/test/UC20-handoff.md`) sang nhánh feature riêng từ `main` để mở PR sạch.
