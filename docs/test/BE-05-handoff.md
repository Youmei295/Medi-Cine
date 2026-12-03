# BE-05 · Giữ ghế, báo giá và thanh toán

## Prompt đã điều chỉnh theo repo

Triển khai checkpoint BE-05 Sprint 5 ngày 01–02/12 cho UC02, UC03, UC18 và phần demo UC04. Đọc [hợp đồng API](../api/README.md), [trạng thái và sự kiện](../api/STATE_AND_EVENTS.md), [kịch bản](../api/CONTRACT_SCENARIOS.md) và [Q-01](../api/DECISIONS.md#approved-behavior-and-implementation-follow-up). Dùng router Axum hiện có ở `backend/src/http/v1/`, phiên bearer và đồng hồ từ `AppState`, schema trong `sql/migrations/` và fixture UUID BE-02. Khảo sát, triển khai và kiểm chứng trong cùng một lượt.

- Nối `getSeatMap`, `createHold`, `getHold` và `releaseHold`. Giữ cả nhóm ghế trong một giao dịch PostgreSQL, áp deadline ở lúc xử lý yêu cầu và giấu thông tin chủ lượt giữ khỏi sơ đồ công khai.
- Nối `createQuote`, `createBooking` và `getBooking`. Dùng bảng giá và khuyến mãi hiện có, làm tròn nửa lên theo VND, kiểm tra số tiền tối thiểu và xác minh lại báo giá trước khi tạo một booking `PENDING` cho mỗi hold. Giữ snapshot giá và hỗ trợ retry theo `Idempotency-Key`.
- Nối `initiatePayment`, `getPayment`, `getAdminPayment` và `receivePaymentWebhook`. Commit một payment và mã tham chiếu trước khi tạo checkout. Xác minh HMAC, merchant, tham chiếu và số tiền IPN trước khi lưu bằng chứng. Callback xung đột phải lưu bằng chứng và xếp việc đối soát trước ACK. Browser return phục vụ hiển thị trạng thái.
- Khi thanh toán thắng kiểm tra deadline và quyền sở hữu ghế, ghi booking/payment `SUCCESS`, ghế `SOLD` và `EVT-PAYMENT-CONFIRMED` cùng giao dịch. Dùng ledger `payment_domain_events` từ migration 017 và enqueue cho trình phát hành vé hiện có qua `outbox_events`. Test phải đọc sự kiện từ kết nối PostgreSQL độc lập sau ACK và đối chiếu envelope, `paymentId` và `bookingId`. Kiểm tra thêm rollback khi ghi event lỗi.
- Kiểm thử qua router bằng PostgreSQL cô lập và fixture BE-02. Báo cáo rõ provider của luồng tích hợp và kết quả từng bước Sandbox. Hoãn worker QueryDr, WebSocket/replay, quét hết hạn nền, lịch sử booking, benchmark tải và duyệt hoàn tiền theo phạm vi checkpoint.

## Ranh giới và cấu hình

Migration `018` giữ danh sách ghế ban đầu sau release/expiry/sale, backfill từ booking items hoặc allocation đang lưu, và lưu phiên bản từng quy tắc giá cho quote mới. Booking đã commit giữ snapshot gốc. Quotes được tạo trước migration và chưa được xác nhận cần được báo giá lại nếu thiếu danh sách phiên bản. Payment mới lưu merchant để IPN đối chiếu với đúng lần khởi tạo. Các thao tác cấp phát, xác nhận và giải phóng ghế dùng cùng khóa hàng showtime.

Kiểm thử tích hợp dùng **TEST / DEMO SIMULATION** với merchant, HMAC key và URL `example.invalid` tổng hợp, được đưa vào từ test harness. Kết nối Sandbox của tiến trình chỉ được cấu hình khi Q-01 đã xác minh và đặt `VNPAY_SANDBOX_VERIFIED=true` cùng `VNP_TMN_CODE`, `VNP_HASH_SECRET`, `VNP_URL` và `VNP_RETURN_URL`. Worker xử lý hàng đợi QueryDr nằm ở mốc sau.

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
| Luồng HTTP BE-05 trên PostgreSQL 16.16 | PASS | 6 test trong `backend/tests/be05.rs`. Sau ACK `00`, một kết nối mới đọc event version 1 / schema 1 và đối chiếu ID booking, payment cùng trạng thái `SUCCESS`. Outbox cùng event được trình phát hành vé hiện có đọc để tạo hai vé. |
| `SC-X-SEAT-RACE`, `SC-X-PARTIAL`, `SC-X-FOREIGN-HOLD` | PASS | Cạnh tranh hai yêu cầu, không giữ dở một phần và khách khác nhận 404 khi đọc hoặc nhả hold. |
| `SC-X-ROUNDING`, `SC-X-ZERO-AMOUNT`, `SC-X-QUOTE-EXPIRY`, retry booking | PASS | Kiểm tra làm tròn nửa lên, tổng 0 và 4.999 VND, quote hết hạn hoặc thay đổi phiên bản giá, replay và giữ nguyên snapshot khi khóa retry hết hạn. |
| `SC-X-VNPAY-VERIFY`, nhánh IPN của `SC-X-PROVIDER-ORDER`, `SC-X-PAYMENT-EXPIRY-RACE` | PASS · SIMULATION | Kiểm tra ACK cho chữ ký, merchant, tham chiếu và số tiền, lưu xung đột và yêu cầu QueryDr, callback lặp, kết quả đến đúng hạn hết giữ và rollback khi không ghi được event. Có test thanh toán bị từ chối nhả ghế và phát event thất bại. |
| Cargo, Rustfmt và Clippy | PASS | Bộ mặc định 43 test qua, gồm 6 test BE-05. Hai test PostgreSQL vốn bị ignore về readiness/session và vé/soát vé chạy riêng đều qua. Test khám phá danh mục BE-04 vẫn bị ignore theo cấu hình repo. |
| Migration và ràng buộc | PASS | Áp migration mới trên database sạch qua SQLx. Nâng cấp 017 → 018 với seed giữ nguyên bốn booking và backfill bốn dòng ghế. 18 script ràng buộc SQL qua. |
| OpenAPI và trình xác minh VNPAY | PASS | Validator kiểm tra hợp đồng, ví dụ và truy vết 20 use case, 90 luồng thay thế. Sáu test Python của trình xác minh VNPAY dùng input tổng hợp. Liên kết bằng chứng Q-01 đã trỏ về đúng file BE-02. |
| Luồng qua VNPAY Sandbox của BE-05 | NOT RUN | Q-01 còn mở. BE-02 có checkout và browser return đã ký, chưa thu được IPN từ VNPAY và chưa có phản hồi QueryDr đã ký khớp giao dịch. |

[Chi tiết Sandbox của BE-02](BE-02-handoff.md#sandbox-evidence-2026-12-01)
