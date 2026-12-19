# Bàn giao giao diện thanh toán QR — UC04

Tài liệu này ghi lại lần triển khai checkout trên Cloudflare Worker.
Xem [hướng dẫn checkout hiện tại](../../mock-payment-gateway/README.md).

## Bổ sung — chọn kịch bản trên trang xác nhận QR

- Trang điện thoại có mục thu gọn **Kịch bản mô phỏng**, gồm success/fail/timeout/
  delay/late/duplicate/conflict; mặc định success, vẫn cần bấm thanh toán.
- Máy tính chỉ hiển thị QR. Không khôi phục nhập thẻ hoặc bộ chọn phương thức.
- Delay kiểm tra số giây nguyên 1–86.400 trước khi gửi. Late do Worker tính từ
  expiresAt đã lưu, gửi sau hạn ít nhất 5 giây; xác nhận sau hạn vẫn bị chặn.
- Session, chữ ký, webhook qua ngrok, polling và chống submit trùng giữ nguyên.
  Luồng lỗi đầu vào được bao bởi handler lỗi của Worker.
- PASS: unit 17/17; browser smoke từ source và bundle Wrangler thử đủ 7 preset,
  validation delay, late tính theo expiry và retry/reload không nhân callback.
  Workerd thật kiểm tra outbound HMAC/ACK 200 và không follow redirect 302.
  Validator API và `git diff --check` PASS.
- Đã deploy ngày 07/12/2026 version `f7e336fd-8348-437f-8917-556112b74ca1`,
  Durable Objects `immediate`, webhook binding ngrok. Probe public PASS: máy tính
  chỉ QR, điện thoại có đủ 7 lựa chọn; fixture riêng vẫn pending/unsubmitted,
  không xác nhận hoặc gửi webhook public. Chưa chạy đủ 7 case trên booking thật qua ngrok.
- Ảnh đã kiểm tra: [bộ chọn trên điện thoại](assets/gateway-checkout-scenarios.png).
- Hướng dẫn chạy từng case, kết quả backend và mẫu ghi nghiệm thu:
  [checklist 7 kịch bản](payment-simulation-checklist.md).

Vận hành hiện tại: Worker public + ngrok HTTPS tới backend local, QR-only checkout.
Xem [runbook](payment-worker-ngrok.md). Các ghi nhận tunnel, ảnh thẻ và số liệu
kiểm thử trong phần lịch sử bên dưới mô tả đúng phiên bản cũ, không phải hướng dẫn hiện hành.

## Lịch sử ngày 07/12/2026 — bản chỉ QR trước khi thêm bộ chọn điện thoại

- Bỏ bộ chọn phương thức, chọn ngân hàng, biểu mẫu thẻ, điền mẫu và toàn bộ
  mã trình duyệt/CSS liên quan. QR hiển thị ngay khi mở checkout; giữ nút tiếp tục
  trên cùng thiết bị, xác nhận điện thoại, polling và quay lại Medi-Cine.
- Bỏ thiết lập mô phỏng dành riêng cho thẻ trên trang máy tính. Công cụ API vẫn
  hỗ trợ các kịch bản lỗi/chậm/trùng; xác nhận từ giao diện mặc định thành công.
- PASS: `npm test` 16/16; `node scripts/checkout-browser-smoke.js` kiểm tra giải mã
  QR, điện thoại xác nhận, desktop nhận ACK, cùng thiết bị, retry/reload, lỗi,
  timeout, hết hạn và quay lại đơn. Không lỗi JS hoặc tràn ngang ở 1440/390/375 px.
- PASS: Wrangler dry-run; đã deploy version `f5a8f1f8-6bad-4869-9992-6780e6de592a`
  với 100% traffic và Durable Object code update `immediate`.
- PASS: probe checkout public xác nhận QR hiện ngay và không còn phần nhập thẻ.
  Dùng fixture gateway riêng hết hạn sau 60 giây, trạng thái PENDING/unsubmitted;
  không xác nhận, không gửi webhook và không tạo booking/ticket backend.
