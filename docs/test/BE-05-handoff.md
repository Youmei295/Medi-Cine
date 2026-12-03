# BE-05 · Giữ ghế và báo giá

## Prompt đã điều chỉnh theo repo

Triển khai checkpoint BE-05 Sprint 5 ngày 01–02/12 cho UC02 và UC18. Xem phần thanh toán tại [handoff UC04](UC04-handoff.md). Đọc [hợp đồng API](../api/README.md), [trạng thái và sự kiện](../api/STATE_AND_EVENTS.md), [kịch bản](../api/CONTRACT_SCENARIOS.md). Dùng router Axum hiện có ở `backend/src/http/v1/`, phiên bearer và đồng hồ từ `AppState`, schema trong `sql/migrations/` và fixture UUID BE-02. Khảo sát, triển khai và kiểm chứng trong cùng một lượt.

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
