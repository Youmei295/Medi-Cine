# Kiểm tra 7 kịch bản thanh toán QR — UC04

Cập nhật 07/12/2026. Cấu hình chạy và webhook ngrok xem
[runbook Worker + ngrok](payment-worker-ngrok.md). Bộ chọn nằm trong mục thu gọn
**Kịch bản mô phỏng** trên trang xác nhận sau khi quét QR hoặc bấm
**Tiếp tục trên thiết bị này**. Trang QR trên máy tính không có bộ chọn.

## Chuẩn bị và thao tác

1. Giữ PostgreSQL, Rust backend, ngrok và frontend chạy; `/ready` local/public trả 200.
   Worker phải dùng đúng URL webhook ngrok đã deploy và cùng secret với backend.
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
| Thành công sau khi hết hạn / `late` | Worker tự tính từ expiresAt lưu trên máy chủ, gửi sau hạn ít nhất 5 giây | Đơn EXPIRED không mở lại, ghế không bị chiếm lại; lưu thu thành công và đưa vào đối soát/duyệt hoàn tiền |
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
| Gateway unit | PASS 17/17 | Signing, expiry, late theo server, invalid input, retry/dedup, các kịch bản và diagnostics |
| Trình duyệt source và bundle Wrangler | PASS | Cả 7 lựa chọn, kiểm tra delay, callback trùng/xung đột, late sau hạn, polling và reload; HTTP/backend ACK dùng fixture |
| Workerd outbound webhook | PASS | HMAC/số tiền đúng, ACK 200/00 kết thúc delivery, redirect 302 không bị follow |
| Worker public UI | PASS | Version `f7e336fd-8348-437f-8917-556112b74ca1`, QR máy tính và đủ 7 mục trên điện thoại; fixture chưa submit, không gửi webhook |
| Đủ 7 case trên booking thật qua ngrok | NOT RUN | Chưa có biên bản đối chiếu reference, ACK, booking/payment và vé cho từng case |

Ảnh đã kiểm tra: [bộ chọn trên điện thoại](assets/gateway-checkout-scenarios.png).
Chi tiết deployment và lịch sử tại [bàn giao checkout](gateway-checkout-handoff.md).

Để tái lập kiểm tra trình duyệt từ bundle (PowerShell, trong thư mục gateway):

```powershell
npm test
npx wrangler deploy --dry-run --outdir .wrangler/diagnostic-dry-run
$env:MOCK_GATEWAY_BROWSER_BUNDLE = '1'
node scripts/checkout-browser-smoke.js
Remove-Item Env:MOCK_GATEWAY_BROWSER_BUNDLE
node scripts/runtime-webhook-smoke.js
```

Browser smoke dùng Chrome và dependency Playwright/jsQR của frontend; xem
[README gateway](../../mock-payment-gateway/README.md#verification).

## Mẫu ghi nghiệm thu qua ngrok

Mỗi dòng ghi PASS/FAIL cùng bằng chứng, không chỉ đánh dấu theo thông báo giao diện.
Không ghi secret hoặc signed checkout/session URL còn hiệu lực.

| Case | Giờ Asia/Saigon / Worker version / ngrok origin | Booking / provider reference | HTTP / ACK / delivered hoặc không callback | Booking / payment / issuance / số vé | Kết quả |
| --- | --- | --- | --- | --- | --- |
| success | Chưa chạy | — | — | — | NOT RUN |
| fail | Chưa chạy | — | — | — | NOT RUN |
| timeout | Chưa chạy | — | — | — | NOT RUN |
| delay | Chưa chạy | — | — | — | NOT RUN |
| late | Chưa chạy | — | — | — | NOT RUN |
| duplicate | Chưa chạy | — | — | — | NOT RUN |
| conflict | Chưa chạy | — | — | — | NOT RUN |
