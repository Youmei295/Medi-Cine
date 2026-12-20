# UC04 · Thanh toán qua MOCK_GATEWAY

Bổ sung giao diện mô phỏng 07/12/2026: sau khi quét QR hoặc tiếp tục trên cùng
thiết bị, mở **Kịch bản mô phỏng** để chọn 1 trong 7 kết quả rồi bấm xác nhận.
Trang máy tính vẫn chỉ QR; mỗi kịch bản dùng booking mới. Xem
[checklist kết quả và bằng chứng](payment-simulation-checklist.md). Bộ kiểm thử
local/bundle đã qua; nghiệm thu đủ 7 case trên booking thật qua ngrok còn NOT RUN.

Cấu hình demo tại lần bàn giao 07/12/2026: checkout chỉ QR trên Cloudflare Worker,
webhook ký HMAC qua ngrok tới Rust backend local. Xem
[hướng dẫn vận hành và kiểm tra](payment-worker-ngrok.md). Các kết quả bên dưới
được giữ theo phạm vi kiểm thử tại thời điểm bàn giao.

## Phạm vi triển khai

UC04 thuộc checkpoint BE-05 Sprint 5. Tham chiếu [hướng dẫn API](../api/API_GUIDE.md#initiatepayment), [trạng thái và sự kiện](../api/STATE_AND_EVENTS.md), [kịch bản](../api/CONTRACT_SCENARIOS.md) và [Q-01](../api/DECISIONS.md#approved-behavior-and-implementation-follow-up).

- Nối `initiatePayment`, `getPayment`, `getAdminPayment` và `receivePaymentWebhook`. Commit một payment và mã tham chiếu trước khi tạo checkout. Xác minh HMAC, merchant, tham chiếu và số tiền IPN trước khi lưu bằng chứng. Callback xung đột phải lưu bằng chứng và xếp việc đối soát trước ACK. Browser return phục vụ hiển thị trạng thái.
- Khi thanh toán thắng kiểm tra deadline và quyền sở hữu ghế, ghi booking/payment `SUCCESS`, ghế `SOLD` và `EVT-PAYMENT-CONFIRMED` cùng giao dịch. Dùng ledger `payment_domain_events` từ migration 017 và enqueue cho trình phát hành vé hiện có qua `outbox_events`. Test phải đọc sự kiện từ kết nối PostgreSQL độc lập sau ACK và đối chiếu envelope, `paymentId` và `bookingId`. Kiểm tra thêm rollback khi ghi event lỗi.

## Ranh giới và cấu hình

Payment mới lưu merchant để IPN đối chiếu với đúng lần khởi tạo. Migration `021` lưu thời điểm tạo giao dịch để phục vụ gateway status query. Luồng đối soát gateway status query và bước duyệt refund được nối nội bộ.

Backend chạy worker phát hành vé từ `EVT-PAYMENT-CONFIRMED`. Thử lại cùng sự kiện sử dụng các vé đã lưu và chỉ ghi một sự kiện `EVT-TICKETS-ISSUED`. gateway status query giữ việc đối soát thanh toán đang chờ trong hàng đợi tới khi có kết quả cuối cùng có chữ ký.

Migration `022` bổ sung dấu vết gửi và đối soát refund. Worker chỉ gửi hoàn tiền toàn phần đã được duyệt bằng `REFUND_APPROVE`, dùng UUID của intent làm mã yêu cầu ổn định và lưu dấu bắt đầu trước khi gửi. Timeout, lỗi kết nối hoặc phản hồi chưa xác định giữ refund ở `PENDING`. Worker định kỳ gọi gateway status query và cập nhật `REFUNDED` khi bằng chứng có chữ ký xác định đúng giao dịch hoàn tiền. Kết quả của giao dịch thu tiền gốc để nguyên refund ở `PENDING`. Các trường `provider_submission_started_at`, `provider_check_at` và `provider_error` cho phép nhóm vận hành tìm các ca cần kiểm tra với MOCK_GATEWAY.

Triển khai migration `022` trước backend mới. Migration bổ sung cột và chỉ mục, giữ nguyên dữ liệu refund đã có. Nếu cần quay về backend cũ, giữ các cột dấu vết để bản mới có thể tiếp tục đối soát sau khi chạy lại.

## Phê duyệt hoàn tiền bằng lệnh nội bộ

Trên máy vận hành, trỏ `DATABASE_URL` đến database của backend. Tra UUID của khoản hoàn đang chờ duyệt và kiểm tra số tiền trước khi phê duyệt.

```sql
SELECT r.public_id AS refund_id, p.public_id AS payment_id, r.amount, r.reason
FROM refunds r JOIN payments p ON p.id = r.payment_id
WHERE r.status = 'AWAITING_APPROVAL'
ORDER BY r.id;
```

Đăng nhập bằng tài khoản Admin đã được cấp `REFUND_APPROVE`. Nhập `accessToken` của phiên vào lời nhắc để truyền qua stdin. PowerShell 7 che token khi nhập.

```powershell
$backendExe = Join-Path $PWD 'backend/target/debug/medi-cine-backend.exe'
$refundId = Read-Host 'Refund UUID'
$refundSessionToken = Read-Host 'Admin access token' -MaskInput
try {
    $refundSessionToken | & $backendExe approve-refund $refundId
} finally {
    Remove-Variable refundSessionToken
}
```

Lệnh tái sử dụng xác minh phiên đăng nhập, kiểm quyền và ghi audit hiện có. Thành công in trạng thái `PENDING` và đưa khoản hoàn vào hàng đợi. Backend đang chạy thực hiện bước gửi MOCK_GATEWAY sau đó. Phiên không hợp lệ, thiếu quyền hoặc khoản hoàn đã xử lý trả mã thoát khác 0.

Nhóm vận hành có thể tra các ca đã bắt đầu gửi và còn chờ bằng truy vấn đọc sau. Refund ID và mã tham chiếu thanh toán dùng để trao đổi với MOCK_GATEWAY. Có thể tra trạng thái tài chính từ `getAdminPayment` bằng payment ID.

```sql
SELECT r.public_id AS refund_id, p.public_id AS payment_id, p.transaction_ref,
       r.provider_submission_started_at, r.provider_check_at, r.provider_error
FROM refunds r JOIN payments p ON p.id = r.payment_id
WHERE r.status = 'PENDING' AND r.provider_submission_started_at IS NOT NULL
ORDER BY r.provider_submission_started_at;
```

Kiểm thử tích hợp vẫn dùng `PaymentProvider::simulation()` với account và secret tổng hợp.
Fixture HTTP được đổi tên `local_gateway_fixture()` và dùng HMAC-SHA256, số tiền nguyên VND.
Hướng dẫn cấu hình provider và báo cáo test mới nằm trong
[bàn giao mock gateway](mock-gateway-handoff.md) và [hướng dẫn Worker](../../mock-payment-gateway/README.md).
Các kết quả kiểm thử trước đây thuộc phiên bản cũ; không được xem là bằng chứng
Worker công khai đã được triển khai.
