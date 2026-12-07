# Vận hành thanh toán — Cloudflare Worker + ngrok

Cập nhật ngày 07/12/2026. Áp dụng UC04, SC-U04-B01–B04 và các nhánh lỗi
SC-U04-A01–A05. Đây là cổng thanh toán mô phỏng, không chuyển tiền thật.

## Mô hình hiện tại

```text
Frontend local → Rust backend local → Cloudflare Worker (checkout QR)
Điện thoại → QR trên Worker → xác nhận thanh toán mô phỏng
Worker → HTTPS ngrok → Rust backend → PostgreSQL → tác vụ cấp vé
Frontend → đọc trạng thái booking/payment/tickets từ backend
```

Cloudflare Worker lưu payment và hàng đợi callback trong SQLite Durable Objects.
ngrok chỉ đưa HTTP backend local ra HTTPS public để nhận webhook; backend và
PostgreSQL vẫn chạy trên máy. Checkout và QR dùng URL Worker, không dùng URL ngrok.
Frontend local tiếp tục gọi backend qua Vite proxy, không cần đổi API base sang ngrok.

| Cấu hình | Nơi đặt | Giá trị/vai trò |
| --- | --- | --- |
| `MOCK_GATEWAY_BASE_URL` | Backend `.env` | `https://medi-cine-mock-payment-gateway.medi-cine.workers.dev/` |
| `MOCK_GATEWAY_WEBHOOK_SECRET` | Backend `.env` và Worker secret | Cùng giá trị HMAC-SHA256; không đưa vào frontend |
| `BACKEND_WEBHOOK_URL` | Worker `vars` trong `wrangler.jsonc` | HTTPS ngrok + `/api/v1/integrations/payments/gateway/webhook` |
| `CHECKOUT_PUBLIC_ORIGIN` | Worker, tùy chọn | Để không cấu hình khi dùng Worker public; QR tự dùng origin của Worker |
| `CHECKOUT_RETURN_ORIGINS` | Worker, tùy chọn | Các origin frontend ngoài loopback được phép quay về, phân cách bằng dấu phẩy |
| `VITE_BACKEND_ORIGIN` | Frontend `.env` | Origin Rust local, ví dụ `http://127.0.0.1:3000` |

Tại lần cập nhật tài liệu, `wrangler.jsonc` trỏ callback tới
`https://external-prologue-uphill.ngrok-free.dev/api/v1/integrations/payments/gateway/webhook`.
Đây là cấu hình trong repo, không phải bằng chứng endpoint đang online hoặc binding
public đã được deploy. Nếu ngrok cấp URL khác, dùng URL thực tế thay thế.

## Khởi động và deploy

1. Khởi động PostgreSQL, áp dụng migration/seed và chạy Rust theo
   [README gốc](../../README.md). Kiểm tra `http://127.0.0.1:3000/ready` trả 200.