- Ảnh hiện tại: [desktop QR](assets/gateway-checkout-desktop.png),
  [QR trên mobile](assets/gateway-checkout-qr-mobile.png),
  [điện thoại xác nhận](assets/gateway-checkout-phone.png).

Các mục bên dưới ghi lại lịch sử triển khai trước khi bỏ phương thức thẻ.

## Bổ sung — nút quay lại đơn và đóng checkout

- Đổi nút `refresh-status` thành `return-to-booking`. Polling vẫn tự động khi đang
  chờ; không tự đóng trang khi nhận success. Chỉ xử lý quay về/đóng khi bấm nút.
- Desktop dùng bridge từ frontend để focus đúng tab và đọc lại booking. Nếu tab gốc
  đã đóng/không có bridge, chuyển cùng tab sang URL booking thuộc origin được phép.
- QR trên điện thoại không nhận localhost return URL của máy tính. Nút hoàn tất thử
  đóng trang; nếu trình duyệt chặn thì hiển thị hướng dẫn đóng tab thủ công.
- Cho phép loopback mặc định; origin frontend khác cần `CHECKOUT_RETURN_ORIGINS`.
  Validate URL, source window, exact origin và nonce; không nhận trạng thái thanh toán
  từ URL/message. Không đổi webhook/backend, secret, dữ liệu booking hoặc ticket.
- PASS: frontend 14/14 browser checks, gateway 16/16 unit checks, build/lint,
  gateway browser smoke (QR, return fallback hợp lệ, chặn origin lạ, blocked close),
  Worker dry-run. Ảnh [nút quay lại](assets/gateway-checkout-return.png).
- Đã deploy Worker version `4279f262-20cd-405a-b526-4b3f91f003fb` với cập nhật
  Durable Object immediate. GET checkout public đã xác nhận nút mới, bridge có mặt
  và không còn nút refresh cũ; không tạo/thay đổi giao dịch khi probe.

## Mục tiêu và phạm vi

Thay trang HTML mặc định của mock gateway bằng checkout thống nhất frontend:
palette house/wall/lamp, font Be Vietnam Pro/Commissioner, bo góc và focus tương ứng
`src/frontend/src/index.css`. Không thay contract backend, cơ chế xác minh webhook,
chính sách hết hạn, cấp vé hay duyệt hoàn tiền. Không deploy public trong công việc này.

Tiêu chí chấp nhận:

- [x] Thẻ: chọn một trong sáu ngân hàng, nhập thẻ mẫu/tên/ngày hết hạn, kiểm tra lỗi,
  điền mẫu nhanh; số tiền lấy từ bản ghi gateway và không thể sửa.
- [x] Không gửi/lưu dữ liệu nhập thẻ, không yêu cầu CVV hoặc OTP thật.
- [x] QR thực sự giải mã được sang trang giao dịch điện thoại; quét không thanh toán,
  người dùng phải nhấn xác nhận. Máy tính tự nhận kết quả qua polling.
- [x] Session có HMAC, gắn đúng giao dịch/thời hạn, không dùng được cho công cụ quản trị.
- [x] Xác nhận hết hạn bị chặn; xác nhận đồng thời/retry/reload chỉ tạo một batch.
- [x] Phân biệt xếp lịch, kết quả gateway và ACK của backend; trạng thái vé đọc ở Medi-Cine.
- [x] Hiển thị desktop/mobile, QR, lỗi biểu mẫu, hết hạn, thất bại và trạng thái chờ.

## Triển khai

- `mock-payment-gateway/src/checkout.js`: HTML và CSS; SVG QR sinh tại gateway bằng
  dependency `qrcode-generator`, không gọi dịch vụ QR bên ngoài.
- `mock-payment-gateway/src/checkout-client.js`: mã trình duyệt giữ dưới dạng source
  string để Wrangler không chèn helper của Worker vào script trên trang.
