# Bối cảnh dự án

## Nơi bắt đầu

- [AGENTS.md](../../AGENTS.md) hướng dẫn đóng góp vào kho mã.
- [docs/api/README.md](../../docs/api/README.md) giới thiệu API mục tiêu. [openapi.yaml](../../docs/api/openapi.yaml) là nguồn chuẩn cho giao diện HTTP `/api/v1`. [API_GUIDE.md](../../docs/api/API_GUIDE.md) giải thích quyền, quy ước và hành vi của từng thao tác.
- [TRACEABILITY.md](../../docs/api/TRACEABILITY.md) nối use case với thao tác, sự kiện và kiểm thử. [CONTRACT_SCENARIOS.md](../../docs/api/CONTRACT_SCENARIOS.md) mô tả dữ liệu mẫu, luồng lỗi và kết quả mong đợi.
- Các thư mục `pa/pa0/` đến `pa/pa3/` chứa sản phẩm theo mốc đồ án. [DECISIONS.md](../../docs/api/DECISIONS.md) liệt kê bốn PDF dùng làm baseline cho API rạp phim.

## Trạng thái checkout

Backend nằm trong `backend/`, dùng Rust 2024, Axum, Tokio và SQLx/PostgreSQL. `bootstrap/` lắp cấu hình/router; `modules/identity`, `catalogue`, `cinema`, `scheduling` triển khai UC06–UC09; `http/v1/` chứa ticket/admission. Có discovery phim/suất chiếu công khai, `/health`, `/ready`, migration `001`–`018` và seed UUID ổn định `sql/seed/003_uc0609.sql`. Worker hủy suất chạy từ `main.rs`, dùng outbox và giao dịch PostgreSQL.

Bằng chứng và cách tái lập: [bàn giao UC06–UC09](../../docs/test/UC06-UC09-handoff.md). Test SQLx dùng database riêng; BE-04 discovery đã bỏ ignore. Booking/payment có dịch vụ giao dịch phục vụ fence và kiểm thử, nhưng các HTTP endpoint tương ứng cùng IPN/QueryDr thực tế chưa hoàn chỉnh. Frontend và WSS transport chưa triển khai. `src/` ở gốc vẫn là placeholder.

Đọc [nghiệp vụ](domain.md) để xác định quy tắc miền và [tiêu chí kiểm tra](quality-gates.md) để chọn bằng chứng phù hợp với thay đổi. Dùng [mẫu giao việc](../templates/task-brief.md) khi xác định phạm vi và [mẫu bàn giao](../templates/handoff.md) khi chuyển tiếp công việc.
