# BE-05 · Giữ ghế và báo giá

## Prompt đã điều chỉnh theo repo

Triển khai checkpoint BE-05 Sprint 5 ngày 01–02/12 cho UC02 và UC18. Xem [handoff UC03](UC03-handoff.md) về đặt vé và [handoff UC04](UC04-handoff.md) về thanh toán và MOCK_GATEWAY Sandbox. Đọc [hợp đồng API](../api/README.md), [trạng thái và sự kiện](../api/STATE_AND_EVENTS.md), [kịch bản](../api/CONTRACT_SCENARIOS.md). Dùng router Axum hiện có ở `backend/src/http/v1/`, phiên bearer và đồng hồ từ `AppState`, schema trong `sql/migrations/` và fixture UUID BE-02. Khảo sát, triển khai và kiểm chứng trong cùng một lượt.

- Nối `getSeatMap`, `createHold`, `getHold` và `releaseHold`. Giữ cả nhóm ghế trong một giao dịch PostgreSQL, áp deadline ở lúc xử lý yêu cầu và giấu thông tin chủ lượt giữ khỏi sơ đồ công khai.
- Kiểm thử qua router bằng PostgreSQL cô lập và fixture BE-02. WebSocket/replay, lịch sử booking và benchmark tải nằm ngoài checkpoint.

## Ranh giới và cấu hình

Migration `018` giữ danh sách ghế ban đầu sau release/expiry/sale, backfill từ booking items hoặc allocation đang lưu, và lưu phiên bản từng quy tắc giá cho quote mới. Booking đã commit giữ snapshot gốc. Quotes được tạo trước migration và chưa được xác nhận cần được báo giá lại nếu thiếu danh sách phiên bản. Các thao tác cấp phát, xác nhận và giải phóng ghế dùng cùng khóa hàng showtime.

## Lệnh xác minh

Đặt `DATABASE_URL` tới instance PostgreSQL thử nghiệm với quyền tạo database. SQLx tạo database riêng cho mỗi test và nạp các fixture cần thiết.

```sh
cargo fmt --check --manifest-path backend/Cargo.toml
cargo clippy --locked --all-targets --manifest-path backend/Cargo.toml -- -D warnings
cargo test --locked --manifest-path backend/Cargo.toml
python docs/api/validate_contract.py
git diff --check
```

## Kết quả kiểm tra ngày 02/12/2026

| Kiểm tra | Kết quả | Bằng chứng |
| --- | --- | --- |
| Luồng HTTP BE-05 trên PostgreSQL 16.16 | PASS | 6 test trong `backend/tests/be05.rs` ở checkpoint 02/12. |
| `SC-X-SEAT-RACE`, `SC-X-PARTIAL`, `SC-X-FOREIGN-HOLD` | PASS | Cạnh tranh hai yêu cầu, không giữ dở một phần và khách khác nhận 404 khi đọc hoặc nhả hold. |
| Cargo, Rustfmt và Clippy | PASS | Bộ mặc định 43 test qua, gồm 6 test BE-05. Hai test PostgreSQL vốn bị ignore về readiness/session và vé/soát vé chạy riêng đều qua. Test khám phá danh mục BE-04 vẫn bị ignore theo cấu hình repo. |
| Migration và ràng buộc | PASS | Áp migration mới trên database sạch qua SQLx. Nâng cấp 017 → 018 với seed giữ nguyên bốn booking và backfill bốn dòng ghế. 18 script ràng buộc SQL qua. |
| OpenAPI | PASS | Validator kiểm tra hợp đồng, ví dụ và truy vết 20 use case, 90 luồng thay thế. |

## Kiểm tra bổ sung UC03 ngày 03/12/2026

Chạy bộ Cargo trên PostgreSQL 16.16 với database riêng cho từng test SQLx. Kết quả chung là 71 PASS, hai test ngoài UC03 được đánh dấu ignore sẵn. Rustfmt, Clippy, trình xác minh hợp đồng và `git diff --check` đều PASS.

| Kịch bản | Kết quả | Bằng chứng trong `backend/tests/be05.rs` |
| --- | --- | --- |
| SC-X-QUOTE-EXPIRY | PASS | Đúng thời điểm quote hết hạn, API trả `409 QUOTE_EXPIRED`, không tạo booking. Hold còn ACTIVE và có thể tạo quote mới. |
| SC-X-IDEMPOTENCY | PASS | Cùng key và payload trả lại đúng status 201 và body ban đầu sau khi giá, khuyến mãi và thời gian đã thay đổi. |
| SC-X-KEY-EXPIRY | PASS | Key hết hạn trả booking cũ khi còn PENDING. Sau khi booking hết hạn, API trả `409 HOLD_ALREADY_CONSUMED`. Insert trùng trực tiếp bị `uq_bookings_hold_id` chặn. |
| Cùng key và payload khác | PASS | API trả `409 IDEMPOTENCY_KEY_REUSED` và chỉ có một booking trong DB. |
| Checkpoint với fixture BE-02/BE-05 | PASS | Đọc từ DB và đối chiếu ID booking, tổng 190.000 VND, thời hạn bằng hold, hai ghế vẫn HELD và snapshot đúng với quote có mã khuyến mãi. |
| Khôi phục trước thanh toán | PASS · SIMULATION | Lỗi tại commit trả 503 và rollback. Sau khi mô phỏng mất phản hồi thành công, đọc ID qua `getHold` và trạng thái qua `getBooking` trước khi thực hiện thanh toán thử nghiệm. Hai lần khởi tạo cùng booking cho cùng payment ID. |

## Xác minh UC03 từ trình duyệt ngày 03/12/2026

Chrome headless chạy qua Vite proxy tới Axum và PostgreSQL 16.16 với migration 001–020. Fixture BE-02/BE-05 chạy trên DB thử nghiệm với suất chiếu tương lai và mã `DEMO10` còn hiệu lực.

| Kịch bản | Kết quả | Bằng chứng |
| --- | --- | --- |
| SC-U03-B01–B04, SC-U18-B02 | PASS | Đăng ký và đăng nhập, giữ ghế, đặt 100.000 VND khi không dùng mã và 90.000 VND với `DEMO10`. Tải lại trang giữ nguyên booking ID và trạng thái `PENDING`. |
| SC-X-QUOTE-EXPIRY | PASS | Đặt quote fixture về quá khứ trong khi hold còn hiệu lực. API trả 409, giao diện tải quote mới và chờ khách xác nhận lại. |
| SC-X-IDEMPOTENCY, SC-U03-A05 | PASS | Nhấp đúp phát một yêu cầu tạo booking. Mô phỏng lỗi mạng trước khi gửi rồi mất phản hồi sau commit. Giao diện dùng lại cùng key và đọc booking từ DB. Gửi lại đúng request trả 201 cùng booking ID. DB có hai booking cho hai hold và 0 payment. |
