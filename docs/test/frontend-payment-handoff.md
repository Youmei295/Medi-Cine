# Bàn giao frontend thanh toán — UC04

Cấu hình ở thời điểm bàn giao: Cloudflare Worker phục vụ QR-only checkout; ngrok đưa webhook
về backend local. Không còn nhập thẻ. Trang xác nhận trên điện thoại có mục thu gọn
**Kịch bản mô phỏng**; trang QR trên máy tính chỉ hiển thị mã và theo dõi kết quả. Xem
[runbook vận hành](payment-worker-ngrok.md), gồm đổi URL ngrok và kiểm tra cấp vé,
cùng [checklist 7 kịch bản](payment-simulation-checklist.md) để chạy demo và ghi kết quả.

## Bổ sung ngày 07/12/2026 — quay lại đơn từ gateway

Thay nút kiểm tra thủ công tại gateway bằng **Quay lại Medi-Cine để xem vé**.
Chỉ đóng checkout sau khi người dùng bấm. `paymentCheckoutWindow.ts` gắn URL đơn
vào fragment và mở bridge postMessage với đúng origin/window/nonce; giữ `opener=null`.
Trang đơn đọc lại backend khi nhận yêu cầu quay lại, không tin kết quả từ gateway.
Bridge tiếp tục sống khi PaymentCheckout unmount sau SUCCESS, để nút vẫn quay về được.
Nút mở checkout có sẵn cũng dùng cùng cơ chế; link thủ công giữ noopener/noreferrer.

PASS 14/14 browser checks trên Chrome headless (`PLAYWRIGHT_CHANNEL=chrome npm run
test:payment`): thêm hai ca checkout mới/READY có sẵn, dùng HTML/script gateway thật
với API fixture; popup không tự đóng khi nhận success, bấm quay lại mới đóng và tab
gốc vẫn đúng booking với nút vé. `npm run build` và `npm run lint` PASS.
Các trường hợp fallback URL không hợp lệ, mất tab gốc và điện thoại bị chặn đóng
được kiểm tra trong gateway browser smoke; xem [bàn giao gateway](gateway-checkout-handoff.md).

Ảnh: [Nút quay lại trên kết quả thanh toán](assets/gateway-checkout-return.png).

## Phạm vi và kết quả

Ngày 06/12/2026: nối màn hình `/bookings/{bookingId}` với mock payment adapter
hiện có. Không thay đổi HTTP contract, backend state machine, migration hay code
Worker trong lượt thay đổi frontend này.

- Nút **Thanh toán giả lập** gọi `initiatePayment` bằng phiên Customer, JSON `{}`
  và Idempotency-Key. Chặn click lặp trong khi đang gửi.
- Mở tab chờ ngay trong click để tránh popup bị chặn sau khi chờ API. Khi phiên
  READY, chuyển tab tới checkout URL do backend trả về; tách `opener`. Có link
  `noopener noreferrer` để mở thủ công nếu popup bị chặn hoặc khách muốn mở lại.
- Payment READY có sẵn được đọc và dùng lại, không gửi thêm lệnh khởi tạo.
  Lỗi mạng giữ nguyên request key cho retry chính xác. Một phản hồi 202 hoàn tất
  lần thử HTTP; lần bấm thử lại dùng key mới để backend chuẩn bị lại session trên
  cùng logical payment/reference, tránh replay mãi response 202 trong retry cache.
- Pending booking/payment được đọc lại sau mỗi lần đọc hoàn tất (3 giây) và khi
  quay lại tab đơn. Không dùng chữ Success ở provider, query string hay redirect
  để xác nhận thanh toán. Lỗi đọc nền giữ dữ liệu gần nhất kèm cảnh báo.
- Backend xác nhận SUCCESS thì màn hình có **Xem vé điện tử**. Màn hình vé hiện
  có tiếp tục xử lý phát hành đang chờ và lấy QR khi sẵn sàng.
- FAILED/EXPIRED kết thúc checkout. Thu muộn trên booking EXPIRED hiển thị thông
  báo đối soát, không tạo vé hoặc tự hứa hoàn tiền. Hạn thanh toán theo giờ server.
- Chỉ mở URL HTTPS hoặc HTTP loopback, không có credential trong URL. Không có
  webhook secret hoặc access token trong checkout URL do frontend tạo.

## Tệp thay đổi

| Tệp | Nội dung |
| --- | --- |
| `src/frontend/src/components/PaymentCheckout.tsx` | Initiate/read payment, session reuse, retry key, tab chờ và trạng thái lỗi. |
| `src/frontend/src/pages/BookingPendingPage.tsx` | Gắn nút, polling sau đọc/focus, giữ state khi lỗi đọc nền và thông báo thu muộn. |
| `src/frontend/src/api/reservations.ts` | Client `initiatePayment` và `getPayment`, dùng auth/client hiện có. |
| `src/frontend/src/types/api.ts` | Payment DTO theo backend/OpenAPI. |
| `src/frontend/tests/payment.spec.ts` | 12 acceptance checks trong Chromium với API fixture. |
| `src/frontend/playwright.config.ts` | Vite riêng trên cổng 5179, auth thật ở tầng client và HTTP fixture trong browser test. |
| `src/frontend/package.json`, `package-lock.json`, `.gitignore` | Playwright dev dependency, lệnh test và loại runtime artifact khỏi Git. |
| `docs/api/API_GUIDE.md`, `STATE_AND_EVENTS.md`, `CONTRACT_SCENARIOS.md` | Đồng bộ browser continuation và retry 202; giữ operation ID/path. |
| `README.md`, `DESIGN.md`, `mock-payment-gateway/README.md` | Hướng dẫn dùng nút và giao diện hoạt động. |
| `docs/test/mock-gateway-handoff.md`, `.agents/context/project.md` | Bỏ mô tả nút vẫn disabled, trỏ tới bằng chứng frontend. |
| `docs/test/assets/frontend-payment/` | Ảnh desktop pending/success và mobile. |

