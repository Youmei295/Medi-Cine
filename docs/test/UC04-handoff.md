# UC04 · Thanh toán qua VNPAY

## Phạm vi triển khai

UC04 thuộc checkpoint BE-05 Sprint 5. Tham chiếu [hướng dẫn API](../api/API_GUIDE.md#initiatepayment), [trạng thái và sự kiện](../api/STATE_AND_EVENTS.md), [kịch bản](../api/CONTRACT_SCENARIOS.md) và [Q-01](../api/DECISIONS.md#approved-behavior-and-implementation-follow-up).

- Nối `initiatePayment`, `getPayment`, `getAdminPayment` và `receivePaymentWebhook`. Commit một payment và mã tham chiếu trước khi tạo checkout. Xác minh HMAC, merchant, tham chiếu và số tiền IPN trước khi lưu bằng chứng. Callback xung đột phải lưu bằng chứng và xếp việc đối soát trước ACK. Browser return phục vụ hiển thị trạng thái.
- Khi thanh toán thắng kiểm tra deadline và quyền sở hữu ghế, ghi booking/payment `SUCCESS`, ghế `SOLD` và `EVT-PAYMENT-CONFIRMED` cùng giao dịch. Dùng ledger `payment_domain_events` từ migration 017 và enqueue cho trình phát hành vé hiện có qua `outbox_events`. Test phải đọc sự kiện từ kết nối PostgreSQL độc lập sau ACK và đối chiếu envelope, `paymentId` và `bookingId`. Kiểm tra thêm rollback khi ghi event lỗi.

## Ranh giới và cấu hình

Payment mới lưu merchant để IPN đối chiếu với đúng lần khởi tạo. Migration `021` lưu thời điểm tạo giao dịch để phục vụ QueryDr. Luồng đối soát QueryDr và bước duyệt refund được nối nội bộ.

Backend chạy worker phát hành vé từ `EVT-PAYMENT-CONFIRMED`. Thử lại cùng sự kiện sử dụng các vé đã lưu và chỉ ghi một sự kiện `EVT-TICKETS-ISSUED`. QueryDr giữ việc đối soát thanh toán đang chờ trong hàng đợi tới khi có kết quả cuối cùng có chữ ký.

Migration `022` bổ sung dấu vết gửi và đối soát refund. Worker chỉ gửi hoàn tiền toàn phần đã được duyệt bằng `REFUND_APPROVE`, dùng UUID của intent làm mã yêu cầu ổn định và lưu dấu bắt đầu trước khi gửi. Timeout, lỗi kết nối hoặc phản hồi chưa xác định giữ refund ở `PENDING`. Worker định kỳ gọi QueryDr và cập nhật `REFUNDED` khi bằng chứng có chữ ký xác định đúng giao dịch hoàn tiền. Kết quả của giao dịch thu tiền gốc để nguyên refund ở `PENDING`. Các trường `provider_submission_started_at`, `provider_check_at` và `provider_error` cho phép nhóm vận hành tìm các ca cần kiểm tra với VNPAY.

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

Lệnh tái sử dụng xác minh phiên đăng nhập, kiểm quyền và ghi audit hiện có. Thành công in trạng thái `PENDING` và đưa khoản hoàn vào hàng đợi. Backend đang chạy thực hiện bước gửi VNPAY sau đó. Phiên không hợp lệ, thiếu quyền hoặc khoản hoàn đã xử lý trả mã thoát khác 0.

Nhóm vận hành có thể tra các ca đã bắt đầu gửi và còn chờ bằng truy vấn đọc sau. Refund ID và mã tham chiếu thanh toán dùng để trao đổi với VNPAY. Có thể tra trạng thái tài chính từ `getAdminPayment` bằng payment ID.

```sql
SELECT r.public_id AS refund_id, p.public_id AS payment_id, p.transaction_ref,
       r.provider_submission_started_at, r.provider_check_at, r.provider_error
FROM refunds r JOIN payments p ON p.id = r.payment_id
WHERE r.status = 'PENDING' AND r.provider_submission_started_at IS NOT NULL
ORDER BY r.provider_submission_started_at;
```

Kiểm thử tích hợp dùng **TEST / DEMO SIMULATION** với merchant, HMAC key và URL `example.invalid` tổng hợp, được đưa vào từ test harness. Kết nối Sandbox của tiến trình chỉ được cấu hình khi Q-01 đã xác minh và đặt `VNPAY_SANDBOX_VERIFIED=true` cùng `VNP_TMN_CODE`, `VNP_HASH_SECRET`, `VNP_URL` và `VNP_RETURN_URL`.

## Lệnh xác minh

Đặt `DATABASE_URL` tới instance PostgreSQL thử nghiệm với quyền tạo database. SQLx tạo database riêng cho mỗi test và nạp các fixture cần thiết.

```sh
cargo test --locked --manifest-path backend/Cargo.toml --test be05
cargo test --locked --manifest-path backend/Cargo.toml uc09_concurrent_cancel_payment_and_admission_fences
cargo test --locked --manifest-path backend/Cargo.toml --lib querydr
cargo test --locked --manifest-path backend/Cargo.toml --lib authorized_refund_survives_uncertainty
python docs/api/validate_contract.py
python -m unittest discover -s scripts -p test_verify_vnpay_sandbox.py
```

## Kết quả kiểm tra

Các kết quả checkpoint 02/12 dùng PostgreSQL 16.16. Lượt rà soát UC04 ngày 03/12 chạy lại 7 test BE-05 trên PostgreSQL 16.6 cô lập với migration 001–021. Hai dòng về bán lại ghế và duyệt refund bên dưới ghi nhận kết quả của lượt rà soát mới.

Lượt hoàn thiện chạy toàn bộ 82 test Rust, gồm cả các test yêu cầu seed cũ, trên PostgreSQL 16.6. SQLx áp dụng migration 001–022 cho database mới, đồng thời migration 022 được kiểm tra khi nâng cấp database đã có dữ liệu mẫu.

| Kiểm tra | Kết quả | Bằng chứng |
| --- | --- | --- |
| Xác nhận thanh toán và phát hành vé trên PostgreSQL 16.16 | PASS | Sau ACK `00`, một kết nối mới đọc event version 1 / schema 1 và đối chiếu ID booking, payment cùng trạng thái `SUCCESS`. Outbox cùng event được trình phát hành vé hiện có đọc để tạo hai vé. |
| Phát hành vé qua tiến trình backend | PASS · SIMULATION | `backend_process_issues_tickets_after_simulated_ipn` gửi IPN mô phỏng, khởi động executable của backend và chờ booking chuyển sang `READY` với hai vé. Test đọc `/health` và `/ready` trong cùng lượt chạy. |
| `SC-X-VNPAY-VERIFY` | PASS · SIMULATION | Test kiểm chữ ký, merchant, tham chiếu, số tiền, replay, callback xung đột và việc ghi bằng chứng QueryDr đã xác minh. |
| `SC-X-PROVIDER-ORDER` | PASS · SIMULATION | `ipn_retries_when_raw_evidence_or_reconciliation_job_cannot_commit` gây lỗi ghi raw IPN và công việc QueryDr. Cả hai trả `99`; retry sau khi gỡ lỗi lưu bằng chứng đúng một lần và replay trả `02`. Test riêng kiểm tra rollback khi ghi domain event. |
| `SC-X-PAYMENT-EXPIRY-RACE` | PASS · SIMULATION | `expiry_worker_and_ipn_compete_at_the_deadline` cho worker hết hạn giữ khóa suất và IPN chờ cùng khóa. Booking giữ `EXPIRED`, ghế được trả lại, khoản thu đến muộn được xếp đối soát và chờ duyệt hoàn tiền. |
| `SC-X-LATE-SUCCESS-RESOLD` | PASS · SIMULATION | `late_success_after_resale_waits_for_authorized_refund` bán ghế cho booking thứ hai trước callback đến muộn. Booking cũ giữ trạng thái hết hạn, ghế vẫn thuộc booking thứ hai và refund chờ duyệt. |
| `SC-X-CANCEL-RACE` | PASS · SIMULATION | `cancellation_http_fences_concurrent_signed_ipn` cho HTTP hủy suất và IPN có chữ ký tranh cùng khóa. Hủy thắng, IPN trả `00` sau khi ghi nhận khoản thu và xếp đối soát. Booking hết hạn, ghế không được bán và vé không được cấp. Test UC09 kiểm tra thêm chặn soát vé. |
| `SC-X-AUTHORIZED-REFUND` | PASS · SIMULATION | Admin chỉ có `SHOWTIME_CANCEL` bị từ chối và được audit. Hai worker tranh chấp chỉ gửi một lệnh hoàn tiền. Lỗi kết nối giữ `PENDING` với số tiền đã hoàn bằng 0. QueryDr cho khoản thu gốc giữ trạng thái chờ. QueryDr có chữ ký khớp refund chuyển sang `REFUNDED`, giữ booking `EXPIRED`. |
| Lệnh `approve-refund` | PASS · SIMULATION | BE-05 gọi executable trên DB kiểm thử. Phiên sai, quyền chỉ có `SHOWTIME_CANCEL` và lần duyệt lặp bị từ chối. Phiên admin có `REFUND_APPROVE` duyệt thành công, ghi audit và đưa khoản hoàn sang `PENDING`. |
| `JOB-PAYMENT-RECONCILE` | PASS · SIMULATION | Worker giữ việc đối soát khi QueryDr có chữ ký trả trạng thái chưa hoàn tất. Một phản hồi cuối có chữ ký được lưu bền vững trước khi kết thúc công việc. |
| Gửi refund và đối soát trên VNPAY thật | NOT RUN · Sandbox | Chưa có kết quả có chữ ký xác minh hoàn tiền qua merchant của dự án. |
| Sandbox verification: NOT RUN | NOT RUN | BE-02 ghi nhận checkout thật 200.000 VND và browser return có chữ ký, nhưng chưa nhận IPN có chữ ký từ provider và chưa có QueryDr có chữ ký khớp giao dịch (QueryDr trả mã 99). Vì vậy chưa thể đánh dấu Sandbox end-to-end là PASSED. |
| OpenAPI và trình xác minh VNPAY | PASS | Validator kiểm tra hợp đồng, ví dụ và truy vết 20 use case, 90 luồng thay thế. Sáu test Python của trình xác minh VNPAY dùng input tổng hợp. Liên kết bằng chứng Q-01 đã trỏ về đúng file BE-02. |

[Chi tiết Sandbox của BE-02](BE-02-handoff.md#sandbox-evidence-2026-12-01)
