# Kiểm tra 7 kịch bản thanh toán QR — UC04

Xem cấu hình chạy và webhook trong [runbook gateway Rust](payment-worker-ngrok.md).
Bộ chọn nằm trong mục thu gọn
**Kịch bản mô phỏng** trên trang xác nhận sau khi quét QR hoặc bấm
**Tiếp tục trên thiết bị này**. Trang QR trên máy tính không có bộ chọn.

## Chuẩn bị và thao tác

1. Chạy PostgreSQL, Rust backend, Rust gateway và frontend. Kiểm tra `/ready`
   của backend trả 200. Gateway dùng cùng secret và gọi đúng URL webhook backend.
2. Đăng nhập Customer thật. Tạo **booking mới còn hạn cho mỗi kịch bản**; ghi lại
   booking ID, payment/provider reference và thời hạn. Không tái sử dụng payment
   đã xác nhận để đổi kết quả.
3. Bấm **Thanh toán giả lập**, quét QR hoặc tiếp tục trên cùng thiết bị.
4. Mở **Kịch bản mô phỏng**, chọn kết quả; chỉ delay có ô nhập giây. Chọn mục
   không gửi giao dịch. Bấm nút thanh toán khi phiên còn hạn để thực sự xác nhận.
5. Theo dõi trang máy tính, đọc booking/payment/tickets từ backend và diagnostics
   `/events` bằng công cụ ký API. Không suy ra vé từ thông báo gateway hoặc ACK.

## Kết quả cần đối chiếu

| Lựa chọn UI / mã | Gateway gửi gì | Kết quả backend cần kiểm tra |
| --- | --- | --- |
| Thành công / `success` | Callback thành công ngay | Nếu đơn còn đủ điều kiện: booking/payment SUCCESS, cấp đúng một vé mỗi ghế; issuance có thể PENDING/RETRYING trước READY |
| Thất bại / `fail` | Callback từ chối | Không chuyển đơn thành SUCCESS hoặc cấp vé từ callback thất bại; hiển thị kết quả từ backend |
| Không phản hồi / `timeout` | Không có callback, provider pending | Hết hạn giải phóng ghế theo lịch; không tự coi pending là đã thu hoặc từ chối; tiếp tục đối soát |
| Thanh toán chậm / `delay` | Thành công sau số giây được nhập | Thử thời gian ngắn để xác nhận trong hạn; nếu đến sau hạn thì áp dụng quy tắc thu muộn, không cấp vé cho đơn hết hạn |
| Thành công sau khi hết hạn / `late` | Gateway tự tính từ expiresAt lưu trên máy chủ, gửi sau hạn ít nhất 5 giây | Đơn EXPIRED không mở lại, ghế không bị chiếm lại; lưu thu thành công và đưa vào đối soát/duyệt hoàn tiền |
| Callback trùng lặp / `duplicate` | Hai payload thành công giống nhau | ACK 00 rồi 02 khi bằng chứng lần đầu được chấp nhận bình thường; một lần chuyển trạng thái, không thêm vé trùng |
| Kết quả xung đột / `conflict` | Thành công rồi thất bại sau 1 giây; signed query vẫn giữ thành công | Lưu bằng chứng khác nhau và xếp đối soát, không đảo ngược đơn/ghế/vé đã hoàn tất |

Delay chỉ nhận số nguyên **1–86.400 giây**. Late không có ô thời gian và không phụ
thuộc đồng hồ điện thoại; phải xác nhận trước khi hết hạn. Gateway không cho bắt
đầu thanh toán mới khi phiên đã hết hạn. Lịch tác vụ backend có thể khiến giao diện
cập nhật sau thời điểm hết hạn; kiểm tra expiresAt và bằng chứng server.

Kiểm tra thêm: bấm lặp/reload sau submit không tạo batch mới; quét QR không tạo
payment submission; nhập delay rỗng, 0, âm, thập phân hoặc vượt giới hạn không gửi
request. Giao diện không có nhập thẻ. Đổi kịch bản sau submit cần booking thử mới.

Ánh xạ giữ nguyên các ID đã có trong
[CONTRACT_SCENARIOS.md](../api/CONTRACT_SCENARIOS.md#mock-gateway-executable-scenario-mapping):
SC-U04-B01–B04, SC-U04-A01–A05, SC-X-GATEWAY-VERIFY,
SC-X-PAYMENT-EXPIRY-RACE, SC-X-LATE-SUCCESS-RESOLD và SC-X-PROVIDER-ORDER.
Không thêm operation vào OpenAPI chỉ để điều khiển mô phỏng; đây là API nội bộ gateway.

## Bằng chứng đã có và phần cần chạy

| Phạm vi | Kết quả | Bằng chứng |
| --- | --- | --- |
| Kiểm thử Rust của Worker | PASS | `cargo test --locked --manifest-path mock-payment-gateway/cloudflare/Cargo.toml`. Kiểm tra chữ ký, timeout, lịch late sau khi đọc lại dữ liệu, chữ ký callback trùng và xử lý kết quả xung đột. |
| Chromium và checkout React trên Cloudflare | PASS | `npm --prefix src/frontend run test:gateway`. Giải mã QR, hiển thị 7 lựa chọn, kiểm tra delay, xác nhận timeout và quay lại tab đặt vé. |
| Đủ 7 ca với booking thật trên PostgreSQL | NOT RUN | Cần đối chiếu reference, ACK, booking/payment và số vé cho từng ca. |

Ảnh và bằng chứng của lần triển khai Worker trước đây nằm trong
[bàn giao checkout](gateway-checkout-handoff.md).

Xem [lệnh tái lập kiểm tra gateway](../../mock-payment-gateway/README.md#verification).

## Mẫu ghi nghiệm thu

Mỗi dòng ghi PASS/FAIL cùng bằng chứng, không chỉ đánh dấu theo thông báo giao diện.
Không ghi secret hoặc signed checkout/session URL còn hiệu lực.

| Case | Giờ Asia/Saigon / phiên bản gateway / môi trường | Booking / provider reference | HTTP / ACK / delivered hoặc không callback | Booking / payment / issuance / số vé | Kết quả |
| --- | --- | --- | --- | --- | --- |
| success | Chưa chạy | — | — | — | NOT RUN |
| fail | Chưa chạy | — | — | — | NOT RUN |
| timeout | Chưa chạy | — | — | — | NOT RUN |
| delay | Chưa chạy | — | — | — | NOT RUN |
| late | Chưa chạy | — | — | — | NOT RUN |
| duplicate | Chưa chạy | — | — | — | NOT RUN |
| conflict | Chưa chạy | — | — | — | NOT RUN |