- `mock-payment-gateway/src/worker.js`: các route nội bộ `/checkout/mobile`,
  `/checkout/status`, `/checkout/confirm`; kiểm tra purpose/signature/expiry,
  lưu submission và batch event cùng một lần ghi dưới Durable Object concurrency lock.
- `CHECKOUT_PUBLIC_ORIGIN` tùy chọn cho QR trỏ IP LAN trong khi backend tiếp tục
  gọi gateway qua localhost. Không cần đổi adapter backend hay constraint checkout URL.
- Các tình huống success/fail/timeout/duplicate/late/delay/conflict nằm trong mục
  thu gọn. Điện thoại mặc định success; thẻ dùng cấu hình trên trang máy tính.

Ánh xạ: SC-U04-B01–B04, SC-U04-A01–A05 và SC-X-GATEWAY-VERIFY.
Chỉ API nội bộ gateway được bổ sung; operation ID và OpenAPI Medi-Cine giữ nguyên.

## Bằng chứng kiểm tra

Môi trường ngày 07/12/2026: Windows, Node 24.15.0, Wrangler 4.171.0,
Chrome headless qua Playwright hiện có trong frontend. Dùng secret test riêng,
không thay `.env`, `.dev.vars` hay cấu hình webhook đang dùng của người dùng.

| Lệnh/kịch bản | Kết quả | Bằng chứng/phạm vi |
| --- | --- | --- |
| `npm test` trong gateway | PASS 15/15 | Signing, session purpose, QR read-only, đồng thời/restart/retry, tách outcome/ACK, hết hạn, timeout/delay, LAN origin; giữ các kiểm thử provider/refund cũ. |
| `node scripts/checkout-browser-smoke.js` trong gateway | PASS | Server HTTP fixture và trình duyệt thật; giải mã SVG QR bằng jsQR, điện thoại xác nhận và desktop cập nhật ACK, reload không nhân đôi, không gửi thông tin thẻ, validation/fail/timeout/expiry. Không tràn ngang ở 1440 px, 390 px, 375 px. |
| `node scripts/runtime-smoke.js` với `MOCK_GATEWAY_BROWSER_CHECK=1` | PASS | Wrangler local riêng trên cổng 8791, Durable Object/alarm thật; initiate/query/refund, hai confirm đồng thời chỉ một event, trình duyệt chạy script đã bundle, chuyển QR sang trang điện thoại và desktop nhận gateway outcome. |
| `wrangler deploy --dry-run` | PASS | Bundle và binding hợp lệ, không upload/deploy. |
| `python docs/api/validate_contract.py` | PASS | 66 operations, 84 schemas, 505 examples, 20 UC/90 alternative flows. |
| `git diff --check` | PASS | Không lỗi whitespace. |
| PostgreSQL/backend đầy đủ + điện thoại vật lý + webhook public | NOT RUN | Không thay Rust/SQL hoặc triển khai public; browser fixture xác nhận ACK giả lập, runtime riêng để webhook trống và giữ queue. Không suy ra cấp vé thật từ những kiểm thử này. |

Ảnh đã kiểm tra trực quan:

- [Desktop thẻ](assets/gateway-checkout-desktop.png)
- [Desktop QR](assets/gateway-checkout-qr.png)
- [Điện thoại xác nhận](assets/gateway-checkout-phone.png)
- [Thẻ trên mobile](assets/gateway-checkout-card-mobile.png)
- [Kết quả](assets/gateway-checkout-result.png)

## Sử dụng phiên bản hiện tại

QR-only checkout đã deploy public; không cần chạy gateway local hoặc đặt IP LAN
để quét điện thoại. Giữ ngrok/backend/PostgreSQL chạy và cập nhật Worker binding
khi ngrok URL thay đổi, theo [runbook](payment-worker-ngrok.md). Local/LAN vẫn là
phương án phát triển riêng trong [README gateway](../../mock-payment-gateway/README.md).
Session là bearer link: ai có link trong thời hạn có thể xác nhận giao dịch mô phỏng đó.

