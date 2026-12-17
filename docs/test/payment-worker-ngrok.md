# Vận hành thanh toán QR với gateway Rust

Cloudflare Worker phục vụ checkout React/TypeScript, lưu giao dịch và callback
trong Durable Objects, rồi gửi POST JSON có chữ ký HMAC-SHA256 về Rust backend. Xem
[hướng dẫn cài đặt và cấu hình](../../mock-payment-gateway/README.md).

## Worker Rust đã triển khai

Gateway public chạy trên Cloudflare Workers bằng Rust/WebAssembly và dùng
Durable Objects cho trạng thái thanh toán và lịch gửi callback.
[Health check của Worker Rust](https://medi-cine-mock-payment-gateway-rust.medi-cine.workers.dev/health).

Kết quả ngày 17/12/2026, phiên bản `a13af15d-212b-440b-b845-b9d64357fcec`:

| Kiểm tra | Kết quả |
| --- | --- |
| QR checkout public và truy vấn trạng thái có chữ ký | PASS. Chrome tải React checkout và trang QR cập nhật khi xác nhận trên điện thoại giả lập. |
| Giới hạn phạm vi tunnel | PASS. Ngrok chỉ chuyển POST webhook, GET `/health` qua tunnel trả 404. Backend từ chối probe thiếu chữ ký với ACK `97`. |
| SC-U04-B01–B04 với booking demo mới | PASS. Worker gửi callback qua ngrok, backend trả ACK `00`, payment và booking thành `SUCCESS`, PostgreSQL lưu đúng một vé `READY`. |
| SC-U04-A02–A03 ở lớp gateway | PASS. Public Worker giữ trạng thái chờ với timeout và chỉ nhận một xác nhận đồng thời. Workerd local gửi callback trùng với ACK `00` rồi `02`. |

Worker JavaScript trước đó vẫn giữ lịch sử các giao dịch cũ. Ca timeout cuối cùng
được khép bằng callback thất bại mô phỏng có chữ ký. Backend trả ACK `00`, ghi
`FAILED` ở gateway outcome và `RESOLVED` ở trạng thái đối soát. Booking vẫn
`EXPIRED`. Sau bước kiểm tra này, backend local đã chuyển
`MOCK_GATEWAY_BASE_URL` sang `https://medi-cine-mock-payment-gateway-rust.medi-cine.workers.dev/`
và khởi động lại. `/ready` trả HTTP 200.

## Khởi động và kiểm tra

1. Đặt URL Worker và secret dùng chung trong `.env` ở gốc repo. Khởi động
   PostgreSQL, backend và frontend. Xem [cấu hình Worker](../../mock-payment-gateway/README.md#use-the-deployed-worker).
2. Chạy tunnel webhook nếu backend ở máy local. Kiểm tra `/health` trên
   Worker và `http://127.0.0.1:3000/ready` trên backend.
3. Tạo booking đang chờ thanh toán. Bấm **Thanh toán giả lập**, quét QR
   hoặc chọn **Tiếp tục trên thiết bị này**. Chọn kịch bản nếu cần rồi bấm
   xác nhận trên điện thoại.
4. Quay lại trang đặt vé và đối chiếu trạng thái backend. Khi backend xác
   nhận thanh toán và cấp vé xong, trang đặt vé hiển thị vé điện tử.
5. Dùng `scripts/verify_mock_gateway.py events --ref REFERENCE` để kiểm tra
   callback. ACK `00` hoặc `02` xác nhận backend đã tiếp nhận callback. Dùng
   một booking mới cho mỗi mục trong [checklist 7 kịch bản](payment-simulation-checklist.md).

## Điện thoại, HTTPS và đường dẫn webhook

QR mặc định mở địa chỉ HTTPS của Worker để điện thoại truy cập được. Nếu dùng
địa chỉ public riêng cho checkout, đặt `CHECKOUT_PUBLIC_ORIGIN` trên Worker.
Đặt `BACKEND_WEBHOOK_URL` thành URL public đầy đủ của webhook
`/api/v1/integrations/payments/gateway/webhook`. Với backend local, chạy lệnh
sau từ thư mục gốc để ngrok chỉ chuyển tiếp đường dẫn webhook.

```sh
ngrok http 3000 --url https://YOUR_NGROK_DOMAIN --traffic-policy-file mock-payment-gateway/cloudflare/ngrok-webhook.yml
```

Khi URL tunnel webhook đổi, cập nhật `BACKEND_WEBHOOK_URL` trên Cloudflare Worker.

## Chẩn đoán callback

| Dấu hiệu | Kiểm tra |
| --- | --- |
| QR có localhost và điện thoại không mở được | Đặt `CHECKOUT_PUBLIC_ORIGIN` theo địa chỉ điện thoại truy cập được. |
| ACK `97` | Kiểm tra secret của gateway và backend có cùng giá trị. |
| ACK `99` hoặc `BACKEND_REJECTED` | Xem log backend và trạng thái PostgreSQL. |
| `NON_JSON_RESPONSE`, HTTP redirect hoặc HTML | Kiểm tra URL webhook, đường dẫn và cấu hình proxy. Gateway ghi nhận redirect như lỗi. |
| `TIMEOUT` hoặc `FETCH_ERROR` | Kiểm tra kết nối gateway đến backend và thời hạn truy cập của tunnel. |
| ACK đã đến nhưng chưa thấy vé | Đọc trạng thái booking, payment và tác vụ cấp vé trong backend. |

Sau khi xử lý kết nối, dùng lệnh `replay` nếu cần gửi lại callback đã có payload.
Durable Objects lưu các lô callback qua các lần cập nhật Worker.
Lịch sử lần chạy Workers nằm trong [bàn giao checkout](gateway-checkout-handoff.md).
