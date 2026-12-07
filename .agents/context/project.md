# Bối cảnh dự án

## Nơi bắt đầu

- [AGENTS.md](../../AGENTS.md) hướng dẫn đóng góp vào kho mã.
- [docs/api/README.md](../../docs/api/README.md) giới thiệu API mục tiêu. [openapi.yaml](../../docs/api/openapi.yaml) là nguồn chuẩn cho giao diện HTTP `/api/v1`. [API_GUIDE.md](../../docs/api/API_GUIDE.md) giải thích quyền, quy ước và hành vi của từng thao tác.
- [TRACEABILITY.md](../../docs/api/TRACEABILITY.md) nối use case với thao tác, sự kiện và kiểm thử. [CONTRACT_SCENARIOS.md](../../docs/api/CONTRACT_SCENARIOS.md) mô tả dữ liệu mẫu, luồng lỗi và kết quả mong đợi.
- Các thư mục `pa/pa0/` đến `pa/pa3/` chứa sản phẩm theo mốc đồ án. [DECISIONS.md](../../docs/api/DECISIONS.md) liệt kê bốn PDF dùng làm baseline cho API rạp phim.

## Trạng thái checkout

Backend nằm trong `backend/`, dùng Rust 2024, Axum, Tokio và SQLx/PostgreSQL. `bootstrap/` lắp cấu hình/router; `modules/identity`, `catalogue`, `cinema`, `scheduling` triển khai UC06–UC09; `http/v1/` chứa ticket/admission. Có discovery phim/suất chiếu công khai, `/health`, `/ready`, migration `001`–`024` và seed UUID ổn định `sql/seed/003_uc0609.sql`. Worker hủy suất chạy từ `main.rs`, dùng outbox và giao dịch PostgreSQL.

Bằng chứng và cách tái lập: [bàn giao UC06–UC09](../../docs/test/UC06-UC09-handoff.md). Test SQLx dùng database riêng; BE-04 discovery đã bỏ ignore. Booking/payment có handler HTTP, giao dịch, worker đối soát và hoàn tiền; provider hiện là Mock Payment Gateway dùng POST JSON/HMAC-SHA256 và số tiền nguyên VND. Xem docs/test/mock-gateway-handoff.md. Frontend đã nối nút thanh toán với initiatePayment, mở checkout tab mới và theo dõi trạng thái backend; bằng chứng tại docs/test/frontend-payment-handoff.md. Checkout hiện chỉ còn QR trên Cloudflare Worker public; ngrok chuyển webhook HTTPS về Rust backend local. Hướng dẫn chạy, đổi URL ngrok, deploy Worker và kiểm tra ACK/cấp vé nằm tại [runbook Worker + ngrok](../../docs/test/payment-worker-ngrok.md). Khi đổi tunnel, cập nhật Worker BACKEND_WEBHOOK_URL và deploy lại; không đổi gateway base URL sang ngrok. Kết quả kiểm thử lịch sử không thay thế nghiệm thu end-to-end mới. `src/` ở gốc vẫn là placeholder.


Trang xác nhận sau khi quét QR có mục thu gọn **Kịch bản mô phỏng** với 7 lựa
chọn: success (mặc định), fail, timeout, delay, late, duplicate và conflict. Chọn
mục chưa thanh toán; phải bấm xác nhận trước hạn. Late được Worker tính từ
expiresAt lưu trên máy chủ cộng ít nhất 5 giây. Mỗi case dùng booking mới, không
đổi kết quả sau submit. Xem [checklist và giới hạn bằng chứng](../../docs/test/payment-simulation-checklist.md).

Đọc [nghiệp vụ](domain.md) để xác định quy tắc miền và [tiêu chí kiểm tra](quality-gates.md) để chọn bằng chứng phù hợp với thay đổi. Dùng [mẫu giao việc](../templates/task-brief.md) khi xác định phạm vi và [mẫu bàn giao](../templates/handoff.md) khi chuyển tiếp công việc.