## Chẩn đoán webhook public ngày 07/12/2026

Đọc sự kiện của giao dịch người dùng cung cấp: có payload thành công, số tiền
80.000 VND, `delivered=false`, `lastAck=unreachable`; alarm vẫn cập nhật thời điểm retry.
`/health` và `/ready` local/qua tunnel đều 200. GET route webhook trả 405/Allow POST;
POST payload rỗng không có giao dịch trả ACK 97 đúng dự kiến ở cả local/tunnel.
Binding `BACKEND_WEBHOOK_URL` của version public đang chạy khớp cấu hình local.
Các probe này không replay callback thật hoặc sửa trạng thái payment/booking.

Chưa xác định được HTTP/exception từ chính Worker vì bản cũ gộp lỗi fetch và
JSON parsing thành `unreachable`. Đã bổ sung diagnostics được bảo vệ bởi chữ ký
trên `/events`: thời điểm/số lần gửi, HTTP status, phân loại lỗi và tối đa 240 ký tự
phản hồi lỗi. Không đưa các trường này ra trang checkout. Xóa lỗi cũ khi nhận ACK tốt.

Kiểm tra bổ sung: `npm test` PASS 16/16; `wrangler deploy --dry-run` PASS.
Ca mới thử non-JSON 403, ACK 97, ACK thiếu field, timeout, lỗi mạng và phục hồi 200/00.
Diagnostics đã được người dùng cho phép và deploy thành công lên version
`93f72c3d-4fea-426e-af99-97b4649aad32`. Lần retry tự động sau đó cho lỗi chính xác:
`Invalid redirect value. Use "follow" or "manual". To use "error", enable the fetch_redirect_error compatibility flag.`

Nguyên nhân là Worker ghim compatibility date 2026-12-06, chưa bật hỗ trợ
`fetch(..., redirect: "error")`. Lỗi xảy ra trước outbound request, không phải secret,
không phải URL tunnel sai. Xem [Cloudflare fetch redirect](https://developers.cloudflare.com/workers/runtime-apis/fetch/).

Đã chuẩn bị bản sửa local dùng `redirect: "manual"`: giữ việc không chuyển signed
webhook sang URL redirect, nhưng tương thích runtime đang dùng. Test mới
`node scripts/runtime-webhook-smoke.js` dùng workerd thật và backend HTTP test riêng:
ACK 200/00 hoàn tất delivery; 302 không được follow, callback tiếp tục trong queue.
PASS. Các smoke trước đó dùng callback offline queue nên không kiểm tra outbound fetch;
test mới lấp khoảng trống này.

Người dùng đã cho phép deploy bản sửa. Version public:
`e9aad930-ee16-4ca7-8550-f03d9afc54d5`. Durable Object đang hoạt động ban đầu vẫn
chạy code cũ do Cloudflare mặc định hoãn cập nhật tối đa 300 giây; đã áp dụng ngay
cùng version bằng `wrangler versions deploy ...@100% --durable-objects-code-update-mode immediate --yes`.
Xem [Cloudflare code update strategy](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/).

Lần retry tự động lúc 17:42:36 ngày 07/12/2026 (Asia/Saigon): HTTP 200, ACK 00,
`delivered=true`; không replay thủ công và không tạo giao dịch mới.
Đối chiếu database trong transaction READ ONLY: provider outcome SUCCESS,
verification VERIFIED, booking/payment EXPIRED, refund AWAITING_APPROVAL,
ticket issuance NOT_REQUESTED. Đơn đã hết hạn lúc 17:35:40, trước khi webhook được
giao thành công, nên không mở lại ghế/cấp vé. Cần dùng một đơn mới để thử thanh toán
trong hạn; khoản thu mô phỏng cũ đi qua luồng duyệt hoàn tiền hiện có.
