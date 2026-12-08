# UC03 — Đặt vé xem phim

## Phạm vi và kết quả

UC03 chạy từ màn chọn ghế đến booking `PENDING` đã lưu trong PostgreSQL. Backend đọc hold theo chủ sở hữu, kiểm tra hold và quote trong giao dịch xác nhận, rồi lưu snapshot giá cùng các dòng giá theo ghế. Báo giá dùng chung với UC18, hỗ trợ có mã khuyến mãi hoặc `promotionCode: null`. Quote có hạn 5 phút và bị giới hạn bởi hạn hold. Booking kế thừa hạn hold, ghế vẫn `HELD` trong lúc chờ thanh toán.

`createBooking` lưu kết quả retry 24 giờ theo actor và operation. Trong thời gian đó, cùng key và payload trả đúng status và body gốc. Khi retry key hết hạn, cơ sở dữ liệu vẫn bảo đảm một booking cho mỗi hold. Checkout yêu cầu khách xác nhận lại khi quote hết hạn hoặc thay đổi. Nếu mất phản hồi tạo booking, giao diện tra `bookingId` qua `getHold` rồi đọc trạng thái bền vững qua `getBooking`.

Thay đổi chức năng nằm trong commit `59860cf` trên nhánh `feat/UC-03-book-movie-tickets`. [Hướng dẫn API](../api/API_GUIDE.md#createbooking) · [API client](../../src/frontend/src/api/reservations.ts) · [Checkout](../../src/frontend/src/pages/CheckoutPage.tsx)

## Bằng chứng kiểm tra

| Kịch bản | Kết quả | Bằng chứng |
| --- | --- | --- |
| SC-X-QUOTE-EXPIRY | PASS | API trả `409 QUOTE_EXPIRED`, hold còn hiệu lực và chưa có booking. Chrome nhận báo giá mới và chờ xác nhận lại. |
| SC-X-IDEMPOTENCY | PASS | Retry trả cùng status 201, booking ID và body. Sau khi tải lại trang, giao diện đọc cùng booking từ DB. |
| SC-X-KEY-EXPIRY | PASS | Booking PENDING được dùng lại. Booking đã kết thúc trả `409 HOLD_ALREADY_CONSUMED`. Insert trùng trực tiếp bị `uq_bookings_hold_id` chặn. |
| Cùng key và payload khác | PASS | API trả `409 IDEMPOTENCY_KEY_REUSED`. DB chỉ có một booking. |
| Checkpoint fixture BE-02/BE-05 | PASS | Integration test đối chiếu ID, snapshot, tổng 190.000 VND, hạn booking bằng hạn hold và hai ghế HELD. |
| SC-U03-B01–B04, SC-U18-B02 | PASS | Chrome qua Vite proxy, Axum và PostgreSQL 16.16 với migration 001–020. Một ghế có giá 100.000 VND; mã DEMO10 giảm còn 90.000 VND. |
| SC-U03-A04 và SC-U03-A05 | PASS | Nhấp đúp gửi một yêu cầu. Lỗi mạng trước khi gửi dùng lại cùng key. Mất phản hồi sau commit vẫn tìm lại đúng booking từ DB. |

Bằng chứng chi tiết nằm trong [bộ test BE‑05](../../backend/tests/be05.rs) và [handoff BE‑05](BE-05-handoff.md#xác-minh-uc03-từ-trình-duyệt-ngày-03122026).

## Tái lập và bước tiếp theo

Đặt `DATABASE_URL` tới PostgreSQL thử nghiệm có quyền tạo database rồi chạy:

```sh
cargo test --locked --manifest-path backend/Cargo.toml --lib --test be05
python docs/api/validate_contract.py
npm --prefix src/frontend run build
npm --prefix src/frontend run lint
```

Để kiểm tra trên trình duyệt, chạy backend và Vite, dùng `VITE_USE_MOCK_AUTH=false`, đăng nhập với tài khoản khách, chọn suất tương lai có bảng giá và hoàn thành Checkout. Tải lại URL booking để xác minh ID và snapshot. [Hướng dẫn frontend](../../src/frontend/README.md#verify-booking-against-the-backend)

UC03 kết thúc ở trạng thái chờ thanh toán. Tích hợp nút MOCK_GATEWAY và xác nhận thanh toán thuộc UC04.