2. Cài ngrok và cấu hình authtoken trên máy nếu chưa làm. Token ngrok dùng đăng nhập
   agent; webhook secret dùng ký giao dịch, hai giá trị có vai trò riêng.

   ```sh
   ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
   ngrok http 3000
   ```

   Nếu backend dùng cổng khác, thay `3000` bằng cổng đó. Giữ terminal ngrok chạy.
   Xem [hướng dẫn ngrok chính thức](https://ngrok.com/docs/start).
3. Lấy HTTPS forwarding URL từ ngrok. Sửa **chỉ giá trị** `vars.BACKEND_WEBHOOK_URL`
   trong [wrangler.jsonc](../../mock-payment-gateway/wrangler.jsonc), giữ nguyên binding
   Durable Object và migrations. Ghép đúng path webhook, không ghép lặp `/api/v1`.
4. Backend `.env` dùng Worker URL và secret tương ứng. Khởi động lại backend khi
   đổi `.env`. Từ thư mục `mock-payment-gateway`, cấu hình secret lần đầu hoặc khi
   chủ động xoay secret, rồi deploy:

   ```sh
   npm ci
   npx wrangler login
   npx wrangler secret put MOCK_GATEWAY_WEBHOOK_SECRET
   npx wrangler deploy --dry-run
   npx wrangler deploy --durable-objects-code-update-mode immediate
   ```

   Không cần đặt lại secret mỗi lần đổi ngrok URL. Cờ `immediate` áp dụng phiên bản
   mới ngay cho Durable Objects đang hoạt động; nếu bỏ cờ, mặc định có thể chờ tới
   300 giây theo [Cloudflare code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/).
5. Chạy frontend theo [README frontend](../../src/frontend/README.md), dùng
   `VITE_USE_MOCK_AUTH=false`. Giữ backend, PostgreSQL và ngrok hoạt động trong demo.

Khi đổi URL ngrok: cập nhật `BACKEND_WEBHOOK_URL` rồi deploy lại Worker. Không cần
đổi Worker URL trong backend hoặc đổi QR origin. Nếu chỉ sửa file cấu hình mà chưa
deploy, Worker public vẫn dùng destination của deployment hiện tại. Không chạy
cloudflared trong quy trình hiện tại; Cloudflare vẫn là nơi chạy Worker.

## Kiểm tra kết nối và thanh toán

Thay URL mẫu bằng URL ngrok thực tế. Các probe sau không tạo giao dịch:

```sh
curl.exe -i http://127.0.0.1:3000/health
curl.exe -i http://127.0.0.1:3000/ready
curl.exe -i -H "ngrok-skip-browser-warning: true" https://YOUR_DOMAIN.ngrok-free.dev/ready
curl.exe -i -X POST -H "Content-Type: application/json" -d "{}" https://YOUR_DOMAIN.ngrok-free.dev/api/v1/integrations/payments/gateway/webhook
```

Hai `/ready` phải trả 200 khi database sẵn sàng. POST rỗng phải nhận JSON ACK
`RspCode=97` do thiếu chữ ký: đây chỉ là kiểm tra request tới đúng route. GET webhook
có thể trả 405 vì route chỉ nhận POST. Không dùng GET webhook làm phép thử thanh toán.

Ngrok free có thể hiển thị trang cảnh báo cho lưu lượng trình duyệt. Header trong
probe `/ready` giúp kiểm tra JSON thay vì HTML cảnh báo; nó không thay thế chữ ký
webhook. Nếu thấy HTML, kiểm tra HTTP status/body và loại request trước khi kết luận
backend lỗi. Xem [ngrok browser warning](https://ngrok.com/docs/faq/browser-warning).

Luồng chấp nhận trên một **đơn mới còn hạn**:

1. Đăng nhập Customer, chọn suất/ghế, xác nhận booking PENDING.
2. Bấm **Thanh toán giả lập**, checkout mở trên Worker và hiển thị QR ngay.
   Không có lựa chọn hoặc biểu mẫu nhập thẻ.
3. Quét bằng camera điện thoại, kiểm tra số tiền và bấm xác nhận mô phỏng.
   Có thể dùng **Tiếp tục trên thiết bị này**. Chỉ quét/mở link chưa thanh toán.
   Mặc định thành công; muốn thử nhánh khác, mở **Kịch bản mô phỏng** trên trang
   xác nhận rồi chọn kết quả trước khi bấm thanh toán.
4. Worker gửi POST JSON/HMAC qua ngrok; backend xác minh và ghi nhận bền vững.
5. Quay lại đơn: backend báo SUCCESS, tác vụ phát hành chuyển vé từ PENDING/RETRYING
   sang READY; danh sách vé của chính đơn mới trả đủ vé theo ghế. Vé có thể cần chờ
   tác vụ nền sau khi thanh toán thành công.

Gateway báo thu thành công hoặc backend ACK `00`/`02` chưa tự chứng minh đã cấp vé.
Kiểm tra trạng thái booking và vé qua backend. Với đơn đã EXPIRED, thu tiền đến muộn
đi vào đối soát/duyệt hoàn tiền, không mở lại ghế hoặc tự cấp vé. Signed status query
cũng có thể giúp backend đối soát; riêng việc thấy vé chưa chứng minh ngrok đã giao
webhook nếu chưa đối chiếu delivery diagnostics.

## Thử các kịch bản trên điện thoại

Dùng [checklist 7 kịch bản](payment-simulation-checklist.md) để đối chiếu kết quả
backend, tái lập kiểm thử và ghi nghiệm thu public theo từng reference.

Mở mục thu gọn **Kịch bản mô phỏng** trên trang xác nhận. Chọn một kịch bản rồi
bấm nút thanh toán; mỗi giao dịch chỉ nhận lần xác nhận đầu tiên, tải lại không
xếp thêm callback. Muốn thử kịch bản khác, tạo booking thử mới còn hạn.

| Kịch bản | Kết quả gateway |
| --- | --- |
| Thành công (mặc định) | Gửi thành công ngay |
| Thất bại | Gửi kết quả từ chối, không cấp vé từ kết quả này |
| Không phản hồi | Không gửi callback, giữ pending để thử hết hạn/đối soát |
| Thanh toán chậm | Chờ 1–86.400 giây do người thử nhập rồi gửi thành công |
| Thành công sau khi hết hạn | Xác nhận khi còn hạn; Worker tự xếp kết quả sau hạn lưu trên máy chủ ít nhất 5 giây |
| Callback trùng lặp | Hai callback thành công giống nhau để kiểm tra idempotency |
| Kết quả xung đột | Thành công rồi thất bại sau 1 giây; kết quả truy vấn gateway giữ thành công để đối soát |

Chọn một mục chỉ thay thiết lập trên trang điện thoại, không thanh toán ngay.
Máy tính tự cập nhật kết quả qua polling. Kịch bản thu muộn kiểm tra luồng đối soát/
hoàn tiền; không cho phép bắt đầu xác nhận sau khi phiên đã hết hạn.

## Khi chưa thấy vé

| Hiện tượng | Kiểm tra/hành động |
| --- | --- |
| Local `/ready` lỗi | PostgreSQL, `DATABASE_URL`, backend; sửa local trước |
| Local tốt, ngrok lỗi | Agent đang chạy, đúng port, HTTPS URL thực tế và phản hồi `ERR_NGROK` |
| Gateway ghi nhận, chưa có ACK | Binding URL đã deploy, ngrok, backend log và diagnostics `/events` |
| HTTP 200 nhưng ACK 97 | Secret Worker/backend và canonical signature; không tắt xác minh |
| ACK 01 hoặc 04 | Reference chưa có hoặc số tiền không khớp; đối chiếu đúng payment |
| ACK 99 | Backend chưa lưu được; kiểm tra DB/log, callback sẽ retry |
| HTTP redirect hoặc HTML | Dùng HTTPS URL cuối cùng, đúng webhook path; Worker không follow redirect |
| Booking SUCCESS, vé chưa READY | Tác vụ cấp vé, outbox và trạng thái issuance; không tạo payment khác |
| Booking EXPIRED | Tạo booking thử mới; khoản thu muộn giữ luồng đối soát/hoàn tiền hiện có |

Từ repo root, với hai biến gateway đã đặt trong terminal:

```sh
python scripts/verify_mock_gateway.py events --ref REFERENCE
```

Đối chiếu `attempts`, `lastHttpStatus`, `lastAck`, `lastError`, `delivered`.
ACK `00`/`02` kết thúc delivery; lỗi tiếp tục retry theo gateway. Dùng `wrangler tail`
trong thư mục gateway để xem lỗi runtime. Các kịch bản fail/timeout/late/duplicate/
conflict dùng mục **Kịch bản mô phỏng** trên trang xác nhận sau khi quét QR,
hoặc [công cụ ký API](../../mock-payment-gateway/README.md#exercise-and-replay),
với booking thử riêng. Trang QR trên máy tính không có bộ chọn kịch bản. Replay chỉ dùng khi
đã xác định cần thử lại callback đã lưu, không dùng để tạo lại khoản thu.

## Bằng chứng và giới hạn

- Cập nhật bộ chọn trên điện thoại ngày 07/12/2026: đã deploy version
  `f7e336fd-8348-437f-8917-556112b74ca1` với Durable Objects `immediate` và ngrok
  webhook binding. Unit 17/17, browser source/bundle thử đủ 7 kịch bản, workerd
  outbound webhook và public UI probe PASS. Probe public chỉ tạo fixture riêng
  chưa submit, không gửi webhook; không thay thế nghiệm thu booking thật qua ngrok.
- PASS lượt cập nhật tài liệu: `python docs/api/validate_contract.py` (66 operations,
  84 schemas, 505 examples, 20 UC/90 alternative flows); kiểm tra 221 đích liên kết
  tương đối trên 29 tệp tài liệu và `git diff --check`.
- PASS lịch sử: bản checkout QR-only đã deploy ngày 07/12/2026, version
  `f5a8f1f8-6bad-4869-9992-6780e6de592a`; unit 16/16, browser smoke và public UI probe.
  Xem [bàn giao checkout](gateway-checkout-handoff.md). Đây không phải khẳng định
  version đó vẫn là deployment mới nhất sau những thay đổi cấu hình tiếp theo.
- Cấu hình repo hiện dùng ngrok thay cloudflared. Chưa có biên bản nghiệm thu
  ngrok mới kèm booking/payment reference và delivery log trong lượt cập nhật này.
- NOT RUN trong các lượt cập nhật này: bộ nghiệm thu đủ 7 kịch bản end-to-end trên
  booking mới qua ngrok, đối chiếu delivery ACK public, cấp vé và hoàn tiền public.
- Khi chạy nghiệm thu, ghi thời gian Asia/Saigon, Worker version, ngrok origin,
  booking/payment reference, ACK/delivered và số vé READY; không ghi secret hoặc
  signed session link đang hoạt động vào tài liệu.