## Bằng chứng kiểm tra

Môi trường: Windows, Node 24.15.0, Playwright 1.65.2, Chromium headless,
React/Vite theo package-lock. Các ca dưới đây dùng API giả lập trong browser:
không gửi giao dịch mới tới database hoặc Worker công khai của người dùng.

| Lệnh / kịch bản | Kết quả | Bằng chứng |
| --- | --- | --- |
| `npm run test:payment` trong frontend | **PASS 12/12** | Khởi tạo với auth/key; dùng lại READY; retry 202 với key mới; lỗi mạng dùng cùng key; popup blocked; read outage vẫn PENDING; polling cập nhật FAILED; late collection giữ EXPIRED; foreign booking bị chặn; mobile không tràn; URL không an toàn không thành link; hết hạn trong lúc initiate đóng tab chờ. |
| SC-U04-B01–B04 / browser continuation | **PASS (UI fixture)** | Một click mở checkout; chữ Success tại gateway không mở vé khi backend PENDING; khi backend chuyển SUCCESS, quay về tab hoặc polling hiển thị nút vé. |
| SC-U04-A01–A05 / UI branches | **PASS (UI fixture)** | Không đồng nhất lỗi mạng với FAILED, không tự mở lại EXPIRED, không tạo lệnh mới khi có READY, bảo toàn logical booking khi retry. |
| `npm run build` | **PASS** | TypeScript và Vite production build. |
| `npm run lint` | **PASS** | Oxlint không báo lỗi. |
| `python docs/api/validate_contract.py` từ root | **PASS** | Hợp đồng và liên kết tài liệu sau cập nhật. |
| `git diff --check` | **PASS** | Không có lỗi whitespace. |
| Full backend Cargo / Worker tests trong lượt frontend | **NOT RUN** | Không sửa Rust/Worker/schema trong lượt này. Kết quả 147 Rust / 10 Worker / 3 Python thuộc [lượt adapter](mock-gateway-handoff.md). |
| Browser thật → Worker public → tunnel → backend | **NOT RUN trong lượt này** | Cần thử với cấu hình vận hành của người dùng; không dùng UI fixture để tuyên bố end-to-end public đã pass. |

Chạy lại browser checks:

```sh
cd src/frontend
npm ci
npx playwright install chromium
npm run test:payment
```

Test tự chạy Vite cổng 5179 và chặn các API bằng fixture; không cần PostgreSQL.

## Ảnh giao diện đã kiểm tra

Desktop, đang chờ thanh toán:

![Pending desktop](assets/frontend-payment/payment-pending-desktop.png)

Desktop, backend xác nhận thành công và đang phát hành vé:

![Success desktop](assets/frontend-payment/payment-success-desktop.png)

Mobile 390 px:

![Pending mobile](assets/frontend-payment/payment-pending-mobile.png)

## Việc tiếp theo — thử trên môi trường đang chạy

1. Giữ PostgreSQL/backend và ngrok đang chuyển tiếp đúng cổng backend, `/ready` trả 200.
   Backend đọc đúng Worker URL và cùng webhook secret với Worker.
2. Nếu vừa cài dependency hoặc chưa chạy frontend, dùng `npm ci` và `npm run dev`
   trong `src/frontend`. Với Vite đang chạy, tải lại trang.
3. Đăng nhập Customer thật, chọn ghế và tạo một booking PENDING còn hạn.
4. Bấm **Thanh toán giả lập**. Tab mới phải mở checkout trên Worker đã cấu hình.
5. Checkout chỉ hiện QR: quét bằng camera và xác nhận trên điện thoại, hoặc chọn
   **Tiếp tục trên thiết bị này**. Quay lại tab đơn, chờ backend xác nhận rồi bấm
   **Xem vé điện tử**. Nếu webhook chậm, giữ thông báo chờ và kiểm tra `wrangler tail`.
6. Thử Fail/Timeout/Late/Conflict bằng bộ chọn trên trang xác nhận điện thoại
   hoặc công cụ API ký trong runbook, dùng booking thử riêng; không suy diễn kết
   quả chỉ từ trang provider. Nếu popup bị chặn, dùng link mở checkout thủ công.

Lượt thay đổi này chỉ sửa frontend/tài liệu; khi dùng Vite local, cập nhật frontend
là đủ để thấy nút mới. Public end-to-end vẫn phụ thuộc Worker secret và tunnel.
