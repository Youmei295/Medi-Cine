# UC‑02 — Chọn và giữ ghế

## Phạm vi và kết quả

Backend hỗ trợ `getSeatMap`, `createHold`, `getHold`, `releaseHold` và luồng WebSocket `/api/v1/realtime/seats`. PostgreSQL giữ trạng thái cấp ghế, khóa theo suất chiếu và ghi `EVT-SEAT` trong cùng giao dịch với thay đổi tồn kho. `JOB-HOLD-EXPIRY` thu hồi các lượt giữ quá hạn. Các request vẫn kiểm tra hạn bằng giờ máy chủ, kể cả khi worker chưa chạy.

`getSeatMap` trả `layoutVersion`, `version` và `streamEpoch`. Client gửi `version` dưới tên `afterVersion`. Chủ sở hữu gọi `releaseHold` trên lượt giữ hết hạn chưa có booking nhận `409 HOLD_EXPIRED`. Khách khác nhận `404 RESOURCE_NOT_FOUND` khi đọc hoặc nhả lượt giữ của người khác. [Hướng dẫn API](../api/API_GUIDE.md) · [Giao thức WebSocket](../api/STATE_AND_EVENTS.md#wss-seat-state-protocol-proposed-outside-openapi)

WebSocket kiểm tra tính liên tục của toàn bộ khoảng replay trước khi gửi. Mỗi suất chiếu giữ cửa sổ replay tối đa 256 phiên bản trong 10 phút. Client nhận `resync_required` cần tải lại sơ đồ qua `getSeatMap`. Môi trường triển khai dùng reverse proxy kết thúc TLS và giữ header Host công khai cho kiểm tra Origin.

## Nghiệm thu UC‑02

Chạy ngày 03/12/2026 trên Windows với PostgreSQL 17.12 cục bộ. SQLx khởi tạo database riêng cho từng test. Các ca gọi HTTP và WebSocket qua TCP loopback.

| Kịch bản | Kết quả | Bằng chứng |
| --- | --- | --- |
| `SC-X-SEAT-RACE` | PASS | 60 HTTP request qua hai listener với hai pool PostgreSQL. PostgreSQL ghi nhận 57 request cùng chờ khóa trong lần chạy cuối. Kết quả gồm một `201`, 59 `409 SEAT_CONFLICT` và đúng một allocation trong PostgreSQL. Sơ đồ công khai chỉ chứa hình học, giá và trạng thái ghế. |
| `SC-X-PARTIAL` | PASS | Yêu cầu hai ghế trả `409 SEAT_CONFLICT` với đúng ID ghế đã giữ. Ghế còn lại vẫn AVAILABLE. Số hold, số allocation và version giữ nguyên. |
| `SC-X-FOREIGN-HOLD` | PASS | GET và DELETE của khách khác cùng trả `404 RESOURCE_NOT_FOUND`. Chủ sở hữu vẫn đọc được lượt giữ và nhả ghế thành công. |
| Hết hạn trước khi worker chạy | PASS | Hold có TTL một giây. Sau hạn, GET trả EXPIRED và DELETE trả `409 HOLD_EXPIRED`. Bản ghi cũ vẫn ACTIVE trước lần giữ kế tiếp, xác nhận worker và DELETE chưa thu hồi. Khách thứ hai giữ lại được ghế ngay và DELETE lần nữa từ chủ cũ không ảnh hưởng allocation mới. |
| `SC-X-WSS-GAP` | PASS | Reconnect nhận version 43 qua replay và version 44 qua live stream. Xóa sự kiện 43 rồi reconnect trả `VERSION_GAP` mà không phát version 44. Sau khi tải lại sơ đồ, client tiếp tục nhận sự kiện mới. Test cũng kiểm tra epoch khác, cursor quá hạn và sự kiện AVAILABLE khi worker dọn hold. |

[Bộ test UC‑02](../../backend/tests/uc02.rs)

## Kiểm tra tích hợp

| Kiểm tra | Kết quả | Bằng chứng |
| --- | --- | --- |
| Migration trên dữ liệu mẫu v019 | PASS | Migration 020 giữ nguyên hold ACTIVE và sự kiện version 43, phục hồi đúng một lựa chọn ghế bị thiếu. [Migration](../../sql/migrations/020_seat_stream_replay.sql) |
| Worker và probe của backend thực thi | PASS | `/health` 200 ở cả hai cấu hình. `/ready` 200 khi PostgreSQL truy cập được và 503 khi cổng DB không truy cập được. Worker chuyển hold sang EXPIRED, ghế sang AVAILABLE và ghi `EVT-SEAT` version 44. |
| Bộ test backend | PASS | 67 pass, 0 fail, 0 ignored trong lần chạy tuần tự cuối, gồm hai ca dùng seed riêng. Ca tranh chấp UC‑09 từng timeout khi chạy song song. Ca TTL từng gặp sai khác dưới một microsecond và đã được sửa assertion theo độ chính xác của PostgreSQL. |
| Hợp đồng OpenAPI | PASS | 66 operation, 504 ví dụ, 20 use case và 90 luồng thay thế hợp lệ. |
| Build, định dạng và diff | PASS | `cargo build --locked`, `cargo fmt -- --check` và `git diff --check`. Cargo còn cảnh báo dependency `tower-http` chưa được dùng. |

## Tái lập

Trỏ `DATABASE_URL` tới PostgreSQL kiểm thử có quyền tạo database. Chạy các lệnh từ thư mục gốc.

```sh
cargo test --locked --manifest-path backend/Cargo.toml --test uc02 -- --nocapture
cargo test --locked --manifest-path backend/Cargo.toml --no-fail-fast -- --test-threads=1 --nocapture
python docs/api/validate_contract.py
```

Để chạy cả hai ca có thuộc tính `ignored`, dùng một database tạm áp dụng migration 001–019, seed 001–002 rồi migration 020. Đặt `TEST_DATABASE_URL` trỏ đến database đó và thêm `--include-ignored` vào phần đối số test của lệnh regression.
